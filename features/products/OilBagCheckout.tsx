"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { formatTwd } from "@/lib/commerce/money";
import type { Product } from "@/lib/products/domain";

type Item = { productId: string; quantity: number };
type Quote = { rate: number; eligibleSubtotal: number; otherSubtotal: number; savings: number; bagPaid: number; due: number };
type Order = {
  requestId: string; activityId: string; unitId: string | null; items: Item[]; method: string;
  refunds?: {id:string; amount:number; target:string; state:string; completedAt:string|null}[];
  state: string; bagReceiptNumber: string | null; productReceiptNumber: string | null;
  productRequestId: string | null; productMethod: string | null; quote: Quote | null; prize: string | null;
};
type Option = { id: string; title: string; eligibleProducts: string[] };
const methods = { CASH: "現金", CARD: "刷卡", TRANSFER: "轉帳", OTHER: "其他" };
const states: Record<string,string> = {
  bag_pending:"福袋款待確認", awaiting_draw:"福袋已付款・待會員抽獎",
  awaiting_product:"待商品收款", product_pending:"商品款待確認",
  completed:"已結帳並核銷", expired:"已失效", review:"待人工審查",
};
const field = "w-full rounded-lg border border-[#e7d9bf] bg-white px-3 py-2";

export function OilBagCheckout({organizationId,locationId,customerId,products,onSettled}: {
  organizationId:string; locationId:string; customerId:string; products:readonly Product[]; onSettled:()=>void;
}) {
  const [orders,setOrders]=useState<Order[]|null>(null);
  const [selected,setSelected]=useState("");
  const [options,setOptions]=useState<Option[]>([]);
  const [activity,setActivity]=useState("");
  const [method,setMethod]=useState("CASH");
  const [productId,setProductId]=useState("");
  const [cart,setCart]=useState<Record<string,number>>({});
  const [estimate,setEstimate]=useState<{id:string;quote:Quote}|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [refundAmount,setRefundAmount]=useState("");
  const [refundReason,setRefundReason]=useState("ordinary");
  const [refundTarget,setRefundTarget]=useState("bag");
  const [refundNote,setRefundNote]=useState("");
  const [error,setError]=useState("");
  const running=useRef(false);
  const pendingBag=useRef<{requestId:string;activityId:string;method:string;items:Item[]}|null>(null);
  const order=orders?.find(row=>row.requestId===selected);
  const quote=order?.quote ?? (estimate?.id===order?.requestId ? estimate?.quote : null);
  const eligible=options.find(option=>option.id===activity)?.eligibleProducts ?? [];
  const catalog=products.filter(product=>product.isActive && product.currency==="TWD" && product.category!=="福袋");
  const items=Object.entries(cart).map(([id,quantity])=>({productId:id,quantity}));

  async function call<T>(action:string, payload:object={}):Promise<T> {
    const response=await fetch("/api/staff/products/receipts",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({organizationId,locationId,customerId,action,...payload}),
    });
    const data=await response.json();
    if(!response.ok) throw new Error(data.error||"交易暫時無法核對");
    return data;
  }

  async function readOrders() {
    const data=await call<{orders:Order[]}>("oilCartOrders");
    setOrders(data.orders);
    return data.orders;
  }

  useEffect(()=>{
    let current=true;
    const query=new URLSearchParams({organizationId,oilCartOptions:"1"});
    void fetch("/api/staff/products/receipts?"+query,{cache:"no-store"})
      .then(async response=>response.ok ? (await response.json()).options : [])
      .then(data=>{if(current) setOptions(data);}).catch(()=>{});
    void call<{orders:Order[]}>("oilCartOrders").then(data=>{
      if(!current)return;
      setOrders(data.orders);
      setSelected(data.orders.find(row=>["bag_pending","awaiting_draw","awaiting_product","product_pending"].includes(row.state))?.requestId ?? "");
    }).catch(()=>{if(current)setError("暫時無法查詢原交易，請重新查詢。");});
    return ()=>{current=false;};
    // The parent keys this card by organization, member and branch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[organizationId,locationId,customerId]);

  async function run(task:()=>Promise<void>) {
    if(running.current)return;
    running.current=true;
    setBusy(true);
    setError("");
    setConfirmed(false);
    try { await task(); }
    catch { setError("交易結果待核對。請查詢原交易及付款證據，已收款時請勿再收款。"); }
    finally { running.current=false; setBusy(false); }
  }

  async function prepareBag() {
    const payload=pendingBag.current ??= {requestId:crypto.randomUUID(),activityId:activity,method,items};
    await call("prepareOilBag",payload);
    await readOrders();
    setSelected(payload.requestId);
    pendingBag.current=null;
    setCart({});
  }
  async function refresh() {
    const rows=await readOrders();
    const recovered=pendingBag.current && rows.find(row=>row.requestId===pendingBag.current?.requestId);
    if(recovered){
      setSelected(recovered.requestId);
      pendingBag.current=null;
      setCart({});
    }
  }
  async function prepareProduct(entry:Order, amount:number) {
    await call("prepareOilCart",{bagRequestId:entry.requestId,requestId:crypto.randomUUID(),method,items:entry.items,amountMinor:amount});
    await readOrders();
  }
  async function confirmPayment(entry:Order) {
    if(entry.state==="bag_pending"){
      await call("confirmOilBag",{activityId:entry.activityId,requestId:entry.requestId,method:entry.method,
        items:entry.items,amountMinor:500,paymentConfirmed:true});
    } else {
      if(!entry.quote || !entry.productRequestId || !entry.productMethod)return;
      await call("settleOilCart",{bagRequestId:entry.requestId,requestId:entry.productRequestId,method:entry.productMethod,
        items:entry.items,amountMinor:entry.quote.due,paymentConfirmed:true});
      onSettled();
    }
    await readOrders();
  }

  if(orders && !orders.length && !options.length && !error)return null;
  return <section className="space-y-3 rounded-xl border border-[#e7d9bf] bg-[#faf5ed] p-3 text-sm">
    <h3 className="font-semibold text-[#74243a]">精油自由福袋結帳</h3>
    <Button type="button" variant="secondary" disabled={busy} onClick={()=>void run(refresh)}>查詢原交易／同步抽獎結果</Button>
    {!!orders?.length && <label className="block">原交易
      <select className={field} value={selected} disabled={busy} onChange={event=>{setSelected(event.target.value);setEstimate(null);setConfirmed(false);}}>
        <option value="">建立新交易</option>
        {orders.map(row=><option key={row.requestId} value={row.requestId}>{row.bagReceiptNumber ?? row.requestId.slice(-8)} · {states[row.state]}</option>)}
      </select>
    </label>}
    {!order && options.length>0 && <div className="space-y-2">
      <label className="block">活動<select className={field} value={activity} disabled={busy||Boolean(pendingBag.current)} onChange={event=>setActivity(event.target.value)}>
        <option value="">選擇精油自由福袋</option>
        {options.map(row=><option key={row.id} value={row.id}>{row.title} · NT$500</option>)}
      </select></label>
      <label className="block">商品<select className={field} value={productId} disabled={busy||Boolean(pendingBag.current)} onChange={event=>setProductId(event.target.value)}>
        <option value="">選擇商品</option>
        {catalog.map(row=><option key={row.id} value={row.id}>{row.name}{eligible.includes(row.id)?" · 適用精油":""}</option>)}
      </select></label>
      <Button type="button" variant="secondary" disabled={busy||!productId||Boolean(pendingBag.current)} onClick={()=>{
        setCart(previous=>({...previous,[productId]:Math.min(999,(previous[productId]??0)+1)}));
        setProductId("");
      }}>加入商品</Button>
      {items.map(item=><label className="grid grid-cols-2 gap-2" key={item.productId}>
        {catalog.find(row=>row.id===item.productId)?.name}
        <input className={field} aria-label="商品數量" type="number" min={0} max={999} value={item.quantity}
          disabled={busy||Boolean(pendingBag.current)} onChange={event=>{
            const quantity=Math.min(999,Math.max(0,Math.trunc(Number(event.target.value))));
            setCart(previous=>{
              const next={...previous};
              if(quantity)next[item.productId]=quantity;
              else delete next[item.productId];
              return next;
            });
          }}/>
      </label>)}
      <p>福袋款 NT$500，商品款在抽獎後另計。</p>
      <Button type="button" disabled={busy||!orders||!activity||items.length>30||!items.some(item=>eligible.includes(item.productId))}
        onClick={()=>void run(prepareBag)}>建立 NT$500 福袋付款</Button>
    </div>}
    {((!order && options.length>0)||order?.state==="awaiting_product") && <label className="block">付款方式
      <select className={field} value={method} disabled={busy||Boolean(pendingBag.current)} onChange={event=>setMethod(event.target.value)}>
        {Object.entries(methods).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select>
    </label>}
    {order && <div className="space-y-1 break-words">
      <p className="font-semibold">{states[order.state]}</p>
      <p>福袋付款請求 {order.requestId}</p>
      {order.bagReceiptNumber && <p>福袋收據 {order.bagReceiptNumber} · 已收 NT$500</p>}
      {order.unitId && <p>抽獎資格 {order.unitId}</p>}
      {order.prize && <p>中獎 {order.prize}</p>}
      {order.productRequestId && <p>商品付款請求 {order.productRequestId}</p>}
      {order.productReceiptNumber && <p>商品收據 {order.productReceiptNumber}</p>}
    </div>}
    {quote && <dl className="grid grid-cols-2 gap-2">
      <dt>指定精油原價</dt><dd>{formatTwd(quote.eligibleSubtotal)}</dd>
      <dt>其他商品原價</dt><dd>{formatTwd(quote.otherSubtotal)}</dd>
      <dt>中獎優惠 {quote.rate/10} 折</dt><dd>−{formatTwd(quote.savings)}</dd>
      <dt>福袋已收</dt><dd>{formatTwd(quote.bagPaid)}</dd>
      <dt>{order?.state==="completed"?"商品實收":"商品應收"}</dt><dd className="font-semibold">{formatTwd(quote.due)}</dd>
    </dl>}
    {order?.state==="awaiting_product" && <Button type="button" disabled={busy} onClick={()=>void run(async()=>{
      if(quote){await prepareProduct(order,quote.due);return;}
      const current=await call<Quote>("quoteOilCart",{awardId:order.unitId,items:order.items});
      setEstimate({id:order.requestId,quote:current});
    })}>{quote?"建立商品付款":"試算整筆優惠"}</Button>}
    {order && ["bag_pending","product_pending"].includes(order.state) && <div className="space-y-2">
      <label className="block"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>setConfirmed(event.target.checked)}/> 已核對原交易與實際收款</label>
      <Button type="button" disabled={busy||!confirmed} onClick={()=>void run(()=>confirmPayment(order))}>
        {order.state==="bag_pending"?"確認已收福袋款 NT$500":"確認已收商品款並核銷"}
      </Button>
    </div>}
    {order?.bagReceiptNumber && <details className="space-y-2">
      <summary>退款申請與紀錄</summary>
      {order.refunds?.map(refund=><p key={refund.id}>
        {({pending:"待主管審查",approved:"已核准・待退款",rejected:"不核准",completed:"已退款",exception:"退款異常"} as Record<string,string>)[refund.state]}
        {" · "}{formatTwd(refund.amount)} · {refund.id}
      </p>)}
      {!order.refunds?.some(refund=>["pending","approved","exception"].includes(refund.state)) && order.state!=="product_pending" && <>
        <label className="block">原收款<select className={field} value={refundTarget} onChange={e=>setRefundTarget(e.target.value)}>
          <option value="bag">福袋收款</option>{order.productReceiptNumber && <option value="product">商品收款</option>}
        </select></label>
        <label className="block">申請原因<select className={field} value={refundReason} onChange={e=>setRefundReason(e.target.value)}>
          <option value="ordinary">一般申請</option><option value="operator_error">操作錯誤</option><option value="legal_exception">依法應退款</option>
        </select></label>
        <label className="block">申請退款金額<input className={field} type="number" min={1} step={1} value={refundAmount} onChange={e=>setRefundAmount(e.target.value)}/></label>
        <label className="block">交易及付款核對說明<textarea className={field} maxLength={500} value={refundNote} onChange={e=>setRefundNote(e.target.value)}/></label>
        <Button type="button" disabled={busy||!Number.isSafeInteger(Number(refundAmount))||Number(refundAmount)<=0||!refundNote.trim()} onClick={()=>void run(async()=>{
          await call("oilRefund",{refundAction:"request",bagRequestId:order.requestId,target:refundTarget,
            reason:refundReason,amountMinor:Number(refundAmount),note:refundNote});
          setRefundNote("");setRefundAmount("");
          await readOrders();
        })}>送主管審查</Button>
      </>}
    </details>}
    {error && <p role="alert" className="text-[#74243a]">{error}</p>}
  </section>;
}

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
  policy?: {amount:number;uses:number;items:{id?:string;name:string}[]} | null;
  awardExpiresAt?: string | null;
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

export function OilBagCheckout({organizationId,locationId,customerId,products,mode,onOfferCount,onOpenOffers,onSettled}: {
  organizationId:string; locationId:string; customerId:string; products:readonly Product[]; mode:"general"|"buy"|"offer"; onOfferCount:(count:number|null)=>void; onOpenOffers:()=>void; onSettled:()=>void;
}) {
  const [orders,setOrders]=useState<Order[]|null>(null);
  const [selected,setSelected]=useState("");
  const [options,setOptions]=useState<Option[]>([]);
  const [activity,setActivity]=useState("");
  const [method,setMethod]=useState("CASH");
  const [productId,setProductId]=useState("");
  const [cart,setCart]=useState<Record<string,number>>({});
  const [edited,setEdited]=useState<Record<string,number>>({});
  const [search,setSearch]=useState("");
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
  const selectedOrder=orders?.find(row=>row.requestId===selected);
  const buyMode=mode==="buy";
  const order=buyMode
    ? (selectedOrder ?? orders?.find(row=>row.state==="bag_pending"))
    : selectedOrder?.prize ? selectedOrder : undefined;
  const offerCount=orders?.filter(row=>row.state==="awaiting_product" && row.prize).length ?? null;
  useEffect(()=>{onOfferCount(offerCount);},[offerCount,onOfferCount]);
  function selectOrder(id:string) {
    setSelected(id);setEdited({});setSearch("");setEstimate(null);setConfirmed(false);setRefundTarget("bag");
    setRefundNote("");setRefundAmount("");setRefundReason("ordinary");
  }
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
  const checkoutItems=Object.entries(edited).map(([productId,quantity])=>({productId,quantity}));
  const allowedProducts=new Set(order?.policy?.items?.map(item=>item.id)??[]);
  const matchingProducts=products.filter(product=>product.isActive && product.currency==="TWD" &&
    allowedProducts.has(product.id) && product.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));

  function editItem(id:string,quantity:number) {
    setEstimate(null);setConfirmed(false);
    setEdited(current=>{
      const next={...current};
      if(quantity>0)next[id]=Math.min(999,Math.trunc(quantity));
      else delete next[id];
      return next;
    });
  }
  async function prepareProduct(entry:Order, amount:number) {
    await call("prepareOilCart",{bagRequestId:entry.requestId,requestId:crypto.randomUUID(),method,items:checkoutItems,useEditedCart:true,amountMinor:amount});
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

  if(mode==="general")return null;
  return <section className="space-y-3 rounded-xl border border-[#e7d9bf] bg-[#faf5ed] p-3 text-sm">
    <h3 className="font-semibold text-[#74243a]">{buyMode?"精油自由福袋 · 每袋 NT$500":"會員精油福袋優惠"}</h3>
    <Button type="button" variant="secondary" disabled={busy} onClick={()=>void run(refresh)}>同步抽獎及付款狀態</Button>
    {buyMode && orders?.filter(row=>row.state==="bag_pending" || row.state==="awaiting_draw").map(row=>
      <button key={row.requestId} type="button" disabled={busy} onClick={()=>selectOrder(row.requestId)}
        className="block w-full break-words rounded-lg border bg-white p-3 text-left" aria-pressed={selected===row.requestId}>
        {states[row.state]}{row.bagReceiptNumber && " · "+row.bagReceiptNumber}
      </button>)}
    {buyMode && selectedOrder?.prize && <Button type="button" disabled={busy} onClick={onOpenOffers}>前往福袋優惠</Button>}
    {buyMode && selectedOrder && selectedOrder.state!=="bag_pending" && <Button type="button" variant="secondary" disabled={busy}
      onClick={()=>selectOrder("")}>建立下一袋交易</Button>}
    {buyMode && options.length===0 && <p>目前沒有可新購買的福袋。已建立的交易可依原流程續辦。</p>}
    {!buyMode && orders && !orders.some(row=>row.prize) && <p>目前沒有已抽中的精油優惠。</p>}
    {!buyMode && orders?.filter(row=>row.prize).map(row=><article key={row.requestId} className="space-y-1 rounded-xl border border-[#e7d9bf] bg-white p-3 break-words">
      <h4 className="font-semibold text-[#74243a]">{row.prize}</h4>
      {row.policy && <strong className="block text-3xl text-[#74243a]">{(100-row.policy.amount)/10} 折</strong>}
      <p>{states[row.state] ?? "待核對"} · {row.awardExpiresAt ? "有效至 "+new Date(row.awardExpiresAt).toLocaleDateString("zh-TW",{timeZone:"Asia/Taipei"}) : "無使用期限"}</p>
      {row.policy && <p>適用 {row.policy.items?.length ?? 0} 項{row.state==="awaiting_product"?"・剩餘 1 次":row.state==="completed"?"・剩餘 0 次":""}</p>}
      {["awaiting_product","product_pending"].includes(row.state) && <Button type="button" variant="secondary" disabled={busy}
        onClick={()=>selectOrder(row.requestId)}>{row.state==="product_pending"?"續辦原付款":"選擇此優惠"}</Button>}
    </article>)}
    <details className="space-y-2">
      <summary className="cursor-pointer">原交易查詢、退款及異常處理</summary>
      <label className="block">原交易<select className={field} value={selected} disabled={busy} onChange={event=>selectOrder(event.target.value)}>
        <option value="">請選擇</option>
        {orders?.map(row=><option key={row.requestId} value={row.requestId}>{row.bagReceiptNumber ?? row.requestId.slice(-8)} · {states[row.state]}</option>)}
      </select></label>
      {selectedOrder && <dl className="break-all"><dt>福袋付款請求</dt><dd>{selectedOrder.requestId}</dd>
        {selectedOrder.unitId && <><dt>抽獎資格編號</dt><dd>{selectedOrder.unitId}</dd></>}
        {selectedOrder.productRequestId && <><dt>商品付款請求</dt><dd>{selectedOrder.productRequestId}</dd></>}
      </dl>}
      <Button type="button" variant="secondary" disabled={busy} onClick={()=>void run(refresh)}>查詢原交易</Button>
    </details>
    {buyMode && !order && options.length>0 && <div className="space-y-2">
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
    {((buyMode && !order && options.length>0)||(!buyMode && order?.state==="awaiting_product")) && <label className="block">付款方式
      <select className={field} value={method} disabled={busy||Boolean(pendingBag.current)} onChange={event=>setMethod(event.target.value)}>
        {Object.entries(methods).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select>
    </label>}
    {order && <div className="space-y-1 break-words">
      <p className="font-semibold">{states[order.state]}</p>
      
      {order.bagReceiptNumber && <p>福袋收據 {order.bagReceiptNumber} · 已收 NT$500</p>}
      {order.state==="awaiting_draw" && <p>已發放 1 次抽獎資格，等待會員抽獎。</p>}
      {order.prize && <p>中獎 {order.prize}</p>}
      
      {order.productReceiptNumber && <p>商品收據 {order.productReceiptNumber}</p>}
    </div>}
    {!buyMode && order?.state==="awaiting_product" && <div className="space-y-2 rounded-lg border bg-white p-3">
      <label className="block">搜尋適用精油<input className={field} value={search} onChange={event=>setSearch(event.target.value)}/></label>
      {matchingProducts.map(product=><div key={product.id} className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 break-words">{product.name} · {formatTwd(product.priceMinor)}</span>
        <Button type="button" variant="secondary" disabled={busy||(!edited[product.id]&&checkoutItems.length>=30)} onClick={()=>editItem(product.id,(edited[product.id]??0)+1)}>加入</Button>
      </div>)}
      {checkoutItems.map(item=><div key={item.productId} className="flex flex-wrap items-center gap-2">
        <span>{products.find(product=>product.id===item.productId)?.name}</span>
        <label>數量 <input type="number" min={1} max={999} disabled={busy} className="w-20 rounded border p-1" value={item.quantity}
          onChange={event=>editItem(item.productId,Number(event.target.value))}/></label>
        <Button type="button" variant="secondary" disabled={busy} onClick={()=>editItem(item.productId,0)}>移除</Button>
      </div>)}
    </div>}
    {!buyMode && order && order.state!=="awaiting_product" && <ul className="rounded-lg border bg-white p-3">{order.items.map(item=><li className="break-words" key={item.productId}>{products.find(p=>p.id===item.productId)?.name ?? "原交易商品"} × {item.quantity}</li>)}</ul>}
    {!buyMode && quote && <dl className="grid grid-cols-2 gap-2">
      <dt>指定精油原價</dt><dd>{formatTwd(quote.eligibleSubtotal)}</dd>
      <dt>其他商品原價</dt><dd>{formatTwd(quote.otherSubtotal)}</dd>
      <dt>中獎優惠 {quote.rate/10} 折</dt><dd>−{formatTwd(quote.savings)}</dd>
      <dt>福袋已收</dt><dd>{formatTwd(quote.bagPaid)}</dd>
      <dt>{order?.state==="completed"?"商品實收":"商品應收"}</dt><dd className="text-2xl font-semibold text-[#74243a]">{formatTwd(quote.due)}</dd>
    </dl>}
    {!buyMode && order?.state==="awaiting_product" && <Button type="button" disabled={busy||!checkoutItems.length} onClick={()=>void run(async()=>{
      if(quote){await prepareProduct(order,quote.due);return;}
      const current=await call<Quote>("quoteOilCart",{awardId:order.unitId,items:checkoutItems});
      setEstimate({id:order.requestId,quote:current});
    })}>{quote?"建立商品付款":"試算整筆優惠"}</Button>}
    {order && (buyMode ? order.state==="bag_pending" : order.state==="product_pending") && <div className="space-y-2">
      <p>待確認實收 {formatTwd(order.state==="bag_pending"?500:(order.quote?.due??0))} · {methods[(order.state==="bag_pending"?order.method:order.productMethod) as keyof typeof methods]}</p>
      <label className="block"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>setConfirmed(event.target.checked)}/> 已核對原交易與實際收款</label>
      <Button type="button" disabled={busy||!confirmed} onClick={()=>void run(()=>confirmPayment(order))}>
        {order.state==="bag_pending"?"確認已收福袋款 NT$500":"確認已收商品款並核銷"}
      </Button>
    </div>}
    {selectedOrder?.bagReceiptNumber && <details className="space-y-2">
      <summary>退款申請與紀錄</summary>
      {selectedOrder.refunds?.map(refund=><p key={refund.id}>
        {({pending:"待主管審查",approved:"已核准・待退款",rejected:"不核准",completed:"已退款",exception:"退款異常"} as Record<string,string>)[refund.state]}
        {" · "}{formatTwd(refund.amount)} · {refund.id}
      </p>)}
      {!selectedOrder.refunds?.some(refund=>["pending","approved","exception"].includes(refund.state)) && selectedOrder.state!=="product_pending" && <>
        <label className="block">原收款<select className={field} value={refundTarget} onChange={e=>setRefundTarget(e.target.value)}>
          <option value="bag">福袋收款</option>{selectedOrder.productReceiptNumber && <option value="product">商品收款</option>}
        </select></label>
        <label className="block">申請原因<select className={field} value={refundReason} onChange={e=>setRefundReason(e.target.value)}>
          <option value="ordinary">一般申請</option><option value="operator_error">操作錯誤</option><option value="legal_exception">依法應退款</option>
        </select></label>
        <label className="block">申請退款金額<input className={field} type="number" min={1} step={1} value={refundAmount} onChange={e=>setRefundAmount(e.target.value)}/></label>
        <label className="block">交易及付款核對說明<textarea className={field} maxLength={500} value={refundNote} onChange={e=>setRefundNote(e.target.value)}/></label>
        <Button type="button" disabled={busy||!Number.isSafeInteger(Number(refundAmount))||Number(refundAmount)<=0||!refundNote.trim()} onClick={()=>void run(async()=>{
          await call("oilRefund",{refundAction:"request",bagRequestId:selectedOrder.requestId,target:refundTarget,
            reason:refundReason,amountMinor:Number(refundAmount),note:refundNote});
          setRefundNote("");setRefundAmount("");
          await readOrders();
        })}>送主管審查</Button>
      </>}
    </details>}
    {error && <p role="alert" className="text-[#74243a]">{error}</p>}
  </section>;
}

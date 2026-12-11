"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { formatTwd } from "@/lib/commerce/money";
import type { Product } from "@/lib/products/domain";

type Item = { productId: string; quantity: number };
type Quote = { rate: number; eligibleSubtotal: number; otherSubtotal: number; savings: number; bagPaid: number; due: number };
type Order = {
  bagQuantity?: number; bagOrdinal?: number; paidAt?:string|null; settledAt?:string|null; version?:number;
  bagReceiptId?:string|null; productReceiptId?:string|null;
  requestId: string; activityId: string; unitId: string | null; items: Item[]; method: string;
  refunds?: {id:string; amount:number; target:string; state:string; completedAt:string|null}[];
  policy?: {amount:number;uses:number;items:{id?:string;name:string}[]} | null;
  awardExpiresAt?: string | null;
  state: string; bagReceiptNumber: string | null; productReceiptNumber: string | null;
  productRequestId: string | null; productMethod: string | null; quote: Quote | null; prize: string | null;
};
const orderKey=(order:Order)=>order.unitId ?? order.requestId;
const bagLabel=(order:Order)=>order.bagOrdinal ? "第 "+order.bagOrdinal+" 袋" : "";
type Option = { id: string; title: string; eligibleProducts: string[] };
const methods = { CASH: "現金", CARD: "刷卡", TRANSFER: "轉帳", OTHER: "其他" };
const states: Record<string,string> = {
  bag_pending:"福袋款待確認", awaiting_draw:"福袋已付款・待會員抽獎",
  awaiting_product:"待商品收款", product_pending:"商品款待確認",
  completed:"已結帳並核銷", expired:"已失效", review:"待人工審查",
};
const closedStates=new Set(["completed","expired","refunded"]);
const displayState=(row:Order)=>row.refunds?.some(refund=>refund.state==="completed") && !row.refunds.some(refund=>["pending","approved","exception"].includes(refund.state)) ? "refunded" : row.state;
const dateLabel=(value?:string|null)=>value ? new Date(value).toLocaleString("zh-TW",{timeZone:"Asia/Taipei",hourCycle:"h23"}) : "付款尚未完成";
const prizeTitle=(row:Order)=>row.prize?.replace(/・精油\s*[\d.]+\s*折$/,"")||"精油自由福袋";
const field = "w-full rounded-lg border border-[#e7d9bf] bg-white px-3 py-2";

export function OilBagCheckout({organizationId,locationId,customerId,products,mode:initialMode,onOfferCount,onOpenOffers,onSettled}: {
  organizationId:string; locationId:string; customerId:string; products:readonly Product[]; mode:"general"|"buy"|"offer"|"history"; onOfferCount:(count:number|null)=>void; onOpenOffers:()=>void; onSettled:()=>void;
}) {
  const [orders,setOrders]=useState<Order[]|null>(null);
  const [selected,setSelected]=useState("");
  const [options,setOptions]=useState<Option[]>([]);
  const [activity,setActivity]=useState("");
  const [method,setMethod]=useState("CASH");
  const [bagQuantity,setBagQuantity]=useState(1);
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
  const advanced=useRef<HTMLDetailsElement>(null);
  const [copyMessage,setCopyMessage]=useState("");
  const pendingBag=useRef<{requestId:string;activityId:string;method:string;bagQuantity:number}|null>(null);
  const [resume,setResume]=useState<{key:string; mode:"buy"|"offer"}|null>(null);
  const mode=resume?.mode ?? initialMode;
  const selectedRows=orders?.filter(row=>orderKey(row)===selected)??[];
  const selectedOrder=selectedRows.length===1 ? selectedRows[0] : undefined;
  const buyMode=mode==="buy";
  const order=buyMode
    ? (selectedOrder ?? (resume ? undefined : orders?.find(row=>row.state==="bag_pending")))
    : selectedOrder?.prize ? selectedOrder : undefined;
  const offerCount=orders?.filter(row=>row.state==="awaiting_product" && row.prize).length ?? null;
  useEffect(()=>{onOfferCount(offerCount);},[offerCount,onOfferCount]);
  function selectOrder(id:string) {
    setSelected(id);setEdited({});setSearch("");setEstimate(null);setConfirmed(false);setRefundTarget("bag");
    setRefundNote("");setRefundAmount("");setRefundReason("ordinary");
  }
  const quote=order?.quote ?? (order && estimate?.id===orderKey(order) ? estimate?.quote : null);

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
      const first=data.orders.find(row=>["bag_pending","awaiting_draw","awaiting_product","product_pending"].includes(row.state));
      setSelected(first ? orderKey(first) : "");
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
    catch(error) { setError(error instanceof Error ? error.message : "交易結果待核對，請查詢原交易，勿重新收款。"); }
    finally { running.current=false; setBusy(false); }
  }

  async function prepareBag() {
    const payload=pendingBag.current ??= {requestId:crypto.randomUUID(),activityId:activity,method,bagQuantity};
    await call("prepareOilBag",payload);
    await readOrders();
    setSelected(payload.requestId);
    pendingBag.current=null;
    setBagQuantity(1);
  }
  async function refresh() {
    const rows=await readOrders();
    const recovered=pendingBag.current && rows.find(row=>row.requestId===pendingBag.current?.requestId);
    if(recovered){
      setSelected(orderKey(recovered));
      pendingBag.current=null;
      setBagQuantity(1);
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
    await call("prepareOilCart",{bagRequestId:entry.requestId,unitId:entry.unitId,requestId:crypto.randomUUID(),method,items:checkoutItems,useEditedCart:true,amountMinor:amount});
    await readOrders();
  }
  async function confirmPayment(entry:Order) {
    if(entry.state==="bag_pending"){
      await call("confirmOilBag",{activityId:entry.activityId,requestId:entry.requestId,method:entry.method,
        items:entry.items,...(!entry.items.length?{bagQuantity:entry.bagQuantity??1}:{}),amountMinor:500*(entry.bagQuantity??1),paymentConfirmed:true});
    } else {
      if(!entry.quote || !entry.productRequestId || !entry.productMethod)return;
      await call("settleOilCart",{bagRequestId:entry.requestId,unitId:entry.unitId,requestId:entry.productRequestId,method:entry.productMethod,
        items:entry.items,amountMinor:entry.quote.due,paymentConfirmed:true});
      onSettled();
    }
    await readOrders();
  }

  if(mode==="general")return null;
  const pending=orders?.filter(row=>!closedStates.has(displayState(row)) && (!resume || orderKey(row)===resume.key))??[];
  const resumable=(row:Order)=>!row.refunds?.some(refund=>["pending","approved","exception","completed"].includes(refund.state))
    && (row.state==="bag_pending" || Boolean(row.unitId && row.prize && ["awaiting_product","product_pending"].includes(row.state)));
  function openResume(row:Order) {
    const key=orderKey(row);
    void run(async()=>{
      const rows=await readOrders();
      const matches=rows.filter(candidate=>orderKey(candidate)===key && candidate.requestId===row.requestId
        && candidate.unitId===row.unitId);
      const current=matches.length===1 ? matches[0] : undefined;
      if(!current || !resumable(current)) throw new Error("原交易狀態已變更，請重新確認，勿重複收款。");
      selectOrder(key);
      setResume({key,mode:current.state==="bag_pending" ? "buy" : "offer"});
    });
  }
  const history=(orders?.filter(row=>closedStates.has(displayState(row)))??[]).sort((left,right)=>
    (right.settledAt??right.paidAt??"").localeCompare(left.settledAt??left.paidAt??""));
  const showDetails=(row:Order)=><div className="space-y-1 break-all text-sm">
    {row.bagReceiptNumber && <p>福袋收據 {row.bagReceiptNumber}</p>}
    {row.productReceiptNumber && <p>商品收據 {row.productReceiptNumber}</p>}
    {[row.bagReceiptNumber,row.productReceiptNumber].filter((receipt):receipt is string=>Boolean(receipt)).map((receipt,index)=>
      <Button type="button" variant="secondary" key={index} onClick={()=>void navigator.clipboard.writeText(receipt)
        .then(()=>setCopyMessage("收據編號已複製")).catch(()=>setCopyMessage("無法複製，請選取收據編號"))}>
        複製{receipt===row.bagReceiptNumber?"福袋":"商品"}收據編號
      </Button>)}
    <p>原付款請求 {row.requestId}</p>
    {row.unitId && <p>單袋資格 {row.unitId}</p>}
    {row.productRequestId && <p>商品付款請求 {row.productRequestId}</p>}
    {row.version!==undefined && <p>活動版本 {row.version}</p>}
    {row.paidAt && <p>福袋付款 {dateLabel(row.paidAt)} · 同筆共 {row.bagQuantity??1} 袋 · {formatTwd(500*(row.bagQuantity??1))}</p>}
    {row.settledAt && <p>商品付款及核銷 {dateLabel(row.settledAt)}</p>}
    {row.quote && <p>商品優惠 {formatTwd(row.quote.savings)}</p>}
    {row.items.map(item=><p key={item.productId}>{products.find(product=>product.id===item.productId)?.name??item.productId} × {item.quantity}</p>)}
  </div>;
  return <section className="min-w-0 space-y-3 rounded-xl border border-[#e7d9bf] bg-[#faf5ed] p-3 text-sm">
    <header className="flex items-center justify-between gap-2">
      <h3 className="font-semibold text-[#74243a]">精油自由福袋 · 每袋 NT$500</h3>
      <button type="button" className="min-h-11 min-w-11 rounded-lg border bg-white text-xl disabled:opacity-50"
        aria-label="同步交易狀態" title="同步交易狀態" aria-busy={busy} disabled={busy} onClick={()=>void run(refresh)}>
        <span aria-hidden="true">{busy?"…":"↻"}</span>
      </button>
    </header>
    {mode!=="history" && <>
    {resume && <Button type="button" variant="secondary" disabled={busy} onClick={()=>{selectOrder("");setResume(null);}}>返回交易紀錄</Button>}
    <p>待處理福袋 {orders ? pending.reduce((sum,row)=>sum+(row.state==="bag_pending"?(row.bagQuantity??1):1),0) : "—"} 袋</p>
    {orders && pending.length===0 && <p>目前沒有待處理的福袋。</p>}
    {pending.map(row=>{
      const needsProduct=["awaiting_product","product_pending"].includes(row.state);
      const label=row.state==="bag_pending"?"繼續福袋收款":row.state==="awaiting_draw"?"同步抽獎狀態":
        row.state==="awaiting_product"?"選擇精油商品":row.state==="product_pending"?"繼續商品收款":
        row.state==="review"?"查看退款進度":"查看原交易";
      return <article key={orderKey(row)} className="min-w-0 space-y-1 break-words rounded-xl border border-[#e7d9bf] bg-white p-3">
        <h4 className="font-semibold text-[#74243a]">{prizeTitle(row)}{row.policy && " · "+(100-row.policy.amount)/10+" 折"}</h4>
        <p>{bagLabel(row) || ((row.bagQuantity??1)+" 袋")} · {dateLabel(row.paidAt)}</p>
        <p>{states[row.state]??"待核對"}</p>
        <Button type="button" variant="secondary" disabled={busy} onClick={()=>{
          if(selected!==orderKey(row))selectOrder(orderKey(row));
          if(row.state==="awaiting_draw")void run(refresh);
          else if(needsProduct && buyMode && !resume)onOpenOffers();
          else if(row.state==="review" || (!needsProduct && !buyMode)) {
            if(advanced.current)advanced.current.open=true;
          }
        }}>{label}</Button>
      </article>;
    })}
    {!resume && buyMode && options.length>0 && <Button type="button" variant="secondary" disabled={busy||Boolean(pendingBag.current)||pending.some(row=>row.state==="bag_pending")}
      onClick={()=>selectOrder("")}>＋ 購買新福袋</Button>}
    {!resume && buyMode && options.length===0 && <p>目前沒有可新購買的福袋。已建立的交易可依原流程續辦。</p>}
    </>}
    {mode==="history" && <details className="space-y-2">
      <summary className="cursor-pointer font-semibold">歷史交易紀錄（{history.length}）</summary>
      {history.length===0 && <p>目前沒有歷史交易。</p>}
      {history.map(row=><article key={orderKey(row)} className="min-w-0 space-y-1 break-words rounded-lg border border-[#e7d9bf] bg-white p-3">
        <h4 className="font-semibold text-[#74243a]">{prizeTitle(row)}{row.policy && " · "+(100-row.policy.amount)/10+" 折"}</h4>
        <p>{bagLabel(row)} · {dateLabel(row.settledAt??row.paidAt)} · {displayState(row)==="refunded"?"已退款":states[row.state]}</p>
        <p>福袋款 {formatTwd(500)}／袋{row.quote && row.productReceiptNumber && " · 商品實付 "+formatTwd(row.quote.due)}</p>
        <details><summary className="cursor-pointer">查看完整交易明細</summary>{showDetails(row)}</details>
      </article>)}
    </details>}
    {(mode==="history" || pending.length>0) && <details ref={advanced} className="space-y-2">
      <summary className="cursor-pointer">{mode==="history" ? "原交易查詢、退款及異常處理" : "查詢待處理原交易"}</summary>
      <label className="block">原交易<select className={field} value={selected} disabled={busy} onChange={event=>selectOrder(event.target.value)}>
        <option value="">請選擇</option>
        {(mode==="history" ? orders : pending)?.map(row=><option key={orderKey(row)} value={orderKey(row)}>{row.bagReceiptNumber ?? row.requestId.slice(-8)} · {bagLabel(row)} {states[row.state]}</option>)}
      </select></label>
      {selectedOrder && showDetails(selectedOrder)}
      {mode==="history" && selectedOrder && resumable(selectedOrder) && <Button type="button" disabled={busy} onClick={()=>openResume(selectedOrder)}>續辦原交易</Button>}
      <Button type="button" variant="secondary" disabled={busy} onClick={()=>void run(refresh)}>查詢原交易</Button>
    {mode==="history" && selectedOrder?.bagReceiptNumber && <details className="space-y-2">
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
          await call("oilRefund",{refundAction:"request",bagRequestId:selectedOrder.requestId,unitId:selectedOrder.unitId,target:refundTarget,
            reason:refundReason,amountMinor:Number(refundAmount),note:refundNote});
          setRefundNote("");setRefundAmount("");
          await readOrders();
        })}>送主管審查</Button>
      </>}
    </details>}
      {copyMessage && <p role="status">{copyMessage}</p>}
    </details>}
    {resume && (!order || orderKey(order)!==resume.key || !resumable(order)) &&
      <p role="status">原交易已更新，請回到交易紀錄重新確認。</p>}
    {mode!=="history" && (!resume || (order && orderKey(order)===resume.key && resumable(order))) && <>
    {!resume && buyMode && !order && options.length>0 && <div className="space-y-2">
      <label className="block">活動<select className={field} value={activity} disabled={busy||Boolean(pendingBag.current)} onChange={event=>setActivity(event.target.value)}>
        <option value="">選擇精油自由福袋</option>
        {options.map(row=><option key={row.id} value={row.id}>{row.title} · NT$500</option>)}
      </select></label>
      <label className="block">福袋袋數<input className={field} type="number" min={1} max={999} value={bagQuantity}
        disabled={busy||Boolean(pendingBag.current)} onChange={event=>setBagQuantity(Math.min(999,Math.max(1,Math.trunc(Number(event.target.value)||1))))}/></label>
      <p>應收 {formatTwd(500*bagQuantity)} · 付款確認後發放 {bagQuantity} 次抽獎資格</p>
      <Button type="button" disabled={busy||!orders||!activity} onClick={()=>void run(prepareBag)}>建立福袋付款</Button>
    </div>}
    {((!resume && buyMode && !order && options.length>0)||(!buyMode && order?.state==="awaiting_product")) && <label className="block">付款方式
      <select className={field} value={method} disabled={busy||Boolean(pendingBag.current)} onChange={event=>setMethod(event.target.value)}>
        {Object.entries(methods).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select>
    </label>}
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
      setEstimate({id:orderKey(order),quote:current});
    })}>{quote?"建立商品付款":"試算整筆優惠"}</Button>}
    {order && (buyMode ? order.state==="bag_pending" : order.state==="product_pending") && <div className="space-y-2">
      <p>待確認實收 {formatTwd(order.state==="bag_pending"?500*(order.bagQuantity??1):(order.quote?.due??0))} · {methods[(order.state==="bag_pending"?order.method:order.productMethod) as keyof typeof methods]}</p>
      <label className="block"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>setConfirmed(event.target.checked)}/> 已核對原交易與實際收款</label>
      <Button type="button" disabled={busy||!confirmed} onClick={()=>void run(()=>confirmPayment(order))}>
        {order.state==="bag_pending"?"確認已收福袋款 "+formatTwd(500*(order.bagQuantity??1)):"確認已收商品款並核銷"}
      </Button>
    </div>}
    </>}
    {error && <p role="alert" className="text-[#74243a]">{error}</p>}
  </section>;
}



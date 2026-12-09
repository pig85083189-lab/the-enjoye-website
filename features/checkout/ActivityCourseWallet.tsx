"use client";

import {useEffect,useState} from "react";
import { createPortal } from "react-dom";
import {formatTwd} from "@/lib/commerce/money";
import type { ActivityWalletLot } from "@/lib/commerce/checkout-stored-value";

type Lot = ActivityWalletLot & {payable: number};
type Quote={available:boolean;blocked:boolean;regular:number;lots:Lot[]};
type Payment={checkoutId:string;lotId:string;total:number};

export default function ActivityCourseWallet({draftId,revision,visible,readOnly,actionSlot,balance,totalBalance,balanceStatus,generalSelected,generalSummary,lots,locked,onGeneral,onActive,onCompleted}:{
 draftId:string;revision:string;visible:boolean;readOnly:boolean;lots?:ActivityWalletLot[];
 actionSlot:HTMLElement|null;balance:number|null;totalBalance?:number;balanceStatus:string;generalSelected:boolean;generalSummary?:React.ReactNode;
 locked:boolean;onGeneral:()=>void;onActive:(active:boolean)=>void;onCompleted:(id:string)=>void;
}){
 const endpoint="/api/staff/commerce/checkout";
 const key="activity-course-wallet:"+draftId;
 const [quote,setQuote]=useState<Quote|null>(null);
 const [selection,setSelection]=useState({revision:"",id:""});
 const choice=selection.revision===revision?selection.id:"";
 const [payment,setPayment]=useState<Payment|null>(null);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 const [quoteRevision,setQuoteRevision]=useState("");
 useEffect(()=>{
   const cancel=new AbortController();
   try {
     const saved=sessionStorage.getItem(key);
     if(saved)setPayment(JSON.parse(saved));
   }catch{}
   if (!visible || readOnly) return () => cancel.abort();
   void fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},signal:cancel.signal,
     body:JSON.stringify({action:"activity_wallet_quote",draftId})})
     .then(r=>r.ok?r.json():null).then(data=>{if(!cancel.signal.aborted){setQuote(data);setQuoteRevision(revision); }}).catch(()=>{if(!cancel.signal.aborted){setQuote(null);setQuoteRevision(revision);}});
   return ()=>cancel.abort();
 },[draftId,revision,key,visible,readOnly]);
 useEffect(()=>{
   onActive(Boolean((choice&&quoteRevision===revision&&quote?.available&&!quote.blocked&&!locked&&!readOnly)||payment));
   return ()=>onActive(false);
 },[choice,quote,quoteRevision,revision,payment,locked,readOnly,onActive]);
 const currentQuote=quoteRevision===revision?quote:null;
 const lot=currentQuote?.lots?.find(item=>item.id===choice);
 const canChoose=Boolean(currentQuote?.available&&!currentQuote.blocked&&!locked&&!readOnly);
 const displayedLots=lots??currentQuote?.lots??[];
 async function submit(){
   if(busy||readOnly||(!payment&&(!canChoose||!lot||lot.remaining<lot.payable)))return;
   if(!payment&&!window.confirm("確認使用此批活動儲值金支付所有主課程？"))return;
   const original=payment??{checkoutId:crypto.randomUUID(),lotId:lot!.id,total:lot!.payable};
   setPayment(original);
   try{sessionStorage.setItem(key,JSON.stringify(original));}catch{}
   setBusy(true);setMessage("");
   try{
     const r=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
       body:JSON.stringify({action:"settle",draftId,expectedUpdatedAt:revision,activityWallet:original})});
     const data=await r.json();
     if(r.ok||data.state==="rejected"||data.state==="reversed"){
       setPayment(null);
       try{sessionStorage.removeItem(key);}catch{}
     }
     if(!r.ok)throw Error(data.message??"活動儲值交易待核對");
     onCompleted(data.bundle?.transaction?.id??draftId);
   }catch(error){setMessage(error instanceof Error?error.message:"請使用原結帳單重試");}
   finally{setBusy(false);}
 }
 if (!visible && !payment && !lot) return null;

 const action = (payment || (lot && canChoose)) && !readOnly && (
   <button type="button" onClick={() => void submit()}
     className="min-h-12 w-full rounded-2xl bg-[#81152F] px-4 font-semibold text-white disabled:opacity-50"
     disabled={busy || (!payment && (!lot || lot.remaining < lot.payable))}>
     {busy ? "正在確認扣款…" : payment ? `重試原交易 ${formatTwd(payment.total)}` : `確認扣款 ${formatTwd(lot!.payable)}`}
   </button>
 );

 return <>
   {visible && !payment && <section className="space-y-3 text-sm" aria-label="儲值帳戶">
     <header className="rounded-2xl border border-[#e8d9cc] bg-[#faf5ed] px-4 py-3">
       <p className="text-xs text-secondary-text">儲值金總餘額</p>
       <p className="mt-1 text-2xl font-semibold tabular-nums text-[#81152F]">
         {totalBalance === undefined ? "—" : formatTwd(totalBalance)}
       </p>
     </header>
     <div className="grid gap-2" role="group" aria-label="選擇儲值帳戶">
       <button type="button" aria-pressed={generalSelected && !choice}
         disabled={readOnly || locked || busy || balance === null}
         className={`flex min-h-16 items-center justify-between gap-3 rounded-xl border bg-white p-3 text-left disabled:opacity-70 ${generalSelected && !choice ? "border-[#81152F]" : "border-[#e8d9cc]"}`}
         onClick={() => { setSelection({revision,id:""}); onGeneral(); }}>
         <span><strong className="block">一般儲值金</strong><span className="text-xs text-secondary-text">{balance === null ? balanceStatus : generalSelected && !choice ? "已選擇" : "可用餘額"}</span></span>
         <strong className="tabular-nums">{balance === null ? "—" : formatTwd(balance)}</strong>
       </button>
       {displayedLots.map(item => {
         const priced = currentQuote?.lots.find(entry => entry.id === item.id);
         const unavailable = !canChoose || !priced || priced.remaining < priced.payable;
         return <div key={item.id}>
         <button type="button" aria-pressed={choice === item.id} disabled={unavailable || busy}
           onClick={() => setSelection({revision,id:item.id})}
           className={`flex min-h-16 w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left disabled:opacity-65 ${choice === item.id
             ? "border-[#c5a271] bg-[#81152F] text-[#fff7ed]" : "border-[#e8d9cc] bg-[#faf5ed] text-[#672333]"}`}>
           <span className="min-w-0"><strong className="block break-words">{item.tier}</strong><span className="text-xs">主課程 {item.rate / 10} 折{priced && priced.remaining < priced.payable ? " · 餘額不足" : choice === item.id ? " · 已選擇" : ""}</span></span>
           <strong className="tabular-nums">{formatTwd(item.remaining)}</strong>
         </button>
         {item.receipt && <details className="px-2 text-xs text-secondary-text">
           <summary className="cursor-pointer py-1.5">原儲值收據</summary>
           <p className="break-all">{item.receipt}</p>
         </details>}
         </div>;
       })}
     </div>
     {displayedLots.length > 0 && (currentQuote?.blocked ? <p>含加購、非主課程品項或混合付款時，暫不支援活動批次付款。</p>
       : !readOnly && quoteRevision !== revision ? <p role="status">正在核對此結帳單的活動批次。</p>
       : !readOnly && !currentQuote?.available ? <p>此結帳單目前無法使用活動批次。</p>
       : null)}
     {!choice && generalSummary}
     {lot && currentQuote && !currentQuote.blocked && <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 rounded-xl border border-[#e8d9cc] bg-white p-3 tabular-nums">
       <dt>主課程原價</dt><dd>{formatTwd(currentQuote.regular)}</dd>
       <dt>優惠金額</dt><dd>{formatTwd(currentQuote.regular - lot.payable)}</dd>
       <dt className="font-semibold text-[#81152F]">實際扣款</dt><dd className="font-semibold text-[#81152F]">{formatTwd(lot.payable)}</dd>
       <dt>扣款後餘額</dt><dd>{lot.remaining < lot.payable ? "餘額不足" : formatTwd(lot.remaining - lot.payable)}</dd>
     </dl>}
   </section>}
   {(payment || message) && <p role="status" className="rounded-xl bg-[#faf5ed] p-3 text-sm">
     {message || "正在核對原活動儲值交易。"}
   </p>}
   {action && (actionSlot ? createPortal(action, actionSlot) : action)}
 </>;
}

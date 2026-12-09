"use client";

import {useEffect,useState} from "react";
import {formatTwd} from "@/lib/commerce/money";
import type { ActivityWalletLot } from "@/lib/commerce/checkout-stored-value";

type Lot = ActivityWalletLot & {payable: number};
type Quote={available:boolean;blocked:boolean;regular:number;lots:Lot[]};
type Payment={checkoutId:string;lotId:string;total:number};

export default function ActivityCourseWallet({draftId,revision,visible,readOnly,lots,locked,onGeneral,onActive,onCompleted}:{
 draftId:string;revision:string;visible:boolean;readOnly:boolean;lots?:ActivityWalletLot[];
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
   onActive(Boolean((choice&&quoteRevision===revision&&quote?.available&&!quote.blocked)||payment));
   return ()=>onActive(false);
 },[choice,quote,quoteRevision,revision,payment,onActive]);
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
 if ((!visible || !displayedLots.length) && !payment) return null;
 return <section className="space-y-2 rounded-2xl border border-border p-3 text-sm">
   <h3 className="font-semibold">活動儲值批次</h3>
   {!payment && <>
     <ul className="space-y-1">
       {displayedLots.map(item=><li key={item.id}>
         {item.tier} · 主課程 {item.rate}% · 餘額 {formatTwd(item.remaining)} · {item.receipt}
       </li>)}
     </ul>
     {currentQuote?.blocked ? <p>含加購、非主課程品項或混合付款時，暫不支援活動批次付款。</p>
       : quoteRevision !== revision ? <p>正在核對此結帳單的活動批次。</p>
       : !currentQuote?.available && !readOnly ? <p>此結帳單目前無法使用活動批次。請確認主課程及會員資格。</p>
       : null}
     {!readOnly && <label className="block">儲值金付款方式
       <select className="mt-1 block w-full rounded-lg border p-2" value={choice}
         disabled={locked||busy} onChange={event=>{
           const id=event.target.value;
           setSelection({revision,id:id==="general"?"":id});
           if(id==="general")onGeneral();
         }}>
         <option value="">選擇儲值金付款方式</option>
         <option value="general">使用一般儲值金</option>
         {displayedLots.map(item=>{
           const priced=currentQuote?.lots.find(entry=>entry.id===item.id);
           return <option key={item.id} value={item.id} disabled={!canChoose||!priced||priced.remaining<priced.payable}>
             {item.tier} · 主課程 {item.rate}% · {formatTwd(item.remaining)}{!item.remaining?"（已用完）":""}
           </option>;
         })}
       </select>
     </label>}
     {lot&&currentQuote&&!currentQuote.blocked&&<p>主課程原價 {formatTwd(currentQuote.regular)}・優惠金額 {formatTwd(currentQuote.regular-lot.payable)}・實際扣款 {formatTwd(lot.payable)}・
       {lot.remaining<lot.payable?"此批餘額不足":"扣款後餘額 "+formatTwd(lot.remaining-lot.payable)}</p>}
   </>}
   {(payment||lot)&&<button type="button" className="rounded-lg border px-3 py-2 disabled:opacity-50"
     onClick={()=>void submit()} disabled={readOnly||busy||(!payment&&(!canChoose||!!lot&&lot.remaining<lot.payable))}>
     {payment?"用原交易重試":"確認活動儲值扣款"}
   </button>}
   {message&&<p role="status">{message}</p>}
 </section>;
}

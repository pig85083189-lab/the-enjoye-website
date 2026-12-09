"use client";

import {useEffect,useState} from "react";
import {formatTwd} from "@/lib/commerce/money";

type Lot={id:string;tier:string;receipt:string;rate:number;remaining:number;payable:number};
type Quote={available:boolean;blocked:boolean;regular:number;lots:Lot[]};
type Payment={checkoutId:string;lotId:string;total:number};

export default function ActivityCourseWallet({draftId,revision,locked,onActive,onCompleted}:{
 draftId:string;revision:string;locked:boolean;onActive:(active:boolean)=>void;onCompleted:(id:string)=>void;
}){
 const endpoint="/api/staff/commerce/checkout";
 const key="activity-course-wallet:"+draftId;
 const [quote,setQuote]=useState<Quote|null>(null);
 const [choice,setChoice]=useState("");
 const [payment,setPayment]=useState<Payment|null>(null);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 useEffect(()=>{
   const cancel=new AbortController();
   try {
     const saved=sessionStorage.getItem(key);
     if(saved)setPayment(JSON.parse(saved));
   }catch{}
   void fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},signal:cancel.signal,
     body:JSON.stringify({action:"activity_wallet_quote",draftId})})
     .then(r=>r.ok?r.json():null).then(data=>{if(!cancel.signal.aborted)setQuote(data);}).catch(()=>{});
   return ()=>cancel.abort();
 },[draftId,revision,key]);
 useEffect(()=>{
   onActive(Boolean((choice&&quote?.available)||payment));
   return ()=>onActive(false);
 },[choice,quote,payment,onActive]);
 const lot=quote?.lots?.find(item=>item.id===choice);
 async function submit(){
   if(busy||locked||(!payment&&(!lot||quote?.blocked||lot.remaining<lot.payable)))return;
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
 if(!quote?.available&&!payment)return null;
 return <section className="space-y-2 rounded-2xl border border-border p-3 text-sm">
   <h3 className="font-semibold">活動儲值批次</h3>
   {quote?.blocked&&!payment?<p>此結帳單含加購或非主課程，暫不支援活動批次付款。</p>:<>
     {!payment&&<label className="block">選擇儲值批次
       <select className="mt-1 block w-full rounded-lg border p-2" value={choice}
         disabled={locked||busy} onChange={e=>setChoice(e.target.value)}>
         <option value="">使用原結帳付款方式</option>
         {quote?.lots.map(item=><option key={item.id} value={item.id}>
           {item.tier} · 實付 {item.rate}% · {item.receipt} · 餘額 {formatTwd(item.remaining)}
         </option>)}
       </select>
     </label>}
     {lot&&!payment&&<p>原價 {formatTwd(quote!.regular)}・折扣 {formatTwd(quote!.regular-lot.payable)}・扣款 {formatTwd(lot.payable)}・
       {lot.remaining<lot.payable?"此批餘額不足":"扣款後餘額 "+formatTwd(lot.remaining-lot.payable)}</p>}
     {(payment||lot)&&<button type="button" className="rounded-lg border px-3 py-2 disabled:opacity-50"
       onClick={()=>void submit()} disabled={locked||busy||(!payment&&Boolean(lot&&lot.remaining<lot.payable))}>
       {payment?"用原交易重試":"確認活動儲值扣款"}
     </button>}
   </>}
   {message&&<p role="status">{message}</p>}
 </section>;
}

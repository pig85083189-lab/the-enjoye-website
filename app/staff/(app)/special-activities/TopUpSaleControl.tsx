"use client";

import { useEffect, useState } from "react";

type Sale = {version:number;enabled:boolean;revision:string|null;reason:string|null;blocker?:string};

export default function TopUpSaleControl({activity,onChanged,onResolve}:{activity:string;onChanged:()=>Promise<void>;onResolve:(blocker:string)=>void}) {
 const [sale,setSale]=useState<Sale|null>(null);
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState("");
 const [attempt,setAttempt]=useState(0);
 const url="/api/staff/special-activities/top-up-sale";
 useEffect(()=>{
   const controller=new AbortController();
   async function load(){
     try{
       const response=await fetch(url+"?"+new URLSearchParams({activity}),{cache:"no-store",signal:controller.signal});
       const data=await response.json();
       if(!response.ok)throw Error(data.error);
       if(!controller.signal.aborted)setSale(data);
     }catch(error){
       if(!controller.signal.aborted)setNotice(error instanceof Error?error.message:"販售狀態暫時無法讀取");
     }
   }
   void load();
   return ()=>controller.abort();
 },[activity,attempt]);
 async function change(){
   if(!sale?.revision||busy)return;
   const open=!sale.enabled;
   if(!window.confirm(open?"開放此版本的正式福袋販售與收款？":"停止新購買？已收款會員仍可依原規則完成交易。"))return;
   setBusy(true);setNotice("");
   try{
     const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},
       body:JSON.stringify({activity,revision:sale.revision,open})});
     const data=await response.json();
     if(!response.ok)throw Error(data.error);
     setSale(data);
     setNotice(open?"正式販售已開啟。":"已停止新購買。");
     await onChanged();
   }catch(error){
     setNotice(error instanceof Error?error.message:"販售狀態變更失敗");
     setAttempt(value=>value+1);
   }finally{setBusy(false);}
 }
 return <div className="space-y-2">
   <p>正式販售：{sale?.enabled?"已開放":sale?"關閉":"讀取中"}</p>
   {sale?.reason&&<div className="rounded-xl bg-[#faf0e5] p-3">
     <p>{sale.reason}</p>
     <button type="button" className="min-h-11 font-semibold text-[#81152f] underline" onClick={()=>onResolve(sale.blocker ?? "")}>
       {sale.blocker === "approval" ? "前往核對發布版本" : sale.blocker === "display" ? "前往發布操作" : "查看活動設定"}
     </button>
   </div>}
   {sale?.revision&&<button type="button" className="rounded-lg border px-3 py-2 disabled:opacity-40"
     disabled={busy||(!sale.enabled&&Boolean(sale.reason))} onClick={()=>void change()}>
     {sale.enabled?"停止販售":"開啟正式販售"}
   </button>}
   {!sale&&notice&&<button type="button" className="underline" onClick={()=>{setNotice("");setAttempt(value=>value+1);}}>重新讀取</button>}
   {notice&&<p role="status">{notice}</p>}
 </div>;
}

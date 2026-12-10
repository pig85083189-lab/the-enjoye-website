"use client";

import { useEffect,useRef,useState } from "react";

type Release = {
 version:number; updatedAt:string; published:boolean; locked:boolean; approved:boolean;
 selling:boolean; saleVersion:number|null;
 prizes:{name:string;stock:number;weight:number;policy?:{amount?:number}}[];
};
const endpoint="/api/staff/products/receipts";
const button="min-h-10 rounded-lg border border-[#e7dcd2] bg-white px-3 py-2 text-sm disabled:opacity-40";

export function OilReleaseControl({organizationId,activity}:{organizationId:string;activity:string}) {
 const [release,setRelease]=useState<Release|null>(null);
 const [message,setMessage]=useState("");
 const [busy,setBusy]=useState(false);
 const pending=useRef(false);
 const query=new URLSearchParams({organizationId,oilReleaseActivity:activity}).toString();
 async function read(signal?:AbortSignal) {
   const response=await fetch(endpoint+"?"+query,{cache:"no-store",signal});
   const result=await response.json();
   if (!response.ok) throw Error(result.error||"活動狀態讀取失敗");
   setRelease(result.release);
 }
 useEffect(()=>{
   const controller=new AbortController();
   void read(controller.signal).catch(()=>{});
   return ()=>controller.abort();
   // This component is keyed by activity and organization.
   // eslint-disable-next-line react-hooks/exhaustive-deps
 },[query]);
 async function change(action:"lock"|"approve"|"enable"|"disable") {
   if (!release || pending.current) return;
   if (action==="enable" && !window.confirm("確認開啟此核准版本的正式販售？")) return;
   pending.current=true;setBusy(true);setMessage("");
   try {
     const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
       body:JSON.stringify({organizationId,activityId:activity,action:"oilRelease",releaseAction:action,
         version:release.version,updatedAt:release.updatedAt})});
     const result=await response.json();
     if(!response.ok)throw Error(result.error||"活動狀態更新失敗");
     setRelease(result.release);
   } catch(error) {
     setMessage(error instanceof Error ? error.message : "請重新讀取原活動狀態");
     await read().catch(()=>{});
   } finally {pending.current=false;setBusy(false);}
 }
 if(!release)return null;
 return <section className="space-y-2 rounded-xl border border-[#e7dcd2] bg-[#fbf5ee] p-3 text-sm">
  <h3 className="font-semibold text-[#81152f]">精油自由福袋版本與販售</h3>
  <p>第 {release.version} 版 · {release.published?"已發布":"待發布"} · {release.locked?"已鎖定":"待鎖定"} · {release.approved?"已核准":"待核准"}</p>
  <p>正式販售 {release.selling?"開啟，第 "+release.saleVersion+" 版":"關閉"}</p>
  <details><summary>核對獎池與折數</summary>
    {release.prizes.map((prize,index)=><p key={index}>{prize.name} · 庫存 {prize.stock} · 權重 {prize.weight}
      {Number.isFinite(prize.policy?.amount) && " · "+(100-Number(prize.policy?.amount))/10+" 折"}</p>)}
  </details>
  <div className="flex flex-wrap gap-2">
    <button type="button" className={button} disabled={busy} onClick={()=>void read().catch(()=>setMessage("活動狀態讀取失敗"))}>重新讀取版本</button>
    <button type="button" className={button} disabled={busy||!release.published||release.locked||release.selling} onClick={()=>void change("lock")}>鎖定發布版本</button>
    <button type="button" className={button} disabled={busy||!release.locked||release.approved||release.selling} onClick={()=>void change("approve")}>核准已鎖定版本</button>
    {release.selling
      ? <button type="button" className={button} disabled={busy} onClick={()=>void change("disable")}>停止販售</button>
      : <button type="button" className={button} disabled={busy||!release.published||!release.locked||!release.approved} onClick={()=>void change("enable")}>開啟正式販售</button>}
  </div>
  {message && <p role="status">{message}</p>}
 </section>;
}

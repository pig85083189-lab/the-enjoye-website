"use client";

import { useEffect, useRef, useState } from "react";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { formatTwd } from "@/lib/commerce/money";

const endpoint="/api/staff/commerce/course-bag-test";
type Quote={
  quote:string;course:string;regular:number;extra:number;
  awards:{id:string;prize:string;price:number;redeemedAt:string|null}[];
};

export default function CourseBagCheckoutTest({draftId,revision}:{draftId:string;revision:string}){
  const {membership}=useOrganization();
  const canTest=membership?.role==="OWNER"||membership?.role==="MANAGER";
  const [loaded,setLoaded]=useState<{revision:string;data:Quote}|null>(null);
  const [selected,setSelected]=useState("");
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const lock=useRef(false);
  const data=loaded?.revision===revision?loaded.data:null;
  const award=data?.awards.find(row=>row.id===selected&&!row.redeemedAt);
  useEffect(()=>{
    if(!canTest)return;
    const controller=new AbortController();
    fetch(endpoint+"?draft="+encodeURIComponent(draftId),{cache:"no-store",signal:controller.signal})
      .then(async response=>{
        const result=await response.json();
        if(!controller.signal.aborted){
          setLoaded(response.ok&&result.available?{revision,data:result}:null);
        }
      }).catch(()=>{if(!controller.signal.aborted)setLoaded(null);});
    return ()=>controller.abort();
  },[canTest,draftId,revision]);

  async function pay(){
    if(!data||!award||lock.current||award.price>data.regular)return;
    if(!window.confirm("執行隔離模擬付款及測試核銷？"))return;
    lock.current=true;
    setBusy(true);
    setError("");
    try{
      const key="course-bag-test-checkout:"+draftId+":"+award.id+":"+data.quote;
      const requestId=sessionStorage.getItem(key)??crypto.randomUUID();
      sessionStorage.setItem(key,requestId);
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({draft:draftId,award:award.id,quote:data.quote,requestId,simulationConfirmed:true})});
      const result=await response.json();
      if(!response.ok||result.simulated!==true)throw Error(result.error??"測試結果暫時無法確認");
      sessionStorage.removeItem(key);
      setLoaded(previous=>previous&&previous.data.quote===data.quote?{...previous,data:{
        ...previous.data,awards:previous.data.awards.map(row=>row.id===award.id?{...row,redeemedAt:result.receipt.redeemedAt}:row),
      }}:previous);
      setNotice("測試核銷完成 · "+formatTwd(result.receipt.total)+" · "+result.receipt.receiptId);
    }catch(cause){setError(cause instanceof Error?cause.message:"測試付款暫時無法完成");}
    finally{lock.current=false;setBusy(false);}
  }

  if(!canTest||!data)return null;
  return <details className="mb-3 space-y-2 rounded-xl border border-border p-3 text-sm">
    <summary className="cursor-pointer font-semibold">會員可用福袋優惠（測試）</summary>
    <p>此區使用模擬付款。下方原本的確認結帳仍為正式交易。</p>
    <label className="block">{data.course}
      <select className="block w-full rounded-lg border p-2" value={selected} disabled={busy} onChange={event=>setSelected(event.target.value)}>
        <option value="">選擇測試優惠</option>
        {data.awards.map(row=><option key={row.id} value={row.id} disabled={Boolean(row.redeemedAt)||row.price>data.regular}>
          {row.prize}{row.redeemedAt?"（已測試核銷）":row.price>data.regular?"（不適用本課程原價）":""}
        </option>)}
      </select>
    </label>
    {award&&<p>原價 {formatTwd(data.regular)} · 折抵 {formatTwd(data.regular-award.price)} · 加購 {formatTwd(data.extra)} · 模擬應付 {formatTwd(award.price+data.extra)}</p>}
    <button className="rounded-lg border px-3 py-2 disabled:opacity-50" type="button" disabled={busy||!award} onClick={()=>void pay()}>模擬付款並核銷</button>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
  </details>;
}

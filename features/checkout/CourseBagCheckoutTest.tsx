"use client";

import { useEffect, useRef, useState } from "react";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { formatTwd } from "@/lib/commerce/money";

const endpoint="/api/staff/commerce/course-bag-test";
type Quote={
  quote:string;extra:number;
  courses:{lineId:string;courseId:string;name:string;regular:number;eligible:boolean}[];
  addOns:{id:string;name:string;amount:number}[];
  awards:{id:string;prize:string;price:number;redeemedAt:string|null}[];
};

export default function CourseBagCheckoutTest({draftId,revision}:{draftId:string;revision:string}){
  const {membership}=useOrganization();
  const canTest=membership?.role==="OWNER"||membership?.role==="MANAGER";
  const [loaded,setLoaded]=useState<{revision:string;data:Quote}|null>(null);
  const [selected,setSelected]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const lock=useRef(false);
  const data=loaded?.revision===revision?loaded.data:null;
  const lines=data?.courses.map(course=>({...course,award:course.eligible
    ?data.awards.find(row=>row.id===selected[course.lineId]&&!row.redeemedAt&&row.price<=course.regular):undefined}))??[];
  const selections=lines.filter(line=>line.award).map(line=>({lineId:line.lineId,award:line.award!.id}));
  const total=lines.reduce((sum,line)=>sum+(line.award?.price??line.regular),data?.extra??0);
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
    if(!data||!selections.length||lock.current)return;
    if(!window.confirm("執行隔離模擬付款及測試核銷？"))return;
    lock.current=true;
    setBusy(true);
    setError("");
    try{
      const key="course-bag-test-checkout:"+draftId+":"+data.quote+":"+selections.map(s=>s.lineId+"="+s.award).join(",");
      const requestId=sessionStorage.getItem(key)??crypto.randomUUID();
      sessionStorage.setItem(key,requestId);
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({draft:draftId,selections,quote:data.quote,requestId,simulationConfirmed:true})});
      const result=await response.json();
      if(!response.ok||result.simulated!==true)throw Error(result.error??"測試結果暫時無法確認");
      sessionStorage.removeItem(key);
      setLoaded(previous=>previous&&previous.data.quote===data.quote?{...previous,data:{
        ...previous.data,awards:previous.data.awards.map(row=>selections.some(selection=>selection.award===row.id)?{...row,redeemedAt:result.receipt.redeemedAt}:row),
      }}:previous);
      setNotice("測試核銷完成 · "+formatTwd(result.receipt.total)+" · "+result.receipt.receiptId);
    }catch(cause){setError(cause instanceof Error?cause.message:"測試付款暫時無法完成");}
    finally{lock.current=false;setBusy(false);}
  }

  if(!canTest||!data)return null;
  return <details className="mb-3 space-y-2 rounded-xl border border-border p-3 text-sm">
    <summary className="cursor-pointer font-semibold">會員可用福袋優惠（測試）</summary>
    <p>此區使用模擬付款。下方原本的確認結帳仍為正式交易。</p>
    {lines.map(line=><div key={line.lineId} className="space-y-1 border-b pb-2">
      <label className="block">{line.name} · 原價 {formatTwd(line.regular)}
        <select className="block w-full rounded-lg border p-2" value={selected[line.lineId]??""}
          disabled={busy||!line.eligible} onChange={event=>{
            const value=event.target.value;
            setSelected(previous=>({...previous,[line.lineId]:value}));
          }}>
          <option value="">{line.eligible?"不使用福袋優惠":"不在測試適用課程名單"}</option>
          {line.eligible&&data.awards.map(row=><option key={row.id} value={row.id}
            disabled={Boolean(row.redeemedAt)||row.price>line.regular||selections.some(other=>other.lineId!==line.lineId&&other.award===row.id)}>
            {row.prize}{row.redeemedAt?"（已測試核銷）":row.price>line.regular?"（高於課程原價）":""}
          </option>)}
        </select>
      </label>
      <p>{line.award?"福袋專屬課程價 "+formatTwd(line.award.price)+" · 省下金額 "+formatTwd(line.regular-line.award.price):"本課程應收 "+formatTwd(line.regular)}</p>
    </div>)}
    {data.addOns.map(line=><p key={line.id}>加購 {line.name} · {formatTwd(line.amount)}</p>)}
    <p className="font-semibold">模擬應付 {formatTwd(total)}</p>
    <button className="rounded-lg border px-3 py-2 disabled:opacity-50" type="button"
      disabled={busy||!selections.length||Boolean(notice)} onClick={()=>void pay()}>模擬付款並核銷</button>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
  </details>;
}

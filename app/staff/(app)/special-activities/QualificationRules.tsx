"use client";
import { useState } from "react";
import { catalogKinds, draftRule, ruleKinds, type Catalog, type CatalogKind, type Kind, type Rule } from "@/lib/special-activities/qualification";
const url = "/api/staff/special-activities/rules";
const field = "rounded-lg border p-2";
const titles = { perGrant:"每次核發",dailyCap:"每日上限",monthlyCap:"每月上限",activityCap:"活動總上限",validDays:"資格有效天數" };
const unavailable = new Set<Kind>(["top_up","check_in","group"]);

export default function QualificationRules({ activity }: { activity: string }) {
  const [draft,setDraft]=useState<Rule>(draftRule);
  const [version,setVersion]=useState<number|null>(null);
  const [options,setOptions]=useState<Catalog>({});
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [matches,setMatches]=useState<Record<number,string>>({});
  const [transaction,setTransaction]=useState("");
  async function run(action:"load"|"save"|"preview"|"checkout") {
    if(busy)return;
    setBusy(true);setNotice("");
    try {
      const response=action==="load"?await fetch(url+"?activity="+encodeURIComponent(activity),{cache:"no-store"}):
        await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action,id:activity,version,configuration:draft,transactionId:transaction,
            matches:draft.conditions.map((_,index)=>matches[index]==="yes"?true:matches[index]==="no"?false:null)})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||"操作未完成");
      if(action==="load"){setDraft(data.configuration??draftRule);setVersion(data.version);setOptions(data.options);setMatches({});}
      if(action==="save"){setVersion(data.version);setNotice("資格規則版本 "+data.version+" 已儲存。");}
      if(action==="preview"||action==="checkout")setNotice(data.matched===null?"資料不足，無法判定。":data.matched?"符合規則。":"未符合規則。");
    }catch(error){setNotice(error instanceof Error?error.message:"操作暫時無法完成");}
    finally{setBusy(false);}
  }
  return <section className="space-y-3 border-t pt-3 text-sm">
    <h3 className="font-semibold">活動資格規則</h3>
    <button type="button" className={field} disabled={busy} onClick={()=>void run("load")}>讀取資格規則</button>
    {version!==null&&<fieldset disabled={busy} className="space-y-3">
      <p>目前版本 {version||"尚未儲存"}。存為新版本後，新完成結帳才適用。</p>
      <div className="flex flex-wrap gap-3">
        <label>核發模式 <select className={field} value={draft.mode} onChange={e=>setDraft({...draft,mode:e.target.value as Rule["mode"]})}>
          <option value="manual">手動</option><option value="automatic">自動</option><option value="mixed">混合</option>
        </select></label>
        <label>條件組合 <select className={field} value={draft.logic} onChange={e=>setDraft({...draft,logic:e.target.value as Rule["logic"]})}>
          <option value="AND">AND 全部符合</option><option value="OR">OR 任一符合</option>
        </select></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={draft.checkoutActive===true}
        onChange={e=>setDraft({...draft,checkoutActive:e.target.checked})}/>
        啟用結帳自動核發（只支援已完成驗證的結帳條件）
      </label>
      {draft.conditions.map((condition,index)=>{
        const optionsForKind=catalogKinds.some(k=>k===condition.kind)?options[condition.kind as CatalogKind]:undefined;
        const needsValue=["single_spend","total_spend","treatment_count"].includes(condition.kind);
        const patch=(kind:Kind,value:string)=>setDraft({...draft,conditions:draft.conditions.map((row,i)=>i===index?{kind,value}:row)});
        return <div className="flex flex-wrap gap-2" key={index}>
          <select aria-label={"條件 "+(index+1)} className={field} value={condition.kind} onChange={e=>{patch(e.target.value as Kind,"");setMatches({});}}>
            {Object.entries(ruleKinds).map(([id,label])=><option key={id} value={id} disabled={unavailable.has(id as Kind)}>{label}{unavailable.has(id as Kind)?"（尚未串接）":""}</option>)}
          </select>
          {optionsForKind&&<select aria-label="正式選項" className={field} value={condition.value} onChange={e=>patch(condition.kind,e.target.value)}>
            <option value="">{optionsForKind.length?"請選擇":"目前無有效正式項目"}</option>{optionsForKind.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select>}
          {needsValue&&<input aria-label="條件數值" className={field} inputMode="decimal" value={condition.value} onChange={e=>patch(condition.kind,e.target.value)}/>}
          <select aria-label="模擬條件結果" className={field} value={matches[index]??""} onChange={e=>setMatches({...matches,[index]:e.target.value})}>
            <option value="">模擬：資料未知</option><option value="yes">模擬：符合</option><option value="no">模擬：不符合</option>
          </select>
          <button type="button" className={field} disabled={draft.conditions.length===1}
            onClick={()=>{setDraft({...draft,conditions:draft.conditions.filter((_,i)=>i!==index)});setMatches({});}}>移除</button>
        </div>;
      })}
      <button type="button" className={field} disabled={draft.conditions.length>=12}
        onClick={()=>setDraft({...draft,conditions:[...draft.conditions,{kind:"line_member",value:""}]})}>新增條件</button>
      <div className="flex flex-wrap gap-3">
        {Object.entries(titles).map(([key,label])=>{
          const name=key as keyof typeof titles;
          return <label key={key}>{label} <input type="number" min={1} className={field+" w-20"} value={draft[name]||""} onChange={e=>setDraft({...draft,[name]:Number(e.target.value)})}/></label>;
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={field} onClick={()=>void run("preview")}>預覽條件組合</button>
        <button type="button" className={field} onClick={()=>void run("save")}>儲存為新版本</button>
      </div>
      <div className="flex flex-wrap gap-2">
        <input aria-label="正式交易編號" placeholder="正式交易 UUID" className={field} value={transaction} onChange={e=>setTransaction(e.target.value)}/>
        <button type="button" className={field} disabled={!transaction.trim()} onClick={()=>void run("checkout")}>唯讀驗證結帳條件</button>
      </div>
    </fieldset>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}

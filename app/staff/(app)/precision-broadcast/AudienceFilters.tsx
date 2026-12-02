"use client";
import { useState, useEffect, useRef } from "react";
const quick=["全部會員","指定會員","指定療程顧客","久未回訪顧客","持有套票顧客","當月生日會員","諮詢未預約顧客","今日待關懷顧客"];
const kinds=["累積消費金額","指定期間消費金額","單筆消費金額","累積消費次數","指定期間到店次數","未回訪天數","曾做過指定療程","從未做過指定療程","套票剩餘堂數","套票到期天數","套票狀況","儲值金餘額","會員點數","生日月份","預約狀況","加入會員天數"];
const periods=["本月","最近 30 天","最近 90 天","最近半年","最近一年"];
const field="w-full min-w-0 rounded-xl border border-[#e8ded8] bg-white px-3 py-2 text-sm";
type Rule={kind:string;op:string;value:string;period:string};
type Saved={name:string;logic:string;rules:Rule[]};
const blank=():Rule=>({kind:kinds[0],op:"大於或等於",value:"",period:periods[0]});
const rule=(kind:string,value:string,op="大於或等於"):Rule=>({...blank(),kind,value,op});
const presets:Saved[]=[
 {name:"VIP 高消費會員",logic:"符合全部條件",rules:[rule("累積消費金額","30000")]},
 {name:"高價值顧客回訪",logic:"符合全部條件",rules:[rule("累積消費金額","10000"),rule("未回訪天數","60")]},
 {name:"當月生日會員",logic:"符合全部條件",rules:[rule("生日月份","當月生日")]},
 {name:"套票續購提醒",logic:"符合全部條件",rules:[rule("套票狀況","持有套票"),rule("套票剩餘堂數","1","小於或等於")]},
 {name:"儲值金使用提醒",logic:"符合全部條件",rules:[rule("儲值金餘額","2000"),rule("預約狀況","尚未預約")]},
 {name:"新會員體驗邀請",logic:"符合全部條件",rules:[rule("加入會員天數","6","小於或等於"),rule("累積消費次數","0","等於")]},
];
const choices=(kind:string)=>kind==="生日月份"?["當月生日","下個月生日"]:kind==="預約狀況"?["尚未預約","已有預約","諮詢後未預約"]:kind==="套票狀況"?["持有套票","已使用完畢","即將到期"]:[];
const isCourse=(kind:string)=>kind.includes("指定療程");
const valid=(r:Rule)=>r.value.trim()!==""&&(choices(r.kind).length>0||isCourse(r.kind)||(/^\d+(\.\d{1,2})?$/.test(r.value)&&Number.isFinite(Number(r.value))&&Number(r.value)>=0&&(r.kind.includes("金額")||r.kind.includes("儲值")||Number.isInteger(Number(r.value)))));
export default function AudienceFilters({onCount}:{onCount:(count:number|null)=>void}){
 const [mode,setMode]=useState("快速選擇");
 const [aud,setAud]=useState(quick[0]);
 const [quickService,setQuickService]=useState("");
 const [logic,setLogic]=useState("符合全部條件");
 const [rules,setRules]=useState<Rule[]>([blank()]);
 const [saved,setSaved]=useState<Saved[]>(()=>presets.map(s=>({...s,rules:s.rules.map(r=>({...r}))})));
 const [editing,setEditing]=useState<number|null>(null);
 const [name,setName]=useState("");
 const [notice,setNotice]=useState("");
 const [summary,setSummary]=useState("");
 const patch=(i:number,p:Partial<Rule>)=>{setRules(old=>old.map((r,j)=>j===i?{...r,...p}:r));setSummary("");setNotice("")};
 const describe=(r:Rule)=>[r.kind,r.kind.includes("指定期間")?r.period:"",choices(r.kind).length||isCourse(r.kind)?"":r.op,(isCourse(r.kind)?services.find(s=>s.id===r.value)?.name??r.value:r.value)].filter(Boolean).join(" ");
 const previewCheck=()=>{if(mode==="快速選擇"){setSummary(aud==="指定療程顧客"?aud+"："+(services.find(s=>s.id===quickService)?.name??""):aud);return}if(!rules.every(valid)){setNotice("請完整填寫有效篩選條件。");return}setSummary(rules.map(describe).join(logic==="符合全部條件"?" 而且 ":" 或者 "));setNotice("")};
 const [services,setServices]=useState<{id:string;name:string}[]>([]);
 const [serviceError,setServiceError]=useState("");
 useEffect(()=>{const controller=new AbortController();fetch("/api/staff/precision-broadcast/audience-count",{cache:"no-store",signal:controller.signal}).then(async r=>{const d=await r.json();if(!r.ok||!Array.isArray(d.services))throw Error("catalog");setServices(d.services)}).catch(()=>{if(!controller.signal.aborted)setServiceError("正式課程清單讀取失敗，請重新整理。")});return()=>controller.abort()},[]);
 const [loading,setLoading]=useState(false);
 const request=useRef(0);
 useEffect(()=>{request.current++;onCount(null);setLoading(false);},[mode,aud,logic,rules,quickService,onCount]);
 const check=async()=>{if(mode==="快速選擇"&&aud==="指定療程顧客"&&!quickService){setNotice("請先選擇正式療程。");return}if(mode!=="快速選擇"&&!rules.every(valid)){setNotice("請完整填寫有效篩選條件。");return}previewCheck();const id=++request.current;onCount(null);setLoading(true);setNotice("");try{const response=await fetch("/api/staff/precision-broadcast/audience-count",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(mode==="快速選擇"&&aud==="指定療程顧客"?{mode:"進階篩選",logic:"符合全部條件",rules:[rule("曾做過指定療程",quickService)]}:{mode,aud,logic,rules}),cache:"no-store"});const data=await response.json();if(id!==request.current)return;if(!response.ok||!Number.isSafeInteger(data.count)||data.count<0){setNotice(data.error||"查詢失敗");return}onCount(data.count);setNotice("已查詢有效綁定會員；手機推播權限尚未串接。")}catch{if(id===request.current)setNotice("查詢失敗，請稍後再試。")}finally{if(id===request.current)setLoading(false)}};
 return <div className="space-y-3 text-sm"><h3 className="font-medium">選擇發送對象</h3>
 <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#f8f5f2] p-1">{["快速選擇","進階篩選","常用篩選"].map(m=><button key={m} type="button" aria-pressed={mode===m} onClick={()=>{setMode(m);setSummary("");setNotice("")}} className={"rounded-lg px-1 py-2 "+(mode===m?"bg-[#ead9cf] font-semibold":"")}>{m}</button>)}</div>
 {mode==="快速選擇"?<><select aria-label="快速選擇發送對象" className={field} value={aud} onChange={e=>{setAud(e.target.value);setSummary("")}}>{quick.map(a=><option key={a}>{a}</option>)}</select>{aud==="指定療程顧客"&&<><select aria-label="指定療程" className={field} value={quickService} onChange={e=>{setQuickService(e.target.value);setSummary("")}}><option value="">請選擇正式療程</option>{services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select>{serviceError&&<p role="alert">{serviceError}</p>}</>}</>:mode==="常用篩選"?<div className="space-y-2"><p className="text-xs text-[#806b5b]">介面預覽：常用條件僅保留於本次頁面，尚未同步資料庫。</p>{saved.length===0&&<p className="rounded-xl bg-[#f8f5f2] p-3">尚無常用篩選，請先建立進階條件。</p>}{saved.map((s,i)=><div key={i} className="space-y-2 rounded-xl border border-[#e8ded8] bg-[#f8f5f2] p-3"><p className="font-semibold">{s.name}</p><p className="break-words text-xs text-[#806b5b]">{s.rules.map(describe).join(s.logic==="符合全部條件"?" 而且 ":" 或者 ")}</p><div className="flex flex-wrap gap-2"><button type="button" className="rounded-lg bg-[#ead9cf] px-3 py-2" onClick={()=>{setRules(s.rules.map(r=>({...r})));setLogic(s.logic);setEditing(null);setName("");setMode("進階篩選");setSummary(s.rules.map(describe).join(s.logic==="符合全部條件"?" 而且 ":" 或者 "));setNotice("")}}>直接套用</button><button type="button" className="rounded-lg bg-white px-3 py-2" onClick={()=>{setRules(s.rules.map(r=>({...r})));setLogic(s.logic);setEditing(i);setName(s.name);setMode("進階篩選");setSummary("");setNotice("")}}>編輯</button><button type="button" className="px-2 text-[#806b5b]" aria-label={"刪除 "+s.name} onClick={()=>{setSaved(old=>old.filter((_,j)=>j!==i));setEditing(null);setName("")}}>刪除</button></div></div>)}<button type="button" className="w-full rounded-xl border border-[#e8ded8] p-2" onClick={()=>{setRules([blank()]);setLogic("符合全部條件");setEditing(null);setName("");setMode("進階篩選");setSummary("");setNotice("")}}>＋ 新增自訂篩選</button></div>:<div className="space-y-3">
 <fieldset className="space-y-2"><legend>篩選方式</legend>{["符合全部條件","符合任一條件"].map(l=><label key={l} className="block"><input type="radio" name="audience-logic" checked={logic===l} onChange={()=>{setLogic(l);setSummary("")}}/> {l}（{l==="符合全部條件"?"AND":"OR"}）</label>)}</fieldset>
 {rules.map((r,i)=><div key={i} className="space-y-2">{i>0&&<p className="text-center text-xs text-[#92755e]">{logic==="符合全部條件"?"而且":"或者"}</p>}<div className="space-y-2 rounded-xl bg-[#f8f5f2] p-3"><div className="flex justify-between"><span>條件 {i+1}</span><button type="button" disabled={rules.length===1} className="text-[#92755e] disabled:opacity-40" onClick={()=>{setRules(old=>old.filter((_,j)=>j!==i));setSummary("")}}>移除</button></div><select aria-label={"條件 "+(i+1)} className={field} value={r.kind} onChange={e=>patch(i,{kind:e.target.value,value:"",op:"大於或等於"})}>{kinds.map(k=><option key={k}>{k}</option>)}</select>
 {r.kind.includes("指定期間")&&<select aria-label="期間" className={field} value={r.period} onChange={e=>patch(i,{period:e.target.value})}>{periods.map(p=><option key={p}>{p}</option>)}</select>}
 {choices(r.kind).length>0?<select aria-label="條件值" className={field} value={r.value} onChange={e=>patch(i,{value:e.target.value})}><option value="">請選擇</option>{choices(r.kind).map(c=><option key={c}>{c}</option>)}</select>:isCourse(r.kind)?<><select aria-label="正式療程" className={field} value={r.value} onChange={e=>patch(i,{value:e.target.value})}><option value="">請選擇正式療程</option>{services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select>{serviceError&&<p role="alert">{serviceError}</p>}</>:<div className="grid grid-cols-2 gap-2"><select aria-label="比較方式" className={field} value={r.op} onChange={e=>patch(i,{op:e.target.value})}>{["大於或等於","小於或等於","等於"].map(o=><option key={o}>{o}</option>)}</select><input aria-label="數值" className={field} type="number" min="0" step={r.kind.includes("金額")||r.kind.includes("儲值")?"0.01":"1"} placeholder={r.kind.includes("金額")||r.kind.includes("儲值")?"金額（元）":r.kind.includes("天數")?"天":r.kind.includes("堂數")?"堂":r.kind.includes("點數")?"點":"次"} value={r.value} onChange={e=>patch(i,{value:e.target.value})}/></div>}</div></div>)}
 <button type="button" disabled={rules.length>=10} className="w-full rounded-xl border border-[#e8ded8] p-2 disabled:opacity-40" onClick={()=>{setRules(old=>[...old,blank()]);setSummary("")}}>＋ 新增篩選條件</button>
 <div className="flex gap-2"><input className={field} aria-label="常用篩選名稱" placeholder="常用篩選名稱" maxLength={40} value={name} onChange={e=>setName(e.target.value)}/><button type="button" className="shrink-0 rounded-xl bg-[#ead9cf] px-3" onClick={()=>{if(!name.trim()||!rules.every(valid)){setNotice("請填寫名稱及有效條件。");return}const entry={name:name.trim(),logic,rules:rules.map(r=>({...r}))};setSaved(old=>editing===null?[...old,entry]:old.map((s,i)=>i===editing?entry:s));setEditing(null);setName("");setMode("常用篩選");setSummary("");setNotice("已儲存於本次頁面（尚未同步）。")}}>{editing===null?"儲存":"更新"}</button></div></div>}
 {mode!=="常用篩選"&&<button type="button" disabled={loading} onClick={check} className="w-full rounded-xl bg-[#ead9cf] p-3 font-medium">{loading?"查詢中…":"查詢符合條件的會員"}</button>}
 {notice&&<p role="status" className="text-[#806b5b]">{notice}</p>}{summary&&<div role="status" className="space-y-1 rounded-xl bg-[#f8f5f2] p-3"><p className="font-medium">本次篩選條件</p><p className="break-words">{summary}</p><p className="text-xs text-[#806b5b]">查詢範圍為有效綁定會員，非已授權推播人數。</p></div>}</div>;
}

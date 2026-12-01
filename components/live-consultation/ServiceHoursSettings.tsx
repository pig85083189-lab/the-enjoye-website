"use client";
import {useEffect,useState} from "react";
type Day={start:string;end:string}|null;
type Settings={paused:boolean;weekly:Day[];holidays:string[];updated_at:string|null};
const endpoint="/api/staff/live-consultations/service-hours";
const days=["星期一","星期二","星期三","星期四","星期五","星期六","星期日"];
export default function ServiceHoursSettings(){
 const [open,setOpen]=useState(false),[settings,setSettings]=useState<Settings|null>(null),[date,setDate]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[reload,setReload]=useState(0);
 useEffect(()=>{if(!open)return;let live=true;setSettings(null);setNotice("");fetch(endpoint,{cache:"no-store"}).then(async r=>{if(!r.ok)throw Error();return r.json()}).then(d=>{if(live)setSettings(d.settings)}).catch(()=>{if(live)setNotice("無法讀取設定，請重試")});return()=>{live=false}},[open,reload]);
 const changeDay=(i:number,d:Day)=>setSettings(s=>s?{...s,weekly:s.weekly.map((v,j)=>i===j?d:v)}:s);
 const save=async()=>{if(!settings||busy)return;if(settings.weekly.some(d=>d&&d.start>=d.end)){setNotice("結束時間必須晚於開始時間");return}setBusy(true);setNotice("");try{const r=await fetch(endpoint,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(settings)});if(!r.ok)throw Error();const d=await r.json();setSettings(d.settings);setNotice("已儲存服務時間")}catch{setNotice("儲存失敗，請重試")}finally{setBusy(false)}};
 return <div className="rounded-2xl border border-border bg-surface p-3"><button type="button" disabled={busy} onClick={()=>setOpen(v=>!v)} aria-expanded={open} className="text-sm font-medium text-primary">{open?"收合服務時間設定":"諮詢服務時間設定"}</button>
 {open&&<div className="mt-3 space-y-4"><p className="text-xs text-secondary-text">台灣時間（UTC+8）。非服務時間仍可留言。未設定的日期不提供即時服務。</p>
 {!settings?<><p role="status">{notice||"載入中…"}</p>{notice&&<button onClick={()=>setReload(v=>v+1)}>重試</button>}</>:<fieldset disabled={busy} className="space-y-3"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={settings.paused} onChange={e=>setSettings({...settings,paused:e.target.checked})}/>暫停諮詢服務</label>
 {days.map((day,i)=>{const d=settings.weekly[i];return <div key={day} className="flex flex-wrap items-center gap-2 text-sm"><label className="flex items-center gap-2 min-w-24"><input type="checkbox" checked={!!d} onChange={e=>changeDay(i,e.target.checked?{start:"10:00",end:"18:00"}:null)}/>{day}</label>{d?<><input aria-label={day+"開始時間"} type="time" value={d.start} onChange={e=>changeDay(i,{...d,start:e.target.value})} className="rounded-lg border border-border p-2"/><span>至</span><input aria-label={day+"結束時間"} type="time" value={d.end} onChange={e=>changeDay(i,{...d,end:e.target.value})} className="rounded-lg border border-border p-2"/></>:<span className="text-secondary-text">休息</span>}</div>})}
 <h3 className="text-sm font-medium">特殊休假日期</h3><div className="flex flex-wrap gap-2"><input aria-label="特殊休假日期" type="date" value={date} onChange={e=>setDate(e.target.value)} className="rounded-lg border border-border p-2"/><button type="button" disabled={!date||settings.holidays.includes(date)||settings.holidays.length>=366} onClick={()=>{setSettings({...settings,holidays:[...settings.holidays,date].sort()});setDate("")}} className="rounded-lg border border-border px-3">新增日期</button></div>
 {settings.holidays.map(d=><div key={d} className="flex gap-3 text-sm"><span>{d}</span><button type="button" className="text-primary" onClick={()=>setSettings({...settings,holidays:settings.holidays.filter(v=>v!==d)})}>移除</button></div>)}
 <button type="button" onClick={()=>void save()} className="rounded-xl bg-primary px-4 py-2 text-sm text-white">{busy?"儲存中…":"儲存服務時間"}</button><p role="status" className="text-sm">{notice}</p></fieldset>}</div>}</div>
}

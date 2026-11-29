"use client";
import {useEffect,useState} from "react";
type Addon={id?:string;name:string;description:string;price_twd:number;duration_minutes:number;is_active:boolean};
const blank=():Addon=>({name:"",description:"",price_twd:0,duration_minutes:0,is_active:false});
export function BookingAddonManager(){
 const [rows,setRows]=useState<Addon[]>([]),[draft,setDraft]=useState<Addon|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 async function load(){try{const r=await fetch("/api/staff/booking-addons",{cache:"no-store"});const j=await r.json();if(!r.ok||!Array.isArray(j.addons))throw Error();setRows(j.addons)}catch{setMessage("加購資料暫時無法讀取")}}
 useEffect(()=>{void load()},[]);
 async function save(){if(!draft||busy)return;setBusy(true);setMessage("");try{const r=await fetch("/api/staff/booking-addons",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(draft)});if(!r.ok)throw Error();setDraft(null);await load();setMessage("已儲存")}catch{setMessage("儲存失敗，請確認欄位後重試")}finally{setBusy(false)}}
 return <section className="space-y-3 rounded-2xl border border-border bg-surface p-4">
 <div className="flex items-center justify-between"><h2 className="font-semibold">加購項目</h2><button type="button" className="rounded-full bg-primary px-4 py-2 text-white" onClick={()=>setDraft(blank())}>＋ 新增加購</button></div>
 <p className="text-sm text-secondary-text">目前為管理設定階段，尚未開放會員線上加購。</p>
 {message&&<p role="status">{message}</p>}
 {rows.map(a=><div key={a.id} className="flex items-center justify-between gap-3 rounded-xl border border-border p-3"><div><strong>{a.name}</strong><p className="text-sm text-secondary-text">NT$ {a.price_twd} · {a.duration_minutes} 分鐘 · {a.is_active?"販售中":"已停售"}</p></div><button type="button" onClick={()=>setDraft({...a})}>編輯</button></div>)}
 {!rows.length&&<p className="text-sm text-secondary-text">尚無加購項目</p>}
 {draft&&<form className="space-y-3 border-t border-border pt-3" onSubmit={e=>{e.preventDefault();void save()}}>
 <label className="block">名稱<input required maxLength={120} className="block w-full rounded-lg border border-border p-2" value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
 <label className="block">介紹<textarea maxLength={2000} className="block w-full rounded-lg border border-border p-2" value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/></label>
 <label className="block">加購價格（NT$）<input type="number" required min={0} max={1000000} className="block w-full rounded-lg border border-border p-2" value={draft.price_twd} onChange={e=>setDraft({...draft,price_twd:Number(e.target.value)})}/></label>
 <label className="block">增加時間（分鐘）<input type="number" required min={0} max={240} className="block w-full rounded-lg border border-border p-2" value={draft.duration_minutes} onChange={e=>setDraft({...draft,duration_minutes:Number(e.target.value)})}/></label>
 <label className="flex gap-2"><input type="checkbox" checked={draft.is_active} onChange={e=>setDraft({...draft,is_active:e.target.checked})}/>販售中</label>
 <div className="flex gap-3"><button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-white">儲存</button><button type="button" disabled={busy} onClick={()=>setDraft(null)}>取消</button></div>
 </form>}
 </section>
}

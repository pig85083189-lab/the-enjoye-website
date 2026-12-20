"use client";
import {useEffect,useState} from "react";
type Addon={id?:string;image_url?:string|null;name:string;description:string;price_twd:number;duration_minutes:number;is_active:boolean;online_enabled?:boolean};
const blank=():Addon=>({name:"",description:"",price_twd:0,duration_minutes:0,is_active:false});
export function BookingAddonManager(){
 const [rows,setRows]=useState<Addon[]>([]),[draft,setDraft]=useState<Addon|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const [selected,setSelected]=useState<string[]>([]),[queue,setQueue]=useState<string[]>([]),[queueIndex,setQueueIndex]=useState(0),[savedCount,setSavedCount]=useState(0),[draftCache,setDraftCache]=useState<Record<string,Addon>>({});
 async function load(){try{const r=await fetch("/api/staff/booking-addons",{cache:"no-store"});const j=await r.json();if(!r.ok||!Array.isArray(j.addons))throw Error();setRows(j.addons);setSelected(old=>old.filter(id=>j.addons.some((a:Addon)=>a.id===id)))}catch{setMessage("加購資料暫時無法讀取")}}
 useEffect(()=>{void load()},[]);
 async function upload(file:File){
 if(!draft||busy)return;
 if(file.size>3500000||!["image/jpeg","image/png","image/webp"].includes(file.type)){setMessage("請使用 3.5 MB 以內的 JPG、PNG 或 WebP");return;}
 setBusy(true);setMessage("");
 try{const form=new FormData();form.append("image",file);const r=await fetch("/api/staff/booking-addons/image",{method:"POST",body:form});const j=await r.json();if(!r.ok||typeof j.url!=="string")throw Error();setDraft(old=>old?{...old,image_url:j.url}:old);setMessage("圖片已上傳，請按儲存");}catch{setMessage("圖片上傳失敗")}finally{setBusy(false)}
 }
 async function save(){
 if(!draft||busy)return;setBusy(true);setMessage("");
 try{
  const r=await fetch("/api/staff/booking-addons",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(draft)});
  if(!r.ok){const j=await r.json().catch(()=>null);throw Error(typeof j?.error==="string"?j.error:"儲存失敗，請確認欄位後重試")}
  if(queue.length&&draft.id){
   const done=savedCount+1;setSavedCount(done);
   setDraftCache(old=>{const next={...old};delete next[draft.id!];return next});
   const r2=await fetch("/api/staff/booking-addons",{cache:"no-store"});const j2=await r2.json().catch(()=>null);
   const fresh:Addon[]=Array.isArray(j2?.addons)?j2.addons:rows;setRows(fresh);
   if(queueIndex+1<queue.length){const nextId=queue[queueIndex+1];const found=draftCache[nextId]||fresh.find(a=>a.id===nextId);setQueueIndex(queueIndex+1);if(found)setDraft({...found});setMessage(`已儲存，繼續第 ${queueIndex+2} 項`)}
   else{setQueue([]);setQueueIndex(0);setSelected([]);setDraft(null);setMessage(`依次編輯完成，已更新 ${done} 項`)}
  }else{setDraft(null);await load();setMessage("已儲存")}
 }catch(e){setMessage(e instanceof Error&&e.message?e.message:"儲存失敗，請確認欄位後重試")}finally{setBusy(false)}
 }
 function startQueue(){
  const ids=rows.filter(a=>a.id&&selected.includes(a.id)).map(a=>a.id!);
  if(!ids.length||busy)return;
  const first=rows.find(a=>a.id===ids[0]);if(!first)return;
  setQueue(ids);setQueueIndex(0);setSavedCount(0);setDraftCache({});setDraft({...first});setMessage("");
 }
 function moveQueue(nextIndex:number){
  if(!queue.length||busy)return;
  const cache={...draftCache};if(draft?.id)cache[draft.id]={...draft};setDraftCache(cache);
  if(nextIndex>=queue.length){setQueue([]);setQueueIndex(0);setDraft(null);setMessage(savedCount?`依次編輯結束，已更新 ${savedCount} 項`:"依次編輯結束，尚未儲存任何項目");return}
  const id=queue[nextIndex];const item=cache[id]||rows.find(a=>a.id===id);if(!item)return;
  setQueueIndex(nextIndex);setDraft({...item});setMessage("");
 }
 function endQueue(){if(busy)return;setQueue([]);setQueueIndex(0);setDraft(null);setMessage(savedCount?`依次編輯結束，已更新 ${savedCount} 項`:"已結束依次編輯")}
 return <section className="space-y-3 rounded-2xl border border-border bg-surface p-4">
 <div className="flex items-center justify-between"><h2 className="font-semibold">加購項目</h2><button type="button" className="rounded-full bg-primary px-4 py-2 text-white" disabled={busy} onClick={()=>{setQueue([]);setDraft(blank())}}>＋ 新增加購</button></div>
 <p className="text-sm text-secondary-text">設定適用課程、美容師及線上販售；正式預約仍受系統開關控制。</p>
 {message&&<p role="status">{message}</p>}
 {rows.length>0&&<div className="flex flex-wrap items-center gap-3 rounded-xl bg-surface-muted p-3">
 <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="h-6 w-6" disabled={busy||queue.length>0} checked={rows.length>0&&rows.every(a=>a.id&&selected.includes(a.id))} onChange={e=>setSelected(e.target.checked?rows.map(a=>a.id!).filter(Boolean):[])}/>全選</label>
 <span className="text-sm">已勾選 {selected.length} 項</span>
 <button type="button" disabled={busy||!selected.length||queue.length>0} onClick={startQueue} className="min-h-11 rounded-lg bg-primary px-4 py-2 text-white disabled:opacity-50">依次編輯已勾選</button>
 {selected.length>0&&<button type="button" disabled={busy||queue.length>0} onClick={()=>setSelected([])} className="min-h-11 px-2">取消全選</button>}
 </div>}
 {rows.map(a=><div key={a.id} className="flex items-center justify-between gap-3 rounded-xl border border-border p-3"><div className="flex min-w-0 items-center gap-3"><input type="checkbox" aria-label={`勾選 ${a.name}`} className="h-6 w-6 shrink-0" disabled={busy||queue.length>0||!a.id} checked={!!a.id&&selected.includes(a.id)} onChange={e=>{if(!a.id)return;setSelected(old=>e.target.checked?[...old,a.id!]:old.filter(id=>id!==a.id))}}/>{a.image_url&&<img src={a.image_url} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover"/>}<div className="min-w-0"><strong>{a.name}</strong><p className="text-sm text-secondary-text">NT$ {a.price_twd} · {a.duration_minutes} 分鐘 · {a.is_active?"販售中":"已停售"}</p></div></div><button type="button" className="min-h-11 shrink-0 px-2" disabled={busy} onClick={()=>{setQueue([]);setDraft({...a})}}>編輯</button></div>)}
 {!rows.length&&<p className="text-sm text-secondary-text">尚無加購項目</p>}
 {draft&&<form className="space-y-3 border-t border-border pt-3" onSubmit={e=>{e.preventDefault();void save()}}>{queue.length>0&&<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-muted p-3"><strong>依次編輯：第 {queueIndex+1} 項／共 {queue.length} 項</strong><span className="text-sm">已儲存 {savedCount} 項</span></div>}
 <div className="space-y-2"><p className="font-medium">加購圖片（選填）</p>{draft.image_url&&<img src={draft.image_url} alt="加購圖片預覽" className="h-40 w-40 rounded-xl object-cover"/>}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void upload(file)}}/>{draft.image_url&&<button type="button" disabled={busy} onClick={()=>setDraft({...draft,image_url:null})}>移除圖片</button>}<p className="text-xs text-secondary-text">JPG、PNG、WebP，最大 3.5 MB，建議正方形。</p></div>
 <label className="block">名稱<input required maxLength={120} className="block w-full rounded-lg border border-border p-2" value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
 <label className="block">介紹<textarea maxLength={2000} className="block w-full rounded-lg border border-border p-2" value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/></label>
 <label className="block">加購價格（NT$）<input type="number" required min={0} max={1000000} className="block w-full rounded-lg border border-border p-2" value={draft.price_twd} onChange={e=>setDraft({...draft,price_twd:Number(e.target.value)})}/></label>
 <label className="block">增加時間（分鐘）<input type="number" required min={0} max={240} className="block w-full rounded-lg border border-border p-2" value={draft.duration_minutes} onChange={e=>setDraft({...draft,duration_minutes:Number(e.target.value)})}/></label>
 <label className="flex gap-2"><input type="checkbox" checked={draft.is_active} onChange={e=>setDraft({...draft,is_active:e.target.checked,online_enabled:e.target.checked?draft.online_enabled:false})}/>販售中</label>
 <label className="flex gap-2"><input type="checkbox" disabled={!draft.is_active||busy} checked={draft.is_active&&draft.online_enabled===true} onChange={e=>setDraft({...draft,online_enabled:e.target.checked})}/>開放會員線上加購</label>
 {message&&<p role="alert" className="text-sm">{message}</p>}
 <div className="flex flex-wrap gap-3">
 {queue.length>0&&<button type="button" disabled={busy||queueIndex===0} onClick={()=>moveQueue(queueIndex-1)} className="min-h-11 rounded-lg border border-border px-4 py-2 disabled:opacity-50">上一項</button>}
 <button type="submit" disabled={busy} className="min-h-11 rounded-lg bg-primary px-4 py-2 text-white">{queue.length?(queueIndex+1<queue.length?"儲存並下一項":"儲存並完成"):"儲存"}</button>
 {queue.length>0&&<button type="button" disabled={busy} onClick={()=>moveQueue(queueIndex+1)} className="min-h-11 rounded-lg border border-border px-4 py-2">{queueIndex+1<queue.length?"跳過":"跳過並完成"}</button>}
 <button type="button" disabled={busy} onClick={()=>queue.length?endQueue():setDraft(null)} className="min-h-11 px-2">{queue.length?"結束依次編輯":"取消"}</button>
 </div>
 </form>}
 {draft?.id&&<AddonEligibility key={draft.id} id={draft.id}/>}
 </section>
}

type StaffChoice={location_id:string;staff_id:string;name?:string};
type Eligibility={services:{id:string;name:string}[];staff:StaffChoice[];all_services:boolean;serviceIds:string[];assigned:StaffChoice[]};
function AddonEligibility({id}:{id:string}){
 const [data,setData]=useState<Eligibility|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 useEffect(()=>{const c=new AbortController();fetch("/api/staff/booking-addons/eligibility?id="+encodeURIComponent(id),{cache:"no-store",signal:c.signal}).then(async r=>{if(!r.ok)throw Error();setData(await r.json())}).catch(()=>{if(!c.signal.aborted)setMessage("資格資料無法讀取")});return()=>c.abort()},[id]);
 async function save(){if(!data||busy)return;setBusy(true);setMessage("");try{const r=await fetch("/api/staff/booking-addons/eligibility",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id,all_services:data.all_services,serviceIds:data.serviceIds,assigned:data.assigned})});if(!r.ok)throw Error();setMessage("資格已儲存")}catch{setMessage("資格儲存失敗")}finally{setBusy(false)}}
 return <section className="space-y-3 rounded-xl border border-border p-3"><h3 className="font-semibold">加購資格設定</h3>{message&&<p role="status">{message}</p>}{data&&<>
 <label className="flex gap-2"><input type="checkbox" checked={data.all_services} onChange={e=>setData({...data,all_services:e.target.checked})}/>適用全部主要課程</label>
 {!data.all_services&&<div className="space-y-2">{data.services.map(s=><label key={s.id} className="flex gap-2"><input type="checkbox" checked={data.serviceIds.includes(s.id)} onChange={e=>setData({...data,serviceIds:e.target.checked?[...data.serviceIds,s.id]:data.serviceIds.filter(x=>x!==s.id)})}/>{s.name}</label>)}</div>}
 <h4 className="font-medium">可服務美容師</h4>
 {data.staff.map(s=>{const same=(x:StaffChoice)=>x.staff_id===s.staff_id&&x.location_id===s.location_id;return <label key={s.location_id+":"+s.staff_id} className="flex gap-2"><input type="checkbox" checked={data.assigned.some(same)} onChange={e=>setData({...data,assigned:e.target.checked?[...data.assigned,s]:data.assigned.filter(x=>!same(x))})}/>{s.name||s.staff_id}</label>})}
 <button type="button" disabled={busy} onClick={()=>void save()} className="rounded-lg bg-primary px-4 py-2 text-white">儲存資格</button></>}</section>
}

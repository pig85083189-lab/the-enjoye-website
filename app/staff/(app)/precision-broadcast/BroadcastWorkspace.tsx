"use client";
import { useState, useEffect, useRef } from "react";
import { Send, HeartHandshake, CalendarClock, ClipboardList, Bell, Users } from "lucide-react";
const tabs = [{label:"建立群發",icon:Send},{label:"顧客關懷",icon:HeartHandshake},{label:"排程群發",icon:CalendarClock},{label:"發送紀錄",icon:ClipboardList}];
import AudienceFilters, { type AudienceSnapshot } from "./AudienceFilters";
import MemberBroadcastHistory from "./MemberBroadcastHistory";

const field = "w-full rounded-xl border border-[#e8ded8] bg-white px-3 py-3 text-sm text-[#57463b]";
export default function BroadcastWorkspace(){
 const [tab,setTab]=useState(0);
 const [count,setCount]=useState<number|null>(null);

 const [title,setTitle]=useState("");
 const [body,setBody]=useState("");
 const [audience,setAudience]=useState<AudienceSnapshot|null>(null);
 const [date,setDate]=useState("");
 const [time,setTime]=useState("10:00");
 const [sendBusy,setSendBusy]=useState(false);
 const [sendNotice,setSendNotice]=useState("");
 const pendingSend=useRef<{fingerprint:string;id:string}|null>(null);
 const requestBusy=useRef(false);

 async function send(pilot:boolean){
  if(requestBusy.current)return;
  if(pilot){
   if(!window.confirm("向已指定的單一會員測試裝置發送通用通知？"))return;
  }else{
   if(!audience?.audienceDigest||!audience.bulkEnabled||!count||!title.trim()||!body.trim()||
      (scheduled&&(!audience.scheduleEnabled||!date||!time)))return;
   if(!window.confirm(`確認向 ${count} 位會員建立站內通知？其中 ${audience.pushCount} 位目前有訂閱裝置。`))return;
   if(!window.confirm(scheduled?"確定建立此台灣時間排程？":"確定立即提交發送？"))return;
  }
  requestBusy.current=true;
  setSendBusy(true);
  setSendNotice("");
  try{
   if(pilot){
    const response=await fetch("/api/staff/member-broadcast/pilot?id="+crypto.randomUUID(),{method:"POST"});
    const result=await response.json();
    setSendNotice(result.results?.includes("accepted")?"推播服務已接受測試請求，請確認手機通知。":
      result.status==="requires_one_device"?"指定測試會員需要一至兩台已訂閱裝置。":
      result.status==="disabled"?"單一會員測試尚未啟用或設定。":
      "未取得推播服務接受確認，請查看發送紀錄。");
    return;
   }
   if(!audience)return;
   const draft={title,body,mode:scheduled?"scheduled":"immediate",localTime:date+"T"+time,audienceDigest:audience.audienceDigest};
   const fingerprint=JSON.stringify(draft);
   if(pendingSend.current?.fingerprint!==fingerprint)pendingSend.current={fingerprint,id:crypto.randomUUID()};
   const response=await fetch("/api/staff/precision-broadcast/audience-count",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...audience.criteria as object,broadcast:{...draft,id:pendingSend.current.id}}),
   });
   const result=await response.json();
   if(!response.ok){setSendNotice(result.error||"提交失敗");return;}
   setSendNotice(scheduled?"排程已建立。":"已提交，立即處理中。");
   setTab(scheduled?2:3);
  }catch{setSendNotice("操作結果暫時無法確認，請先查看發送紀錄。");}
  finally{requestBusy.current=false;setSendBusy(false);}
 }
 const [scheduled,setScheduled]=useState(false);
 const [preview,setPreview]=useState(false);
 const [filter,setFilter]=useState("全部");
 const [care,setCare]=useState<{id:string;name:string;events:{reason:string;sourceKey:string;date:string}[]}[]|null>(null);
 const [careError,setCareError]=useState(false);
 const [history,setHistory]=useState<{customerId:string;name:string;reason:string;sourceKey:string;completedAt:string;completedBy:string}[]>([]);
 const [savingCare,setSavingCare]=useState<string|null>(null);
 const [careNotice,setCareNotice]=useState("");
 const [careRevision,setCareRevision]=useState(0);
 const [settingsOpen,setSettingsOpen]=useState(false);
 const [settings,setSettings]=useState<Record<string,{days:number;enabled:boolean}>|null>(null);
 const [settingsBusy,setSettingsBusy]=useState(false);
 const [settingsNotice,setSettingsNotice]=useState("");
 async function openSettings(){
 setSettingsOpen(true);setSettings(null);setSettingsBusy(true);setSettingsNotice("");
 try{const r=await fetch("/api/staff/precision-broadcast/care/settings",{cache:"no-store"});if(!r.ok)throw Error();const d=await r.json();setSettings(d.settings)}catch{setSettingsNotice("設定讀取失敗，請關閉後重試。")}finally{setSettingsBusy(false)}
 }
 async function saveSettings(){
 if(!settings||settingsBusy)return;
 setSettingsBusy(true);setSettingsNotice("");
 try{const r=await fetch("/api/staff/precision-broadcast/care/settings",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({settings})});if(!r.ok||(await r.json()).saved!==true)throw Error();setSettingsNotice("設定已儲存");setCount(null);setCareRevision(n=>n+1)}catch{setSettingsNotice("設定儲存失敗，請確認天數後重試。")}finally{setSettingsBusy(false)}
 }
 async function completeCare(id:string){
 if(savingCare)return;
 setSavingCare(id);setCareNotice("");
 try{
 const response=await fetch("/api/staff/precision-broadcast/care",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({customerId:id})});
 if(!response.ok)throw Error("care completion");
 const result=await response.json();
 if(result.completed!==true)throw Error("care completion");
 setCare(old=>old?.filter(m=>m.id!==id)??null);
 setCount(null);
 setCareNotice("關懷已完成");
 setCareRevision(n=>n+1);
 }catch{setCareNotice("儲存失敗，請稍後再試。")}finally{setSavingCare(null)}
 }
 useEffect(()=>{
 if(tab!==1)return;
 const controller=new AbortController();
 setCare(null);setCareError(false);
 fetch("/api/staff/precision-broadcast/care",{cache:"no-store",signal:controller.signal}).then(async r=>{if(!r.ok)throw Error("care");const d=await r.json();if(!Array.isArray(d.members)||!Array.isArray(d.history))throw Error("care");if(!controller.signal.aborted){setCare(d.members);setHistory(d.history)}}).catch(()=>{if(!controller.signal.aborted)setCareError(true)});
 return ()=>controller.abort();
 },[tab,careRevision]);
 const reasonLabels:Record<string,string>={post_treatment:"療程後關懷",inactive:"久未回訪",post_consultation:"諮詢後未預約",recommended_date:"下次保養提醒",package_expiry:"套票即將到期"};
 return <main className="mx-auto max-w-6xl space-y-5 rounded-3xl bg-[#f8f5f2] p-4 text-[#403832] md:p-7">
 <header className="flex items-center justify-between"><div><p className="text-xs tracking-widest text-[#a07872]">THE ENJOYE</p><h1 className="mt-2 text-2xl font-semibold">精準群發</h1><p className="mt-1 text-sm text-[#806b5b]">讓每一份關懷，傳遞給適合的會員。</p></div><Send className="h-10 w-10 rounded-xl bg-[#eee2d8] p-2 text-[#92755e]"/></header>
 <p className="rounded-xl border border-[#e8ded8] bg-white p-3 text-sm">手機群發及自動排程依正式開關啟用。</p>
 <div className="grid grid-cols-3 gap-2">{["可接收推播","今日待關懷","本月已發送"].map(label=><div key={label} className="rounded-2xl bg-white p-3 md:p-5"><p className="text-xs text-[#806b5b]">{label}</p><p className="mt-2 text-2xl text-[#92755e]">—</p></div>)}</div>
 <nav aria-label="精準群發功能" className="grid grid-cols-2 gap-2 sm:grid-cols-4">{tabs.map(({label,icon:Icon},i)=><button type="button" key={label} aria-pressed={tab===i} onClick={()=>{setTab(i);setPreview(false)}} className={"flex items-center justify-center gap-2 rounded-xl p-3 text-sm "+(tab===i?"bg-[#ead9cf] font-semibold":"bg-white")}><Icon className="h-4 w-4"/>{label}</button>)}</nav>
 {tab===0?<div className="grid gap-4 lg:grid-cols-2"><section className="space-y-4 rounded-2xl bg-white p-5"><h2 className="text-lg font-semibold">建立群發通知</h2>
 <AudienceFilters onCount={setCount} onSnapshot={setAudience} />
 <div className="flex items-center justify-between rounded-xl bg-[#f7f1eb] p-3 text-sm"><span className="flex items-center gap-2"><Users className="h-4 w-4"/>符合條件的會員</span><span>{count===null?"尚未查詢":count+" 人 · 已訂閱 "+(audience?.pushCount??0)+" 人"}</span></div>
 <label className="block space-y-2 text-sm">通知標題<input className={field} value={title} maxLength={80} onChange={e=>setTitle(e.target.value)} placeholder="請輸入推播標題"/></label>
 <label className="block space-y-2 text-sm">通知內容<textarea className={field} rows={4} maxLength={500} value={body} onChange={e=>setBody(e.target.value)} placeholder="想對會員說些什麼呢？"/></label>
 <p className="text-sm">點擊手機通知會開啟會員通知中心。</p>
 <fieldset className="space-y-2 text-sm"><legend>發送時間</legend><div className="flex gap-5"><label><input type="radio" name="timing" checked={!scheduled} onChange={()=>setScheduled(false)}/> 立即發送</label><label><input type="radio" name="timing" checked={scheduled} onChange={()=>setScheduled(true)}/> 預約發送</label></div>{scheduled&&<div className="grid gap-2 sm:grid-cols-2"><input aria-label="發送日期" type="date" value={date} onChange={e=>setDate(e.target.value)} className={field}/><input aria-label="發送時間" type="time" value={time} onChange={e=>setTime(e.target.value)} className={field}/></div>}</fieldset>
 <button type="button" onClick={()=>setPreview(true)} className="w-full rounded-xl bg-[#92755e] p-3 font-medium text-white">預覽推播通知</button>
 <div className="flex flex-wrap gap-2">
  <button type="button" disabled={sendBusy} onClick={()=>void send(true)} className="rounded-xl border p-3 text-sm disabled:opacity-50">單一會員測試</button>
  <button type="button" disabled={sendBusy||!preview||!count||!audience?.bulkEnabled||(scheduled&&!audience.scheduleEnabled)||!title.trim()||!body.trim()} onClick={()=>void send(false)} className="rounded-xl bg-[#92755e] p-3 text-sm text-white disabled:opacity-50">{scheduled?"確認排程":"確認發送"}</button>
 </div>{sendNotice&&<p role="status">{sendNotice}</p>}
 </section><section className="rounded-2xl bg-[#eee4da] p-5"><h2 className="text-center text-sm">會員手機通知預覽</h2><p className="my-5 text-center text-4xl font-light">10:30</p>{preview?<div className="space-y-2 rounded-2xl bg-white p-4"><p className="flex items-center gap-2 text-xs text-[#806b5b]"><Bell className="h-4 w-4"/>THE ENJOYE</p><h3 className="font-semibold">您有一則新通知</h3><p className="text-xs">登入通知中心後可閱讀：</p><h4 className="break-words font-semibold">{title||"專屬保養提醒"}</h4><p className="whitespace-pre-wrap break-words text-sm">{body||"為自己安排一段美好的保養時光。"}</p><p className="text-xs text-[#806b5b]">點擊後前往會員通知中心</p></div>:<p className="rounded-xl bg-white/70 p-4 text-center text-sm">填寫內容後即可預覽</p>}<p className="mt-4 text-center text-xs">僅供預覽，不會實際發送</p></section></div>:<section className="space-y-4 rounded-2xl bg-white p-5"><div className="flex items-center justify-between"><h2 className="text-lg font-semibold">{tab===1?"今日顧客關懷":tabs[tab].label}</h2>{tab===2&&<button type="button" className="rounded-xl bg-[#ead9cf] px-4 py-2 text-sm" onClick={()=>{setScheduled(true);setTab(0)}}>＋ 新增</button>}</div>{tab===1&&<><a href="/staff/member-care" className="inline-block rounded-xl bg-[#ead9cf] px-4 py-2 text-sm">自動化會員關懷</a><button type="button" className="rounded-xl bg-[#ead9cf] px-4 py-2 text-sm" disabled={settingsBusy} onClick={()=>settingsOpen?setSettingsOpen(false):void openSettings()}>{settingsOpen?"關閉設定":"自動關懷規則設定"}</button>{settingsOpen&&<section className="space-y-3 rounded-xl border border-[#e8ded8] p-4"><h3 className="font-semibold">自動關懷規則設定</h3>{settings?Object.entries(reasonLabels).map(([key,label])=><div key={key} className="flex flex-wrap items-center gap-3"><span className="flex-1 text-sm">{label}</span><label className="text-sm"><input type="checkbox" disabled={settingsBusy} checked={settings[key].enabled} onChange={e=>setSettings(old=>old?{...old,[key]:{...old[key],enabled:e.target.checked}}:old)}/> 啟用</label><label className="text-sm"><input aria-label={label+"天數"} type="number" min={0} max={365} step={1} disabled={settingsBusy||!settings[key].enabled} value={Number.isFinite(settings[key].days)?settings[key].days:""} onChange={e=>setSettings(old=>old?{...old,[key]:{...old[key],days:e.target.valueAsNumber}}:old)} className="w-20 rounded-lg border p-2"/> 天</label></div>):settingsBusy?<p>讀取設定中…</p>:null}{settingsNotice&&<p role="status">{settingsNotice}</p>}<button type="button" disabled={settingsBusy||!settings||Object.values(settings).some(r=>!Number.isInteger(r.days)||r.days<0||r.days>365)} onClick={()=>void saveSettings()} className="w-full rounded-xl bg-[#92755e] p-3 text-white disabled:opacity-50">儲存設定</button></section>}<div className="flex flex-wrap gap-2">{["全部","待關懷","已完成"].map(f=><button type="button" key={f} aria-pressed={filter===f} onClick={()=>setFilter(f)} className={"rounded-xl px-4 py-2 text-sm "+(filter===f?"bg-[#ead9cf]":"bg-[#f8f5f2]")}>{f}</button>)}</div></>}{tab===1?<div className="space-y-3" aria-live="polite">{careNotice&&<p role="status">{careNotice}</p>}{careError?<p role="alert">關懷名單讀取失敗，請稍後重新進入。</p>:care===null?<p>正在讀取關懷名單…</p>:filter==="已完成"?<div className="space-y-3"><p className="text-sm">最近 100 筆完成紀錄</p>{history.length===0?<p>目前沒有完成紀錄</p>:history.map(item=><article key={item.customerId+":"+item.reason+":"+item.sourceKey} className="rounded-xl border border-[#e8ded8] p-4"><h3 className="font-semibold">{item.name}</h3><p className="text-sm">{reasonLabels[item.reason]??"關懷提醒"}</p><p className="text-xs">完成時間：{new Date(item.completedAt).toLocaleString("zh-TW",{timeZone:"Asia/Taipei"})}</p><p className="break-all text-xs">操作人員編號：{item.completedBy}</p></article>)}</div>:care.length===0?<p>目前沒有待關懷會員</p>:<><p className="text-sm">待關懷 {care.length} 位會員</p>{care.map(member=><article key={member.id} className="rounded-xl border border-[#e8ded8] p-4"><h3 className="font-semibold">{member.name}</h3><ul className="mt-2 space-y-1 text-sm">{member.events.map(event=><li key={event.reason+":"+event.sourceKey}>{reasonLabels[event.reason]??"關懷提醒"} · {event.date.slice(0,10)}</li>)}</ul><button type="button" disabled={savingCare!==null} onClick={()=>{if(window.confirm("確定完成此會員目前所有待關懷事項？"))void completeCare(member.id)}} className="mt-3 w-full rounded-xl bg-[#92755e] p-3 text-sm text-white disabled:opacity-50">{savingCare===member.id?"儲存中…":"標記關懷完成"}</button></article>)}</>}</div>:<MemberBroadcastHistory key={tab} scheduled={tab===2}/>}</section>}
 <footer className="text-center text-xs text-[#806b5b]">THE ENJOYE 專屬推播 · 不使用 LINE 群發</footer></main>;
}

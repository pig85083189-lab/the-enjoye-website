"use client";
import Link from "next/link";
import ServiceHoursSettings from "./ServiceHoursSettings";
import { useCallback,useEffect,useRef,useState } from "react";
import { ImagePlus,MessageCircle,Search,Send,RefreshCw,CheckCircle2 } from "lucide-react";

type Thread={id:string;topic:string;status:string;assignedMembershipId:string|null;displayName:string;avatar:string|null;latestMessage:string;latestAt:string;unreadCount:number};
type Message={id:string;sender_kind:"member"|"staff";kind:string;body:string;imageUrl:string|null;created_at:string;client_message_id:string};
type Pending={conversationId:string;id:string;body:string;file?:File;state:"sending"|"failed"};
type Staff={id:string;display_name:string;role:string};
type Template={id:string;title:string;body:string};
type Card={slug:string;title:string;coverUrl:string|null;priceMinor?:number;durationMinutes?:number};
const fmt=(raw:string)=>new Date(raw).toLocaleString("zh-TW",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"});
const statusText=(status:string)=>status==="pending"?"待回覆":status==="active"?"進行中":"已完成";
export default function StaffConsultationCenter(){
 const [threads,setThreads]=useState<Thread[]>([]),[active,setActive]=useState<string|null>(null),[messages,setMessages]=useState<Message[]>([]);
 const [stats,setStats]=useState({pending:0,active:0,unread:0,completedToday:0}),[filter,setFilter]=useState("all"),[historyMode,setHistoryMode]=useState(false),[search,setSearch]=useState("");
 const [historyPage,setHistoryPage]=useState(0),[historyRows,setHistoryRows]=useState<Thread[]>([]),[historyMore,setHistoryMore]=useState(false),[historyLoading,setHistoryLoading]=useState(false);
 const [draft,setDraft]=useState(""),[error,setError]=useState(""),[pending,setPending]=useState<Pending[]>([]),[staff,setStaff]=useState<Staff[]>([]),[templates,setTemplates]=useState<Template[]>([]);
 const [manager,setManager]=useState(false),[busy,setBusy]=useState(false),[ready,setReady]=useState(false);
 const [courses,setCourses]=useState<Card[]>([]),[articles,setArticles]=useState<Card[]>([]);
 const [profile,setProfile]=useState<null|{profile?:{name:string|null;phone:string|null;lastVisitDate:string|null};appointments?:Array<{starts_at:string;service_name_snapshot:string}>;treatments?:Array<{completed_at:string;service_name:string}>;packages?:Array<{id:string;name:string;total:number;remaining:number|null;status:string;expiresAt:string|null}>;balance?:number|null;notice?:string}>(null);
 const [profileOpen,setProfileOpen]=useState(false);
 const [historyRevision,refreshHistory]=useState(0);
 const profileRequest=useRef(0);
 const bottom=useRef<HTMLDivElement>(null),filePicker=useRef<HTMLInputElement>(null),last=useRef("");
 const historyModeRef=useRef(false);
 const activeRef=useRef<string|null>(null),messageSequence=useRef(0),threadsBusy=useRef(false);
 const messageBusy=useRef<string|null>(null);
 const historyOwner=useRef<string|null>(null),historyBusy=useRef(false);
 const [older,setOlder]=useState<Message[]>([]),[hasOlder,setHasOlder]=useState(false),[loadingOlder,setLoadingOlder]=useState(false);
 const historyCursor=useRef<{id:string;created_at:string}|null>(null);
 const historyStarted=useRef(false);
 const resetHistory=(id:string|null)=>{historyOwner.current=id;historyCursor.current=null;historyStarted.current=false;setOlder([]);setHasOlder(false)};
 const loadOlder=async()=>{
  const id=historyOwner.current,cursor=historyCursor.current;
  if(!id||!cursor||historyBusy.current)return;
  historyBusy.current=true;setLoadingOlder(true);
  try{
   const r=await fetch("/api/staff/live-consultations/"+id+"?"+new URLSearchParams({before:cursor.created_at,beforeId:cursor.id}),{cache:"no-store"});
   if(!r.ok)throw Error("無法載入更早訊息");
   const data=await r.json();if(historyOwner.current!==id)return;
   const rows:Message[]=data.messages||[];
   historyStarted.current=true;
   if(rows.length)historyCursor.current=rows[0];
   setOlder(old=>Array.from(new Map([...rows,...old].map(m=>[m.id,m])).values()));
   setHasOlder(Boolean(data.hasMore));
  }catch{if(historyOwner.current===id)setError("無法載入更早訊息，請重試")}
  finally{historyBusy.current=false;setLoadingOlder(false)}
 };
 const displayedMessages=Array.from(new Map([...older,...messages].map(m=>[m.id,m])).values()).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||a.id.localeCompare(b.id));

 const loadThreads=useCallback(async()=>{
  if(threadsBusy.current)return;
  threadsBusy.current=true;
  try{
   const res=await fetch("/api/staff/live-consultations",{cache:"no-store"});
   if(!res.ok)throw Error("無法讀取諮詢清單");
   const payload=await res.json();
   const rows:Thread[]=payload.consultations||[];
   if(activeRef.current&&!rows.some(t=>t.id===activeRef.current)&&!historyModeRef.current){activeRef.current=null;messageSequence.current++;setActive(null);setMessages([]);resetHistory(null);setProfile(null);setProfileOpen(false);setDraft("");}
   setThreads(rows);setStats(payload.stats);setManager(Boolean(payload.manager));setError("");
  }catch(e){setError(e instanceof Error?e.message:"連線中斷")}
  finally{threadsBusy.current=false;setReady(true)}
 },[]);
 const loadMessages=useCallback(async(id:string)=>{
  if(activeRef.current!==id||messageBusy.current===id)return;
  messageBusy.current=id;
  const sequence=++messageSequence.current;
  try{
  const res=await fetch("/api/staff/live-consultations/"+id,{cache:"no-store"});
  if(activeRef.current!==id||sequence!==messageSequence.current)return;
  if(!res.ok){if(res.status===403||res.status===404){setMessages([]);resetHistory(null);setProfile(null);setProfileOpen(false);setDraft("");activeRef.current=null;setActive(null);messageSequence.current++;}setError("無法讀取對話");return}
  const payload=await res.json();if(activeRef.current!==id||sequence!==messageSequence.current)return;setMessages(old=>{if(!historyStarted.current)return payload.messages||[];return Array.from(new Map([...old,...(payload.messages||[])].map((m:Message)=>[m.id,m])).values()) as Message[]});
  if(!historyStarted.current){historyCursor.current=payload.messages?.[0]||null;setHasOlder(Boolean(payload.hasMore))}
  const arr:Message[]=payload.messages||[];
  const confirmed=new Set(arr.filter(m=>m.sender_kind==="staff").map(m=>m.client_message_id));
  setPending(old=>old.filter(p=>p.conversationId!==id||!confirmed.has(p.id)));
  const current=arr.at(-1)?.id||"";
  if(current!==last.current){last.current=current;setTimeout(()=>bottom.current?.scrollIntoView({behavior:"smooth"}),50)}
  if(document.visibilityState==="visible"&&arr.length&&arr.at(-1)?.sender_kind==="member"){
   await fetch("/api/staff/live-consultations/"+id,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"read"})});
  }
  }catch{if(activeRef.current===id&&sequence===messageSequence.current)setError("連線中斷，將自動重新連線")}
 finally{if(messageBusy.current===id)messageBusy.current=null}
 },[]);
 useEffect(()=>{
  void loadThreads();
  void fetch("/api/staff/live-consultations/templates").then(r=>r.ok?r.json():null).then(r=>{if(r)setTemplates(r.templates||[])}).catch(()=>{});
  void fetch("/api/staff/live-consultations/staff").then(r=>r.ok?r.json():null).then(r=>{if(r)setStaff(r.staff||[])}).catch(()=>{});
  void fetch("/api/staff/live-consultations/catalog").then(r=>r.ok?r.json():null).then(r=>{if(r){setCourses(r.courses||[]);setArticles(r.articles||[])}}).catch(()=>{});
  const t=setInterval(()=>{if(document.visibilityState==="visible")void loadThreads()},6500);
  const visibility=()=>{if(document.visibilityState==="visible")void loadThreads()};
  document.addEventListener("visibilitychange",visibility);
  window.addEventListener("online",visibility);
  return()=>{clearInterval(t);document.removeEventListener("visibilitychange",visibility);window.removeEventListener("online",visibility)};
 },[loadThreads]);
 useEffect(()=>{
  if(!active)return;
  last.current="";void loadMessages(active);
  setProfile(null);setProfileOpen(false);
  const t=setInterval(()=>{if(document.visibilityState==="visible")void loadMessages(active)},2700);
  const recover=()=>{if(document.visibilityState==="visible")void loadMessages(active)};
  window.addEventListener("online",recover);document.addEventListener("visibilitychange",recover);
  return()=>{clearInterval(t);window.removeEventListener("online",recover);document.removeEventListener("visibilitychange",recover)};
 },[active,loadMessages]);
 useEffect(()=>{
  if(!active)return;
  const source=new EventSource("/api/staff/live-consultations/"+encodeURIComponent(active)+"/events");
  const receive=()=>{if(activeRef.current===active&&document.visibilityState==="visible"){void loadMessages(active);void loadThreads()}};
  source.addEventListener("refresh",receive);
  return()=>{source.removeEventListener("refresh",receive);source.close()};
 },[active,loadMessages,loadThreads]);
 const mutate=async(id:string,payload:object)=>{
  setBusy(true);setError("");
  try{
   const res=await fetch("/api/staff/live-consultations/"+id,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   if(!res.ok)throw Error("操作失敗，請稍後再試");
   if("action" in payload && payload.action==="status" && activeRef.current===id){
    const next=(payload as {status?:string}).status;
    setThreads(old=>old.map(t=>t.id===id?{...t,status:next||t.status}:t));
    setHistoryRows(old=>old.filter(t=>t.id!==id));
    activeRef.current=null;messageSequence.current++;setActive(null);setMessages([]);resetHistory(null);setProfile(null);setProfileOpen(false);setDraft("");
    const historical=next==="completed";historyModeRef.current=historical;setHistoryMode(historical);setHistoryPage(0);setFilter("all");
   }
   if ("action" in payload && ["assign", "take", "status"].includes(String(payload.action))) {
    refreshHistory(revision=>revision+1);
   }
   await loadThreads();await loadMessages(id);
  }catch(e){setError(e instanceof Error?e.message:"操作失敗")}
  finally{setBusy(false)}
 };
 const submit=async(id:string,item:Pending)=>{
  setPending(items=>items.map(p=>p.id===item.id?{...p,state:"sending"}:p));
  try{
   let result:Response;
   if(item.file){
    const form=new FormData();form.append("file",item.file);form.append("clientMessageId",item.id);
    result=await fetch("/api/staff/live-consultations/"+id+"/image",{method:"POST",body:form});
   }else{
    result=await fetch("/api/staff/live-consultations/"+id,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"send",text:item.body,clientMessageId:item.id})});
   }
   if(!result.ok)throw Error("傳送失敗");
   setPending(items=>items.filter(p=>p.id!==item.id));await loadMessages(id);await loadThreads();
  }catch{setPending(items=>items.map(p=>p.id===item.id?{...p,state:"failed"}:p))}
 };
 const send=()=>{
  if(!active||!draft.trim()||draft.length>4000)return;
  const p:Pending={conversationId:active,id:crypto.randomUUID(),body:draft.trim(),state:"sending"};
  setPending(list=>[...list,p]);setDraft("");void submit(active,p);
 };
 const pick=(file:File|null)=>{
  if(!active||!file)return;
  if(!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>5242880){setError("圖片格式須為 JPG、PNG、WebP，且小於 5 MB");return}
  const p:Pending={conversationId:active,id:crypto.randomUUID(),body:"圖片",file,state:"sending"};
  setPending(list=>[...list,p]);void submit(active,p);
 };
 const addTemplate=async()=>{
  const title=window.prompt("常用回覆標題");if(!title?.trim())return;
  const body=window.prompt("回覆內容");if(!body?.trim())return;
  const res=await fetch("/api/staff/live-consultations/templates",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title,body})});
  if(!res.ok){setError("儲存範本失敗");return}
  const data=await res.json();setTemplates(old=>[...old,data.template]);
 };
 useEffect(()=>{
  if(!historyMode)return;
  let cancelled=false;
  setHistoryLoading(true);setHistoryRows([]);setHistoryMore(false);
  fetch("/api/staff/live-consultations?history=1&page="+historyPage,{cache:"no-store"}).then(async r=>{if(!r.ok)throw Error("無法載入歷史諮詢");return r.json()}).then(data=>{if(!cancelled){setHistoryRows(data.consultations||[]);setHistoryMore(Boolean(data.hasMore))}}).catch(()=>{if(!cancelled)setError("無法載入歷史諮詢")}).finally(()=>{if(!cancelled)setHistoryLoading(false)});
  return()=>{cancelled=true};
 },[historyMode,historyPage,historyRevision]);
 const selected=(historyMode?historyRows:threads).find(t=>t.id===active)||null;
 const visible=(historyMode?historyRows:threads).filter(t=>(historyMode?t.status==="completed":t.status!=="completed"&&(filter==="all"||t.status===filter))&&(!search.trim()||(t.displayName+t.topic+t.latestMessage).toLowerCase().includes(search.trim().toLowerCase())));
 return <div className="space-y-5">
  <div className="flex flex-wrap justify-between gap-3 items-center"><div><p className="text-xs tracking-widest text-secondary-text">THE ENJOYE · CUSTOMER CARE</p><h1 className="mt-1 text-2xl font-semibold text-text">即時美容諮詢</h1><p className="mt-1 text-sm text-secondary-text">僅顯示目前帳號獲授權的會員對話</p></div>
   {manager&&<Link href="/staff/live-consultations/notifications" className="ml-auto rounded-xl border border-border bg-surface px-3 py-2 text-sm">通知紀錄</Link>}
   <button type="button" onClick={()=>void loadThreads()} className="rounded-xl border border-border bg-surface px-3 py-2 text-sm flex items-center gap-2"><RefreshCw size={15}/>更新</button></div>
  {manager&&<ServiceHoursSettings/>}
  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
   {[["待回覆",stats.pending],["進行中",stats.active],["未讀訊息",stats.unread],["今日已完成",stats.completedToday]].map(([label,value])=><div key={label} className="rounded-2xl border border-border bg-surface px-4 py-4"><p className="text-xs text-secondary-text">{label}</p><p className="mt-2 text-2xl font-semibold text-text">{value}</p></div>)}
  </div>
  <div className="grid min-h-[580px] gap-3 lg:grid-cols-[330px_minmax(0,1fr)]">
   <section className="rounded-2xl border border-border bg-surface min-w-0 overflow-hidden">
    <div className="border-b border-border px-4 py-4"><div className="mb-3 grid grid-cols-2 gap-2" role="group" aria-label="諮詢分類">{[false,true].map(mode=><button key={String(mode)} type="button" aria-pressed={historyMode===mode} onClick={()=>{historyModeRef.current=mode;setHistoryMode(mode);setHistoryPage(0);setFilter("all");activeRef.current=null;messageSequence.current++;setActive(null);setMessages([]);resetHistory(null);setProfile(null);setProfileOpen(false);setDraft("")}} className={"rounded-lg border border-border px-2 py-2 text-xs "+(historyMode===mode?"bg-primary-light text-primary":"bg-background")}>{mode?"歷史諮詢":"即時諮詢"}</button>)}</div><label className="flex items-center gap-2 rounded-xl bg-background border border-border px-3"><Search size={16} className="text-secondary-text"/><input className="h-10 w-full bg-transparent text-sm outline-none" placeholder="搜尋會員或問題" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    {!historyMode&&<select className="mt-3 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" aria-label="諮詢狀態篩選" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">全部狀態</option><option value="pending">待回覆</option><option value="active">進行中</option></select>}</div>
    <div className="max-h-[630px] overflow-y-auto">{(!ready||historyMode&&historyLoading)?<p className="p-5 text-sm text-secondary-text">載入諮詢中…</p>:visible.length===0?<p className="p-5 text-sm text-secondary-text">目前沒有符合條件的諮詢</p>:visible.map(t=><button type="button" key={t.id} onClick={()=>{if(activeRef.current===t.id)return;activeRef.current=t.id;resetHistory(t.id);messageSequence.current++;setMessages([]);setDraft("");setProfile(null);setProfileOpen(false);setActive(t.id)}} className={"w-full border-b border-border px-4 py-4 text-left hover:bg-primary-light/40 "+(active===t.id?"bg-primary-light/60":"")}>
     <div className="flex gap-2 items-center justify-between"><strong className="truncate text-sm text-text">{t.displayName}</strong><small className="text-[10px] text-secondary-text">{fmt(t.latestAt)}</small></div>
     <div className="mt-1 flex items-center gap-2"><span className="text-xs text-secondary-text truncate flex-1">{t.latestMessage||t.topic}</span>{t.unreadCount>0&&<b className="rounded-full bg-primary px-2 py-0.5 text-[10px] text-white">{t.unreadCount}</b>}</div>
     <div className="mt-2 flex justify-between text-[10px] text-secondary-text"><span>{t.topic}</span><span>{statusText(t.status)}</span></div>
    </button>)}</div>
    {historyMode&&<div className="flex items-center justify-between border-t border-border p-3 text-xs"><button type="button" disabled={historyLoading||historyPage===0} onClick={()=>{setHistoryPage(p=>p-1);activeRef.current=null;setActive(null);setMessages([]);resetHistory(null)}}>上一頁</button><span>第 {historyPage+1} 頁</span><button type="button" disabled={historyLoading||!historyMore} onClick={()=>{setHistoryPage(p=>p+1);activeRef.current=null;setActive(null);setMessages([]);resetHistory(null)}}>下一頁</button></div>}
   </section>
   <section className="rounded-2xl border border-border bg-surface min-w-0 flex flex-col overflow-hidden">
    {!selected?<div className="m-auto flex flex-col items-center gap-3 p-10 text-center text-secondary-text"><MessageCircle size={36}/><p className="text-sm">選擇左側的會員諮詢開始回覆</p></div>:<>
     <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4"><div><h2 className="font-semibold text-text">{selected.displayName}</h2><p className="text-xs text-secondary-text mt-1">{selected.topic} · {statusText(selected.status)}</p></div><div className="flex flex-wrap gap-2">
      {manager&&<select aria-label="指定美容師" className="rounded-lg border border-border bg-background px-2 py-2 text-xs" value={selected.assignedMembershipId||""} disabled={busy} onChange={e=>void mutate(selected.id,{action:"assign",membershipId:e.target.value||null})}><option value="">尚未指派</option>{selected.assignedMembershipId&&!staff.some(s=>s.id===selected.assignedMembershipId)&&<option value={selected.assignedMembershipId} disabled>目前指派人員已不在名單</option>}{staff.map(s=><option key={s.id} value={s.id}>{s.display_name||s.role}</option>)}</select>}
      {selected.status!=="completed"&&!selected.assignedMembershipId&&<button type="button" disabled={busy} onClick={()=>void mutate(selected.id,{action:"take"})} className="rounded-lg bg-primary-light px-3 py-2 text-xs text-primary">接手諮詢</button>}
      <button type="button" disabled={busy} onClick={()=>void mutate(selected.id,{action:"status",status:selected.status==="completed"?"active":"completed"})} className="flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-xs"><CheckCircle2 size={14}/>{selected.status==="completed"?"重新開啟":"標記完成"}</button>
      <button type="button" className="rounded-lg border border-border px-3 py-2 text-xs" onClick={async()=>{
        const requestId=++profileRequest.current;
        if(profileOpen){setProfileOpen(false);return}
        setProfile(null);setProfileOpen(true);setError("");
        try{const r=await fetch("/api/staff/live-consultations/"+selected.id+"/profile",{cache:"no-store"});
        if(!r.ok)throw Error("無法讀取會員資料");
        const data=await r.json();if(activeRef.current!==selected.id||profileRequest.current!==requestId)return;setProfile(data);
        }catch{if(activeRef.current===selected.id&&profileRequest.current===requestId)setProfile({notice:"無法讀取會員資料，請關閉後重試"});}
      }}>會員資料</button>
     </div></header>
     {profileOpen&&<aside className="max-h-[65vh] overflow-y-auto border-b border-border bg-[#faf7f3] p-4 text-sm text-[#57463c]">
       <div className="mb-3 flex items-center justify-between"><strong className="text-base">會員資料</strong><button type="button" aria-label="關閉會員資料" className="rounded-lg px-3 py-1 text-lg text-[#806a57]" onClick={()=>{profileRequest.current++;setProfileOpen(false)}}>×</button></div>
       {profile?.profile?<div className="space-y-3">
        <div className="flex items-center gap-3"><div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#e9dbce] text-xl font-medium">{profile.profile.name?.slice(0,1)||"員"}</div><div className="min-w-0"><p className="break-words text-lg font-semibold">{profile.profile.name||"未提供"}</p><p className="text-xs text-[#806a57]">LINE 已綁定會員</p><p className="mt-1 text-sm">{profile.profile.phone||"電話未提供"}</p></div></div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><div className="rounded-xl bg-[#ede2d5] p-3"><p className="text-xs text-[#806a57]">儲值金餘額</p><p className="mt-1 font-semibold">{typeof profile.balance==="number"?<span className="text-xl tabular-nums">NT$ {profile.balance.toLocaleString("zh-TW")}</span>:"未取得授權或無可驗證餘額"}</p></div><div className="rounded-xl bg-[#f0e9e1] p-3"><p className="text-xs text-[#806a57]">上次保養</p><p className="mt-1 font-semibold">{profile.profile.lastVisitDate||"無紀錄"}</p></div></div>
        <section className="space-y-3 rounded-xl border border-[#eee5dc] bg-white p-3"><h3 className="font-semibold">套票紀錄</h3>{profile.packages?.length?profile.packages.map(p=><div key={p.id} className="space-y-1.5 border-b border-[#f1eae3] pb-3 last:border-0 last:pb-0"><div className="flex flex-wrap items-center justify-between gap-1"><span className="font-medium">{p.name}</span><span className="rounded-full bg-[#f5efe8] px-2 py-0.5 text-xs">{p.status==="ACTIVE"?"有效":p.status}</span></div><p className="text-xs text-[#806a57]">購買 {p.total} 堂 · {p.remaining===null?"剩餘堂數無法驗證":`剩餘 ${p.remaining} 堂`}</p>{p.remaining!==null&&p.total>0&&<div role="progressbar" aria-label="套票剩餘比例" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(100,Math.max(0,p.remaining/p.total*100)))} className="h-1.5 overflow-hidden rounded-full bg-[#f1eae3]"><div className="h-full rounded-full bg-[#b69b82]" style={{width:`${Math.min(100,Math.max(0,p.remaining/p.total*100))}%`}}/></div>}</div>):<p className="text-xs text-[#806a57]">無可顯示紀錄</p>}</section>
        <section className="space-y-2 rounded-xl border border-[#eee5dc] bg-white p-3"><h3 className="font-semibold">近期保養紀錄</h3>{profile.treatments?.length?profile.treatments.map((t,i)=><div key={i} className="flex items-start gap-3 border-b border-[#f1eae3] py-2 last:border-0"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#b69b82]"/><div className="min-w-0"><p className="break-words font-medium">{t.service_name}</p><p className="text-xs text-[#806a57]">{t.completed_at?fmt(t.completed_at):""}</p></div></div>):<p className="text-xs text-[#806a57]">無紀錄</p>}</section>
        <section className="space-y-2 rounded-xl border border-[#eee5dc] bg-white p-3"><h3 className="font-semibold">近期預約紀錄</h3>{profile.appointments?.length?profile.appointments.map((p,i)=><div key={i} className="flex items-center gap-3 border-b border-[#f1eae3] py-2 last:border-0"><span className="shrink-0 rounded-lg bg-[#f5efe8] px-2 py-2 text-xs text-[#806a57]">{fmt(p.starts_at)}</span><p className="min-w-0 break-words font-medium">{p.service_name_snapshot}</p></div>):<p className="text-xs text-[#806a57]">無紀錄</p>}</section>
       </div>:null}<p className="mt-3 text-center text-xs text-[#806a57]">{profile?.notice||"讀取中…"}</p>
     </aside>}
     <div className="flex-1 min-h-[350px] max-h-[550px] overflow-y-auto p-4 space-y-4 bg-background/40">
      {hasOlder&&<button type="button" disabled={loadingOlder} onClick={()=>void loadOlder()} className="text-xs underline">{loadingOlder?"載入中…":"載入更早訊息"}</button>}
     {displayedMessages.map(m=><div key={m.id} className={"flex flex-col "+(m.sender_kind==="staff"?"items-end":"items-start")}>
       <div className={"max-w-[84%] rounded-2xl px-4 py-2 text-sm leading-7 whitespace-pre-wrap break-words "+(m.sender_kind==="staff"?"bg-primary-light text-text":"bg-white border border-border text-text")}>
        {m.kind==="image"?(m.imageUrl?<a href={m.imageUrl} rel="noreferrer" target="_blank"><img src={m.imageUrl} alt="諮詢圖片" className="max-w-full max-h-64 rounded-xl"/></a>:"圖片連結更新中")
         :(m.kind==="course"||m.kind==="article")?<RecommendationCard data={m.body} kind={m.kind}/>:m.body}
       </div><small className="mt-1 text-[10px] text-secondary-text">{fmt(m.created_at)} · {m.sender_kind==="staff"?"已送達":"會員"}</small>
      </div>)}
      {pending.filter(p=>p.conversationId===active).map(p=><div key={p.id} className="flex flex-col items-end"><div className="max-w-[80%] rounded-2xl bg-primary-light px-4 py-2 text-sm">{p.body}</div><small className="mt-1 text-[10px] text-secondary-text">{p.state==="sending"?"傳送中…":<button type="button" className="text-red-600 underline" onClick={()=>active===p.conversationId&&void submit(p.conversationId,p)}>傳送失敗 · 重試</button>}</small></div>)}
      <div ref={bottom}/>
     </div>
     <div className="border-t border-border p-3">
      <div className="flex flex-wrap gap-2 pb-3">
       <select className="min-w-0 max-w-[270px] rounded-xl border border-border bg-background p-2 text-xs" defaultValue=""
        aria-label="分享課程推薦" onChange={e=>{if(active&&e.target.value){void mutate(active,{action:"recommend",kind:"course",slug:e.target.value,clientMessageId:crypto.randomUUID()});e.currentTarget.value=""}}}>
        <option value="">＋ 傳送正式課程卡片</option>{courses.map(c=><option key={c.slug} value={c.slug}>{c.title} · NT$ {c.priceMinor?.toLocaleString("zh-TW")}</option>)}
       </select>
       <select className="min-w-0 max-w-[270px] rounded-xl border border-border bg-background p-2 text-xs" defaultValue=""
        aria-label="分享保養文章" onChange={e=>{if(active&&e.target.value){void mutate(active,{action:"recommend",kind:"article",slug:e.target.value,clientMessageId:crypto.randomUUID()});e.currentTarget.value=""}}}>
        <option value="">＋ 傳送保養建議文章</option>{articles.map(c=><option key={c.slug} value={c.slug}>{c.title}</option>)}
       </select>
      </div>
      <div className="flex items-center gap-2 overflow-x-auto pb-3">{templates.map(t=><button type="button" key={t.id} title={t.body} onClick={()=>setDraft(t.body)} className="shrink-0 rounded-full border border-border px-3 py-1.5 text-xs">{t.title}</button>)}{manager&&<button type="button" onClick={()=>void addTemplate()} className="shrink-0 text-xs text-primary underline">＋常用回覆</button>}</div>
      <input ref={filePicker} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{pick(e.target.files?.[0]||null);e.target.value=""}}/>
      <div className="flex items-end gap-2"><button type="button" aria-label="上傳諮詢圖片" onClick={()=>filePicker.current?.click()} className="rounded-xl border border-border p-3"><ImagePlus size={18}/></button>
       <textarea rows={2} value={draft} maxLength={4000} onChange={e=>setDraft(e.target.value)} placeholder="輸入美容諮詢回覆…" className="min-w-0 flex-1 resize-none rounded-xl border border-border bg-background p-3 text-sm outline-primary"/>
       <button type="button" disabled={!draft.trim()} onClick={send} className="flex items-center gap-1 rounded-xl bg-primary px-3 py-3 text-sm text-white disabled:opacity-40"><Send size={16}/>傳送</button>
      </div>
     </div>
    </>}
   </section>
  </div>
  {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
 </div>;
}

function RecommendationCard({data,kind}:{data:string;kind:string}){
 let c:Card;try{c=JSON.parse(data)}catch{return <span>推薦內容暫時無法顯示</span>}
 if(!c||typeof c.slug!=="string"||typeof c.title!=="string")return <span>推薦內容暫時無法顯示</span>;
 const base="https://the-enjoye-member.vercel.app";
 const href=kind==="course"?base+"/courses/"+encodeURIComponent(c.slug):base+"/care/"+encodeURIComponent(c.slug);
 return <div className="min-w-0 max-w-xs">
  {c.coverUrl&&<img alt="" src={c.coverUrl} className="max-h-36 w-full rounded-xl object-cover"/>}
  <strong className="block mt-2">{c.title}</strong>
  {kind==="course"&&<p className="text-xs">NT$ {Number(c.priceMinor||0).toLocaleString("zh-TW")} · {c.durationMinutes} 分鐘</p>}
  <a className="mt-2 inline-block text-xs underline" href={href} target="_blank" rel="noreferrer">查看{kind==="course"?"課程":"文章"}</a>
 </div>
}

"use client";
import ActivityCoverCarousel from "./ActivityCoverCarousel";
import OverviewCarouselSettings from "./OverviewCarouselSettings";
import CoverSlidesEditor from "./CoverSlidesEditor";
import CourseBagAwardDraft from "./CourseBagAwardDraft";
import PrizePresentationEditor from "./PrizePresentationEditor";
import { courseWalletActivity } from "@/lib/special-activities/prize-presentation";
import ActivityIntroductionEditor from "@/features/course-cms/ActivityIntroductionEditor";
import CourseBagSaleControl from "./CourseBagSaleControl";
import TopUpReleaseReview from "./TopUpReleaseReview";
import TopUpSaleControl from "./TopUpSaleControl";
import ActivityOperations from "./ActivityOperations";
import { OilReleaseControl } from "./OilReleaseControl";
import { OilRefundReview } from "./OilRefundReview";
import AwardPoolEditor from "./AwardPoolEditor";
import { awardTypes, type PrizeDraft } from "@/lib/special-activities/award-policy";
import { useState, useEffect, useRef } from "react";
import { ruleKinds, type Rule } from "@/lib/special-activities/qualification";
import { Gift, Sparkles, Upload } from "lucide-react";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
const initial={eligibility:"manual",maxEntries:1,prizePool:[] as PrizeDraft[],startsAt:"",endsAt:"",sortOrder:0,title:"課程自由福袋",subtitle:"袋袋有獎・單堂最低 $1,140",button:"立即開啟我的福袋",color:"#8D1927",count:9,columns:3,cover:"",coverSlides:[] as string[],coverSeconds:5,background:"",bag:"",character:"",animation:"",audio:"",rules:"每袋售價 NT$500，課程費用另計",prizes:"$1,440\n$1,340\n$1,240\n$1,140"};
type Draft=typeof initial;
type Activity = { id: string; title: string; draft: Partial<Draft>; updated_at: string; status: string;
 qualification_activated_at?: string | null;
 topUp?: {version:number;displayVersion:number|null;approved:boolean;salesEnabled:boolean;
  tiers:{id:string;name:string;minimum:string;maximum:string|null;price:number;
  prizes:{name:string;rate:number;stock:number;remaining:number}[]|null}[]};
 publishedBasic?: { title: string; subtitle: string } | null };
type Activation = { activity: string; title: string; updated_at: string; rules: string; pool: PrizeDraft[]; rule: {version: number; configuration: Rule} };
const modeNames = {manual:"員工手動發放",all_members:"所有有效 LINE 會員",automatic:"符合指定條件自動發放",mixed:"混合發放"};
const courseBagId = "1f394965-143c-4c0d-a24c-74ba09ecd90b";

function SettingsSection({ title, children, id }: { title: string; children: React.ReactNode; id?: string }) {
 return (
  <details id={id} className="group min-w-0 rounded-2xl border border-[#ebdbb8] bg-[#fffaf6]">
   <summary className="cursor-pointer rounded-2xl px-4 py-3 font-semibold text-[#81152f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#81152f]">{title}</summary>
   <div className="min-w-0 space-y-3 border-t border-[#ebdbb8] p-4">{children}</div>
  </details>
 );
}
export default function SpecialActivitiesPage(){
 const {membership,organization}=useOrganization();
 const [d,setD]=useState<Draft>(initial);
 const [notice,setNotice]=useState("");
 const [opened,setOpened]=useState(-1);
 const audioRef=useRef<HTMLAudioElement>(null);
 const openPreview=(i:number)=>{setOpened(i);if(audioRef.current){audioRef.current.currentTime=0;void audioRef.current.play().catch(()=>{});}};
 const [preview,setPreview]=useState(false);
 const [activities,setActivities]=useState<Activity[]>([]);
 const [selected,setSelected]=useState("");
 const [overview,setOverview]=useState(true);
 const [managementTab,setManagementTab]=useState("活動總覽");
 const [memberQuery,setMemberQuery]=useState("");
 const [memberResults,setMemberResults]=useState<{id:string;name:string;phoneHint:string}[]>([]);
 const [memberCheck,setMemberCheck]=useState("");
 const [memberBusy,setMemberBusy]=useState(false);
 const [verifiedMember,setVerifiedMember]=useState<{id:string;name:string}|null>(null);
 const [grantActivity,setGrantActivity]=useState("");
 const [grantCount,setGrantCount]=useState(1);
 const [grantReason,setGrantReason]=useState("");
 const [manualActivities,setManualActivities]=useState<{id:string;title:string;activityCap:number;perGrant:number}[]>([]);
 const [manualLoaded,setManualLoaded]=useState(false);
 const [grantMessage,setGrantMessage]=useState("");
 const grantLock=useRef(false);
 const manualChoice=manualActivities.find(item=>item.id===grantActivity);
 const canManage=["OWNER","MANAGER"].includes(membership?.role??"");
 const loadManualActivities=async()=>{
   try {
     const response=await fetch("/api/staff/special-activities/eligibility?manualActivities=1",{cache:"no-store"});
     if(!response.ok)throw Error();
     const result=await response.json();
     setManualActivities(result.activities);setManualLoaded(true);
   } catch {setGrantMessage("無法讀取可手動贈送的免費活動。");}
 };
 const grantMember=async()=>{
   const reason=grantReason.trim();
   if(grantLock.current||!verifiedMember||!manualChoice||!Number.isInteger(grantCount)||grantCount<1||grantCount>manualChoice.perGrant||!reason)return;
   if(!window.confirm(manualChoice.title+"\n會員 "+verifiedMember.name+"\n贈送 "+grantCount+" 次\n原因 "+reason))return;
   grantLock.current=true;setMemberBusy(true);setGrantMessage("");
   try{
     const storageKey="special-activity-grant:"+grantActivity+":"+verifiedMember.id+":"+grantCount+":"+encodeURIComponent(reason);
     let grantKey=sessionStorage.getItem(storageKey);
     if(!grantKey){grantKey=crypto.randomUUID();sessionStorage.setItem(storageKey,grantKey);}
     const r=await fetch("/api/staff/special-activities/eligibility",{method:"POST",headers:{"Content-Type":"application/json"},
       body:JSON.stringify({activityId:grantActivity,customerId:verifiedMember.id,count:grantCount,grantKey,reason})});
     const j=await r.json();
     if(!r.ok)throw Error(j.error||"核發失敗");
     sessionStorage.removeItem(storageKey);setGrantMessage("核發成功，共 "+j.granted+" 次，已使用 "+j.used+" 次。");setGrantReason("");setVerifiedMember(null);
   }catch(e){setGrantMessage(e instanceof Error?e.message:"核發失敗，請重試");}finally{grantLock.current=false;setMemberBusy(false);}
 };

 const searchMembers=async()=>{setVerifiedMember(null);setMemberBusy(true);setMemberCheck("");setMemberResults([]);try{const r=await fetch("/api/staff/special-activities/customers?q="+encodeURIComponent(memberQuery),{cache:"no-store"});const j=await r.json();if(!r.ok)throw Error(j.error);setMemberResults(j.customers);if(!j.customers.length)setMemberCheck("查無符合顧客");}catch(e){setMemberCheck(e instanceof Error?e.message:"搜尋失敗");}finally{setMemberBusy(false);}};
 const checkMember=async(id:string,name:string)=>{setVerifiedMember(null);setMemberBusy(true);setMemberCheck("");try{const r=await fetch("/api/staff/special-activities/eligibility?customerId="+encodeURIComponent(id),{cache:"no-store"});const j=await r.json();if(!r.ok)throw Error(j.error||"驗證失敗");if(j.eligible)setVerifiedMember({id,name});setMemberCheck(name+(j.eligible?"：LINE 身分初步驗證通過":"：身分未通過驗證"));}catch(e){setMemberCheck(e instanceof Error?e.message:"驗證失敗");}finally{setMemberBusy(false);}};
 const [busy,setBusy]=useState(false);
 const activationLock=useRef(false);
 const [activation,setActivation]=useState<Activation|null>(null);
 const [approved,setApproved]=useState(false);
 const activatePool=async(a:{id:string;title:string;updated_at:string})=>{
 if(activationLock.current)return;
 activationLock.current=true;setBusy(true);setApproved(false);
 try{
 const r=await fetch("/api/staff/special-activities/enable?activity="+encodeURIComponent(a.id),{cache:"no-store"});
 const data=await r.json();
 if(!r.ok)throw Error(data.error||"無法載入活動摘要");
 if(data.rule?.configuration?.runtimeVersion!==2)throw Error("請先儲存資格發放設定。");
 setActivation({...data,activity:a.id});
 }catch(e){setNotice(e instanceof Error?e.message:"無法載入活動摘要");}finally{activationLock.current=false;setBusy(false);}
 };
 const confirmActivation=async()=>{
 if(!activation||!approved||activationLock.current)return;
 activationLock.current=true;setBusy(true);
 try{
 const r=await fetch("/api/staff/special-activities/enable",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:activation.activity,updated_at:activation.updated_at,ruleVersion:activation.rule.version})});
 const j=await r.json();if(!r.ok)throw Error(j.error||"啟用失敗");
 setActivation(null);setNotice("獎池已初始化，共 "+j.initialized+" 個獎項");await loadActivities();
 }catch(e){setNotice(e instanceof Error?e.message:"啟用失敗");}finally{activationLock.current=false;setBusy(false);}
 };

 const [uploading,setUploading]=useState(false);
 const mediaUrl=(v:string)=>v.startsWith("62bd49b6-")?"/api/staff/special-activities/media?path="+encodeURIComponent(v):v;
 const loadActivities=async()=>{try{const r=await fetch("/api/staff/special-activities",{cache:"no-store"});const j=await r.json();if(!r.ok)throw Error(j.error);setActivities(j.activities);}catch{setNotice("雲端活動讀取失敗");}};
 useEffect(()=>{void loadActivities();},[]);
 const saveCloud=async()=>{setBusy(true);try{const current=activities.find(a=>a.id===selected);const r=await fetch("/api/staff/special-activities",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:current?.id,updated_at:current?.updated_at,draft:{title:d.title,subtitle:d.subtitle,button:d.button,rules:d.rules,prizes:d.prizes,color:d.color,count:d.count,columns:d.columns,cover:d.cover,coverSlides:d.coverSlides,coverSeconds:d.coverSeconds,background:d.background,bag:d.bag,character:d.character,animation:d.animation,audio:d.audio,startsAt:d.startsAt,endsAt:d.endsAt,sortOrder:d.sortOrder,eligibility:d.eligibility,maxEntries:d.maxEntries,prizePool:d.prizePool}})});const j=await r.json();if(!r.ok)throw Error(j.error);setSelected(j.activity.id);setActivities(old=>[{...j.activity,topUp:old.find(a=>a.id===j.activity.id)?.topUp},...old.filter(a=>a.id!==j.activity.id)]);setNotice("活動草稿及素材參照已儲存雲端");return j.activity;}catch(e){setNotice(e instanceof Error?e.message:"雲端儲存失敗");return null;}finally{setBusy(false);}};

 useEffect(()=>{try{const raw=localStorage.getItem("enjoye-special-activity-local-draft-v1");if(raw)setD({...initial,...JSON.parse(raw)});}catch{}},[]);
 const setStatus=async(status:"published"|"paused"|"archived")=>{if(status==="published"&&!window.confirm("儲存並發布目前的活動展示設定？"))return;const current=status==="published"?await saveCloud():activities.find(a=>a.id===selected);if(!current)return;if(status==="archived"&&!window.confirm("確定封存此活動？"))return;setBusy(true);try{const r=await fetch("/api/staff/special-activities",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:current.id,updated_at:current.updated_at,status})});const j=await r.json();if(!r.ok)throw Error(j.error);setActivities(old=>old.map(a=>a.id===j.activity.id?{...j.activity,topUp:a.topUp}:a));await loadActivities();if(status==="archived")setSelected("");setNotice(status==="published"?"活動展示版本已發布":status==="paused"?"活動已暫停":"活動已封存");}catch(e){setNotice(e instanceof Error?e.message:"狀態更新失敗");}finally{setBusy(false);}};
 const currentActivity = activities.find(activity => activity.id === selected);
 const topUp = currentActivity?.topUp;
 const topUpPublished = Boolean(topUp && topUp.displayVersion === topUp.version && currentActivity?.status === "published");
 const remaining = topUp?.tiers.reduce((total, tier) => total + (tier.prizes ?? []).reduce((sum, prize) => sum + prize.remaining, 0), 0);

 function openSettings(id = "activity-qualification") {
   setManagementTab("活動設定");
   requestAnimationFrame(() => {
     const target = document.getElementById(id);
     if (target instanceof HTMLDetailsElement) target.open = true;
     target?.scrollIntoView({ block: "start" });
   });
 }

 function resolveSale(blocker: string) {
   if (blocker === "display") return document.getElementById("activity-publish")?.focus();
   if (blocker === "approval") {
     const review = document.getElementById("top-up-release-review");
     if (review instanceof HTMLDetailsElement) {
       review.open = true;
       review.scrollIntoView({ block: "start" });
       return;
     }
   }
   openSettings(blocker === "period" ? "activity-period" : "activity-qualification");
 }

 const previewBasic = currentActivity?.publishedBasic ?? { title: d.title, subtitle: d.subtitle };
 const coverSlides = Array.isArray(d.coverSlides) ? d.coverSlides : [];
 const previewCovers = (coverSlides.length ? coverSlides : d.cover ? [d.cover] : []).map(mediaUrl);
 const previewSeconds = Number.isInteger(d.coverSeconds) && d.coverSeconds >= 1 && d.coverSeconds <= 60 ? d.coverSeconds : 5;
 const change=<K extends keyof Draft,>(key:K,value:Draft[K])=>setD(old=>({...old,[key]:value}));
 const field=(label:string,key:"title"|"subtitle"|"button"|"rules"|"prizes")=><label className="block space-y-1"><span>{label}</span><textarea rows={key==="rules"||key==="prizes"?4:1} className="w-full rounded-lg border border-[#dfd1c5] bg-white p-2" value={d[key]} onChange={e=>change(key,e.target.value)}/></label>;
 const media=(label:string,key:"cover"|"background"|"bag"|"character"|"animation"|"audio",accept="image/*")=><div className="space-y-2"><p>{label}</p>{d[key]&&accept==="image/*"&&<img src={mediaUrl(d[key])} alt={label} className="h-24 w-full rounded-lg object-contain"/>}<label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#dfd1c5] p-2"><Upload size={16}/>上傳素材<input type="file" accept={accept} className="sr-only" disabled={uploading||busy} onChange={async e=>{const f=e.target.files?.[0];if(!f)return;if(f.size>3*1024*1024){setNotice("素材限 3 MB");return;}setUploading(true);try{const form=new FormData();form.append("file",f);const r=await fetch("/api/staff/special-activities/media",{method:"POST",body:form});const j=await r.json();if(!r.ok)throw Error(j.error);change(key,j.path);setNotice("素材已上傳，請儲存雲端草稿");}catch(err){setNotice(err instanceof Error?err.message:"上傳失敗");}finally{setUploading(false);}}}/></label>{d[key]&&<button onClick={()=>change(key,"")} className="text-xs underline">移除素材</button>}</div>;
 if(!membership || !["OWNER","MANAGER"].includes(membership.role))return <p>您沒有此頁面的存取權限。</p>;
 const panel="rounded-2xl border border-[#e7dcd2] bg-[#fffaf6] p-4 space-y-4";
 const activationSummary=activation && <section className="space-y-3 rounded-2xl border border-[#c9aa70] bg-[#faf5ed] p-4" aria-label="正式啟用摘要">
  <h2 className="font-semibold text-[#81152f]">{activation.title} · 正式啟用摘要</h2>
  <p>{modeNames[activation.rule.configuration.mode]} · 資格版本 {activation.rule.version}</p>
  <p>每次 {activation.rule.configuration.perGrant} 次 · 活動期間每人 {activation.rule.configuration.activityCap} 次</p>
  <p>{activation.rule.configuration.logic==="AND"?"符合全部條件":"符合任一條件"}：{activation.rule.configuration.conditions.map(condition=>ruleKinds[condition.kind]).join("、")}</p>
  <p className="whitespace-pre-wrap break-words">{activation.rules}</p>
  <ul className="grid gap-2 sm:grid-cols-2">{activation.pool.map((prize,index)=><li className="rounded-lg border border-[#ebdbb8] p-3" key={index}>
   <strong>{prize.name}</strong><p>庫存 {prize.stock} · 權重 {prize.weight}</p>
   {prize.policy && <><p>{awardTypes[prize.policy.type]} · 使用 {prize.policy.uses} 次</p><p>{prize.policy.items.map(item=>item.name).join("、")}</p><p className="whitespace-pre-wrap break-words">{prize.policy.notes}</p></>}
  </li>)}</ul>
  <label className="flex items-center gap-2"><input type="checkbox" checked={approved} onChange={e=>setApproved(e.target.checked)}/>我已確認資格規則與獎池內容</label>
  <button type="button" className="rounded-lg bg-[#81152f] px-3 py-2 text-white disabled:opacity-50" disabled={!approved||busy||!activation.pool.length} onClick={()=>void confirmActivation()}>確認初始化並正式啟用</button>
  <button type="button" className="ml-2 rounded-lg border px-3 py-2" disabled={busy} onClick={()=>setActivation(null)}>返回</button>
 </section>;

 if(overview)return <section className="mx-auto max-w-6xl space-y-5 text-[#654537]"><header className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-semibold">特殊活動管理</h1><p className="text-sm text-[#937e70]">輕鬆建立與管理會員專屬活動</p></div><button className="rounded-xl bg-[#886652] px-4 py-3 text-white" onClick={()=>{setSelected("");setD({...initial});setManagementTab("活動設定");setOverview(false);}}>＋ 新增活動</button></header>{activationSummary}<OverviewCarouselSettings activities={activities}/><div className="grid grid-cols-3 gap-2 sm:gap-4">{[["活動總數",activities.filter(a=>a.status!=="archived").length],["展示已發布",activities.filter(a=>a.status==="published").length],["草稿",activities.filter(a=>a.status==="draft").length]].map(([label,n])=><div key={label} className="min-w-0 rounded-xl border border-[#e7dcd2] bg-white p-3 sm:p-4"><p className="text-xs sm:text-sm">{label}</p><p className="mt-1 text-2xl font-semibold">{n}</p></div>)}</div>{notice&&<p role="status">{notice}</p>}<h2 className="font-semibold">我的活動</h2>{activities.length===0&&<p className={panel}>尚無雲端活動，請建立新活動。</p>}<div className="grid gap-4 md:grid-cols-2">{activities.map(a=><article key={a.id} className="min-w-0 space-y-4 rounded-2xl border border-[#e7dcd2] bg-white p-4"><div className="flex items-start gap-3"><div className="flex h-20 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[#f1e3d5]">{a.draft.cover?<img src={mediaUrl(a.draft.cover)} alt="" className="h-full w-full object-cover"/>:<Gift size={30}/>}</div><div className="min-w-0 flex-1"><h3 className="break-words text-lg font-semibold">{a.title}</h3><p className="mt-1 text-sm text-[#937e70]">{a.draft.subtitle}</p>{a.topUp&&<p className="mt-2 text-sm">第 {a.topUp.version} 版 · {a.topUp.approved?"已核准":"待核准"} · {a.topUp.salesEnabled?"販售中":"販售關閉"}</p>}<span className="mt-2 inline-block rounded-full bg-[#f1e8df] px-2 py-1 text-xs">{({draft:"草稿",published:"展示已發布",paused:"已暫停",archived:"已封存"} as Record<string,string>)[a.status]}</span></div></div><button disabled={a.status==="archived"} onClick={()=>{setSelected(a.id);setD({...initial,...a.draft});setOpened(-1);setManagementTab("活動總覽");setOverview(false);}} className="w-full rounded-xl bg-[#886652] px-3 py-3 text-white disabled:opacity-40">管理活動</button><details className="text-sm"><summary className="cursor-pointer text-[#937e70]">更多操作</summary><div className="mt-2 flex flex-wrap gap-2">{a.status==="published"&&a.id!==courseBagId&&!a.topUp&&!a.qualification_activated_at&&<button disabled={busy} className="rounded-lg border px-3 py-2 disabled:opacity-40" onClick={()=>void activatePool(a)}>初始化獎池及正式啟用</button>}<button onClick={()=>{setSelected("");setD({...initial,...a.draft});setOpened(-1);setManagementTab("活動設定");setOverview(false);}} className="rounded-lg border px-3 py-2">複製活動</button></div></details></article>)}</div>{canManage && <details className={panel} onToggle={event=>{if(event.currentTarget.open&&!manualLoaded)void loadManualActivities();}}>
  <summary className="cursor-pointer font-semibold">進階活動管理</summary>
  <div className="mt-4 grid min-w-0 gap-3 lg:grid-cols-2">
    <section className={panel}><h3 className="font-semibold text-[#81152f]">會員抽獎資格查詢</h3>
    <div className="flex flex-wrap gap-2"><input aria-label="搜尋顧客姓名或電話" className="min-w-0 flex-1 rounded-lg border p-2" placeholder="姓名或電話" value={memberQuery} disabled={memberBusy} onChange={e=>{setMemberQuery(e.target.value);setVerifiedMember(null);setMemberResults([]);setMemberCheck("");}}/><button disabled={memberBusy||memberQuery.trim().length<2} className="rounded-lg border px-3 py-2" onClick={()=>void searchMembers()}>搜尋</button></div>{memberResults.map(m=><div key={m.id} className="flex items-center justify-between gap-2 border-b py-2"><span>{m.name} {m.phoneHint?"（末四碼 "+m.phoneHint+"）":""}</span><button disabled={memberBusy} className="rounded-lg border p-2" onClick={()=>void checkMember(m.id,m.name)}>驗證資格</button></div>)}<p role="status">{memberBusy?"查詢中…":memberCheck}</p>
    </section>
    <section className={panel}><h3 className="font-semibold text-[#81152f]">手動贈送抽獎資格</h3>
      <p>{verifiedMember ? "LINE 身分已驗證 · "+verifiedMember.name : "請先在查詢卡片選擇並驗證會員。"}</p>
      <label className="block">免費活動<select className="block w-full rounded-lg border p-2" value={grantActivity} disabled={memberBusy} onChange={e=>setGrantActivity(e.target.value)}>
        <option value="">{manualLoaded&&!manualActivities.length?"目前無可手動贈送的免費活動":"請選擇活動"}</option>
        {manualActivities.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      {manualChoice && <p className="text-sm">每人上限 {manualChoice.activityCap} 次 · 每次最多 {manualChoice.perGrant} 次</p>}
      <label className="block">核發次數<input type="number" min={1} max={manualChoice?.perGrant??100} step={1} className="block w-full rounded-lg border p-2" value={grantCount} disabled={memberBusy} onChange={e=>setGrantCount(Number(e.target.value))}/></label>
      <label className="block">核發原因<textarea className="block w-full rounded-lg border p-2" maxLength={500} value={grantReason} disabled={memberBusy} onChange={e=>setGrantReason(e.target.value)}/></label>
      <button type="button" className="min-h-11 rounded-xl bg-[#81152f] px-4 text-white disabled:opacity-45"
        disabled={memberBusy||!verifiedMember||!manualChoice||!grantReason.trim()||!Number.isInteger(grantCount)||grantCount<1||grantCount>manualChoice.perGrant}
        onClick={()=>void grantMember()}>確認贈送</button>
      {grantMessage && <p role="status">{grantMessage}</p>}
    </section>
    <section className={panel}><h3 className="font-semibold text-[#81152f]">資格核發紀錄</h3>
      <ActivityOperations mode="history" activities={activities}/>
    </section>
    <details className={panel}><summary className="cursor-pointer font-semibold text-[#81152f]">開發與測試工具</summary>
      <p>付費福袋測試只在隔離環境執行。</p>
    </details>
  </div>
</details>}<button className="rounded-lg border px-3 py-2" onClick={()=>setOverview(false)}>返回目前編輯內容</button></section>;
 return <section className="space-y-4 text-[#654537]">
 <header className="space-y-4 rounded-2xl border border-[#e7dcd2] bg-[#fffaf6] p-4">
   <div className="flex flex-wrap items-start justify-between gap-3">
     <div className="min-w-0">
       <button className="mb-2 text-sm underline" disabled={busy||uploading} onClick={()=>setOverview(true)}>‹ 返回活動管理</button>
       <h1 className="break-words text-2xl font-semibold">{d.title}</h1>
     </div>
     <details className="text-sm">
       <summary className="cursor-pointer rounded-xl border border-[#e7dcd2] px-3 py-2">更多操作</summary>
       <div className="mt-2 grid gap-1 rounded-xl bg-white p-2">
<button className="rounded-full border px-4 py-2" onClick={()=>{try{localStorage.setItem("enjoye-special-activity-local-draft-v1",JSON.stringify(d));setNotice("已儲存至此瀏覽器");}catch{setNotice("儲存失敗，請縮小素材");}}}>儲存本機草稿</button><button disabled={busy||uploading} onClick={()=>{setSelected("");setNotice("已建立未儲存的活動副本");}} className="rounded-lg border px-4 py-2">複製目前活動</button><button className="rounded-full border px-4 py-2" onClick={()=>{setManagementTab("外觀設計");setPreview(!preview);}}>{preview?"返回編輯":"手機預覽"}</button>
       </div>
     </details>
   </div>
   <div className="flex flex-wrap gap-2">
<select aria-label="選擇雲端活動" value={selected} disabled={busy||uploading} onChange={e=>{const id=e.target.value;setSelected(id);const item=activities.find(a=>a.id===id);setD({...initial,...item?.draft});setOpened(-1);}} className="min-h-11 max-w-full rounded-xl border bg-white px-3"><option value="">新活動草稿</option>{activities.filter(a=>a.status!=="archived").map(a=><option key={a.id} value={a.id}>{a.title}</option>)}</select><button disabled={busy||uploading} onClick={()=>void saveCloud()} className="rounded-lg border px-4 py-2">{busy?"儲存中":"儲存雲端草稿"}</button><button id="activity-publish" disabled={busy||uploading} onClick={()=>void setStatus("published")} className="rounded-full bg-[#8d1927] px-4 py-2 text-white disabled:opacity-50">發布活動</button>
   </div>
 </header><nav aria-label="活動管理分頁" className="flex flex-wrap gap-2">{["活動總覽","活動設定","外觀設計","會員紀錄","活動報表"].map(t=><button key={t} type="button" aria-pressed={managementTab===t} onClick={()=>{setManagementTab(t);setPreview(false);}} className={"rounded-xl px-4 py-2 text-sm "+(managementTab===t?"bg-[#886652] text-white":"bg-[#f1e8df]")}>{t}</button>)}</nav>{selected!==courseBagId&&!topUp&&!currentActivity?.qualification_activated_at&&<p className="text-xs">展示模式・尚未啟用資格核發及抽獎</p>}{notice&&<p role="status">{notice}</p>}{managementTab==="活動總覽"&&<div className={panel}><h2 className="text-lg font-semibold text-[#81152f]">活動營運狀態</h2>
 {canManage && selected && !topUp && <OilReleaseControl key={organization.id+":"+selected} organizationId={organization.id} activity={selected}/>}
 <ol aria-label="發布流程" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
   {[
     ["雲端草稿", currentActivity ? topUp ? `第 ${topUp.version} 版` : "已儲存" : "待儲存"],
     ["活動發布", topUp ? topUpPublished ? "已發布" : "待發布本版" : currentActivity?.status === "published" ? "已發布" : "待發布"],
     ...(topUp ? [["版本核准", topUp.approved ? "已核准" : "待核准"], ["正式販售", topUp.salesEnabled ? "販售中" : "關閉"]] : []),
   ].map(([label, value])=><li key={label} className="rounded-xl border border-[#e8d8c6] bg-white p-3">
     <span className="block text-xs text-[#72584b]">{label}</span><strong className="text-[#81152f]">{value}</strong>
   </li>)}
 </ol>
 {selected && <button type="button" className="min-h-10 text-sm underline" onClick={()=>openSettings()}>前往資格與獎池設定</button>}
 {topUp ? <section className="space-y-4" aria-label="儲值福袋營運狀態">
   <TopUpReleaseReview key={selected+":"+topUp.version+":"+currentActivity?.updated_at+":"+topUpPublished}
     activity={selected} version={topUp.version} published={topUpPublished} approved={topUp.approved}
     selling={topUp.salesEnabled} remaining={remaining} onChanged={loadActivities} onSettings={()=>openSettings()} />
   <TopUpSaleControl key={selected+":"+topUp.version+":"+topUp.displayVersion+":"+topUp.approved}
     activity={selected} onChanged={loadActivities} onResolve={resolveSale}/>
 </section> : selected==="1f394965-143c-4c0d-a24c-74ba09ecd90b"?<CourseBagSaleControl onReview={()=>openSettings("course-bag-awards")}/>:<><p>目前狀態：{currentActivity?.status==="published" ? (currentActivity.qualification_activated_at?"抽獎已啟用":"展示已發布") : "尚未開放抽獎"}</p>
  {currentActivity?.status==="published"&&!currentActivity.qualification_activated_at&&<button type="button" disabled={busy}
   className="rounded-xl bg-[#886652] px-4 py-2 text-white disabled:opacity-50" onClick={()=>void activatePool(currentActivity)}>初始化獎池及正式啟用</button>}{activationSummary}</>}</div>}{managementTab==="活動設定"&&<div className="space-y-3">
   <SettingsSection title="基本活動資訊">
    {field("活動名稱","title")}
    {field("活動副標題","subtitle")}
    <p className="text-sm">發布活動後，名稱及副標題會同步至會員總覽卡片、詳情頁與手機預覽。</p>
   </SettingsSection>
   {selected===courseBagId&&<SettingsSection id="course-bag-awards" title="福袋優惠設定"><CourseBagAwardDraft/></SettingsSection>}
   <SettingsSection title="活動介紹設定">
    {selected ? <ActivityIntroductionEditor key={selected} activityId={selected}/> : <p className="text-sm">請先儲存活動草稿，再編輯活動介紹。</p>}
   </SettingsSection>
   <SettingsSection title="活動規則與注意事項">
    {field("活動規則與注意事項","rules")}
    {selected===courseBagId&&<p className="text-sm">正式福袋條款會依核准版本顯示。</p>}
    {field("獎項顯示（每行一項）","prizes")}
    <h2>遊戲版型設定</h2><p>福袋數量</p><div className="flex gap-2">{[6,9,12].map(n=><button key={n} onClick={()=>{change("count",n);setOpened(-1);}} className={"flex-1 rounded-lg border p-2 "+(d.count===n?"bg-[#f5dfc7]":"")}>{n} 個</button>)}</div><p>排列欄數</p><div className="flex gap-2">{[3,4].map(n=><button key={n} onClick={()=>change("columns",n)} className={"flex-1 rounded-lg border p-2 "+(d.columns===n?"bg-[#f5dfc7]":"")}>{n} 欄</button>)}</div>
   </SettingsSection>
   <SettingsSection id="activity-qualification" title={topUp ? "資格發放及級距獎池" : "資格發放設定"}>{selected ? <ActivityOperations key={selected+":rules"} mode="rules" activities={activities.filter(a=>a.id===selected)} onRulesChanged={loadActivities}/> : <p>先儲存活動草稿，即可設定資格。</p>}</SettingsSection>
   {selected!==courseBagId && !topUp && <SettingsSection title="獎池及中獎權益設定"><AwardPoolEditor key={selected} activity={selected} pool={d.prizePool} onChange={pool=>change("prizePool",pool)} locked={Boolean(currentActivity?.qualification_activated_at)}/></SettingsSection>}
   <SettingsSection id="activity-period" title="活動期間與狀態"><div className="space-y-3"><label className="block">開始時間（台灣）<input className="block w-full rounded-lg border p-2" type="datetime-local" value={d.startsAt} onChange={e=>change("startsAt",e.target.value)}/></label><label className="block">結束時間（台灣）<input className="block w-full rounded-lg border p-2" type="datetime-local" value={d.endsAt} onChange={e=>change("endsAt",e.target.value)}/></label><label className="block">顯示順序（數字越小越前）<input className="block w-full rounded-lg border p-2" type="number" min={0} max={9999} value={d.sortOrder} onChange={e=>change("sortOrder",Number(e.target.value))}/></label><p className="text-xs">時間留空代表不限期間。</p><p>發布會先儲存目前編輯內容。新活動需另外正式啟用才可核發資格及抽獎。</p><p>目前狀態：{currentActivity?.status||"未儲存"}</p><button disabled={!selected||busy||uploading} onClick={()=>void setStatus("paused")} className="rounded-lg border p-2">暫停活動</button><button disabled={!selected||busy||uploading} onClick={()=>void setStatus("archived")} className="rounded-lg border p-2">封存活動</button></div></SettingsSection>
  </div>}
  {managementTab==="會員紀錄"&&<ActivityOperations key={selected+":members"} mode="members" activities={activities.filter(a=>a.id===selected)}/>}
  {canManage && selected && managementTab==="活動報表" && <OilRefundReview key={organization.id+":"+selected} organizationId={organization.id} activity={selected}/>}
  {managementTab==="活動報表"&&<ActivityOperations key={selected+":stats"} mode="stats" activities={activities.filter(a=>a.id===selected)}/>}
  <div hidden={managementTab!=="外觀設計"}><div className={preview?"mx-auto max-w-sm":"grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]"}>
 {!preview&&<div className="space-y-3">
   {selected === courseWalletActivity && managementTab === "外觀設計" && <SettingsSection title="活動獎項展示設定">
     <PrizePresentationEditor activity={selected} />
   </SettingsSection>}
   <SettingsSection title="活動封面輪播">
    {media("原封面圖","cover")}
    <CoverSlidesEditor images={coverSlides} seconds={d.coverSeconds} cover={d.cover} disabled={busy||uploading}
     mediaUrl={mediaUrl} onImages={images=>change("coverSlides",images)} onSeconds={seconds=>change("coverSeconds",seconds)}
     onNotice={setNotice} onUploading={setUploading}/>
   </SettingsSection>
   <SettingsSection title="主題色系">
    <div className="flex flex-wrap gap-2">{["#8D1927","#C99D7D","#D78E9E","#829B85","#A28C76"].map(c=><button key={c} type="button" aria-label={c} onClick={()=>change("color",c)} className="h-8 w-8 rounded-full border" style={{background:c,color:"white"}}>{d.color===c?"✓":""}</button>)}</div>
    <label>按鈕及主題顏色 <input type="color" value={d.color} onChange={e=>change("color",e.target.value)}/></label>
   </SettingsSection>
   <SettingsSection title="背景圖片">{media("背景圖片（遊戲區域）","background")}</SettingsSection>
   <SettingsSection title="按鈕文字">{field("按鈕文字","button")}</SettingsSection>
   <SettingsSection title="角色及福袋素材">{media("角色圖片","character")}{media("福袋圖片","bag")}</SettingsSection>
   <SettingsSection title="動畫及音效">{media("動畫影片","animation","video/mp4")}{d.animation&&<video controls src={mediaUrl(d.animation)} className="w-full"/>}{media("音效","audio","audio/*")}{d.audio&&<audio controls src={mediaUrl(d.audio)} className="w-full"/>}</SettingsSection>
  </div>}
 <div aria-label="手機活動預覽" className="mx-auto w-full max-w-[360px] rounded-[36px] border-[8px] border-[#302925] bg-[#fff4e5] p-3 shadow-lg space-y-3">{!previewCovers.length&&<p className="text-center">活動詳情</p>}{previewCovers.length?<div className="-mx-3 -mt-3 overflow-hidden rounded-t-[27px]"><ActivityCoverCarousel key={JSON.stringify(previewCovers)} images={previewCovers} seconds={previewSeconds} label="活動封面預覽"/></div>:<div className="flex aspect-video items-center justify-center rounded-xl text-white" style={{background:d.color}}><Gift size={64}/></div>}<div className="text-center"><small>{currentActivity?.publishedBasic ? "已發布活動資訊" : "活動草稿預覽"}</small><h2 className="text-xl font-bold" style={{color:d.color}}>{previewBasic.title}</h2><p className="text-sm">{previewBasic.subtitle}</p></div><div className="rounded-xl bg-white p-3"><p>我的福袋資格 <span className="float-right">1 次（示意）</span></p><button onClick={()=>setOpened(-1)} className="mt-3 w-full rounded-lg p-3 text-white" style={{background:d.color}}>{d.button}</button></div><div className="rounded-xl bg-cover bg-center p-2" style={{backgroundImage:d.background?"url("+mediaUrl(d.background)+")":undefined}}>{d.character&&<img src={mediaUrl(d.character)} alt="角色" className="mx-auto h-16 object-contain"/>}<div className="grid gap-2" style={{gridTemplateColumns:"repeat("+d.columns+",minmax(0,1fr))"}}>{Array.from({length:d.count},(_,i)=><button key={i} onClick={()=>openPreview(i)} aria-label={"預覽福袋 "+(i+1)} className="aspect-square rounded-lg bg-white/60 p-2" style={{color:d.color}}>{opened===i?<Sparkles className="mx-auto"/>:d.bag?<img src={mediaUrl(d.bag)} alt="" className="h-full w-full object-contain"/>:<Gift className="mx-auto" size={36}/>}</button>)}</div>{d.audio&&<audio ref={audioRef} src={mediaUrl(d.audio)} preload="auto"/>}{opened>=0&&<div><p className="text-center text-sm">開啟效果預覽（不抽獎）</p>{d.animation&&<video key={opened} src={mediaUrl(d.animation)} autoPlay muted playsInline controls className="w-full rounded-xl"/>}</div>}</div><div className="rounded-xl bg-white p-3"><p>活動獎項</p><div className="grid grid-cols-2 gap-2">{d.prizes.split("\n").filter(Boolean).map((p,i)=><div key={i} className="rounded-lg bg-[#f7ead6] p-2 text-center" style={{color:d.color}}>{p}</div>)}</div></div><div className="rounded-xl bg-white p-3 whitespace-pre-wrap text-sm">活動規則<br/>{d.rules}</div></div>

 </div></div></section>;
}

"use client";
import {useEffect,useMemo,useRef,useState} from "react";
type Service={id:string;name:string;category:string|null;duration_minutes:number;price_minor:number|null;is_active:boolean};
type Faq={question:string;answer:string};
type Draft={service_id:string;slug:string;title:string;category:string;html:string;cover_url:string|null;seo_title:string|null;seo_description:string|null;faq:Faq[];keywords:string;og_image:string|null;canonical_url:string|null;noindex:boolean};
type Published={service_id:string;slug:string;published_at:string};
const empty=(s:Service):Draft=>({service_id:s.id,slug:"",title:s.name,category:s.category||"",html:"<h2>"+s.name+"</h2><p>請輸入課程介紹。</p>",cover_url:null,seo_title:s.name+" | THE ENJOYE",seo_description:null,faq:[],keywords:"",og_image:null,canonical_url:null,noindex:false});
const slugValid=(s:string)=>/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);
function seoScore(d:Draft){let result=0;if((d.seo_title||"").length>=15)result+=20;if((d.seo_description||"").length>=60)result+=20;if(d.html.includes("<h2"))result+=20;if(d.html.includes("alt=")||!d.html.includes("<img"))result+=20;if(d.keywords.trim())result+=20;return result;}
export default function CourseCmsEditor(){
 const [services,setServices]=useState<Service[]>([]),[drafts,setDrafts]=useState<Draft[]>([]),[published,setPublished]=useState<Published[]>([]);
 const [serviceId,setServiceId]=useState(""),[form,setForm]=useState<Draft|null>(null),[mode,setMode]=useState<"html"|"visual">("html"),[preview,setPreview]=useState<"mobile"|"desktop">("desktop"),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[revision,setRevision]=useState(0);
 const visualFrameRef=useRef<HTMLIFrameElement>(null),restoreRef=useRef<HTMLInputElement>(null),lastSaved=useRef("");
 const current=services.find(x=>x.id===serviceId);
 const load=async()=>{try{const r=await fetch("/api/staff/course-cms",{cache:"no-store"});const j=await r.json();if(!r.ok)throw Error(j.error);setServices(j.services||[]);setDrafts(j.drafts||[]);setPublished(j.published||[]);setServiceId(old=>old||j.services?.[0]?.id||"");}catch(e){setMessage(String(e))}};
 useEffect(()=>{void load()},[]);
 useEffect(()=>{const s=services.find(x=>x.id===serviceId);if(!s)return;const d=drafts.find(x=>x.service_id===serviceId);const next=d||empty(s);setForm(next);setRevision(r=>r+1);lastSaved.current=JSON.stringify(next);setMessage("");setMode("html")},[serviceId,services,drafts]);
 const change=(patch:Partial<Draft>)=>setForm(old=>old?{...old,...patch}:null);
 const save=async(action:"save"|"publish"|"unpublish"="save",quiet=false)=>{
  if(!form||busy)return false;setBusy(true);
  try{
   const payload={...form,action,serviceId,coverUrl:form.cover_url,seoTitle:form.seo_title,seoDescription:form.seo_description,ogImage:form.og_image,canonicalUrl:form.canonical_url};
   const res=await fetch("/api/staff/course-cms",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
   const json=await res.json();if(!res.ok)throw Error(json.error||"操作失敗");
   if(action==="save"){lastSaved.current=JSON.stringify(form);setDrafts(old=>[...old.filter(x=>x.service_id!==serviceId),json.draft]);}
   else {const response=await fetch("/api/staff/course-cms",{cache:"no-store"});if(response.ok){const snapshot=await response.json();setPublished(snapshot.published||[]);}}
   if(!quiet)setMessage(action==="save"?"草稿已儲存":action==="publish"?"已正式發布":"已取消發布");return true;
  }catch(e){setMessage(String(e));return false}finally{setBusy(false)}
 };
 // Debounced autosave only after the first deliberate edit of an existing or selected draft.
 useEffect(()=>{if(!form||!slugValid(form.slug)||!form.title.trim()||JSON.stringify(form)===lastSaved.current||busy)return;
  const timer=setTimeout(()=>void save("save",true),3000);return()=>clearTimeout(timer);
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[form,revision]);
 const visualHtml=useMemo(()=>form?.html||"",[serviceId,revision,mode]);
 const upload=async(file:File,kind:"cover"|"inline"|"video")=>{
  setBusy(true);try{const data=new FormData();data.set("file",file);data.set("alt",file.name);
   const res=await fetch("/api/staff/course-cms/media",{method:"POST",body:data}),json=await res.json();if(!res.ok)throw Error(json.error);
   if(kind==="cover")change({cover_url:json.url});
   else change({html:(form?.html||"")+(kind==="video"?'<video controls src="'+json.url+'"></video>':'<img src="'+json.url+'" alt="'+file.name.replace(/[<>"]/g,"")+'" loading="lazy">')});
   setMessage("媒體上傳成功");
  }catch(e){setMessage(String(e))}finally{setBusy(false)}
 };
 if(!form)return <div className="space-y-5"><h1 className="text-2xl font-semibold">課程介紹管理</h1><p>{message||"讀取課程中，或尚無可編輯服務。"}</p></div>;
 const field=(label:string,key:keyof Draft,placeholder="")=><label className="flex flex-col gap-1 text-sm"><span>{label}</span><input className="rounded-lg border p-3" placeholder={placeholder} value={String(form[key]??"")} onChange={e=>change({[key]:e.target.value})}/></label>;
 const editCommand=(tag:string)=>{visualFrameRef.current?.contentDocument?.execCommand("formatBlock",false,tag)};
 const isPublished=published.some(x=>x.service_id===serviceId);
 return <div className="space-y-5 pb-20"><div><h1 className="text-2xl font-semibold">課程介紹管理</h1><p className="text-sm text-gray-500">主管與店長專用。內容發布後將顯示在會員公開課程頁。</p></div>
  <label className="block text-sm">選擇既有服務項目<select value={serviceId} onChange={e=>setServiceId(e.target.value)} className="mt-2 w-full rounded-lg border p-3">{services.map(s=><option value={s.id} key={s.id}>{s.name}{s.is_active?"":" (停售)"}</option>)}</select></label>
  <div className="rounded-xl border bg-white p-3 text-sm">{current?.category||"未分類"} · {current?.duration_minutes} 分鐘 · NT$ {current?.price_minor?.toLocaleString("zh-TW")??"未設定"} · {current?.is_active?"可預約":"停售"} · <strong>{isPublished?"已發布":"草稿"}</strong></div>
  <div className="grid gap-4 md:grid-cols-2">{field("課程標題","title")}{field("URL Slug","slug","例如 breast-spa")}{field("分類","category")}{field("SEO Title","seo_title")}</div>
  <label className="block text-sm">SEO Description<textarea value={form.seo_description||""} onChange={e=>change({seo_description:e.target.value})} rows={3} className="mt-1 w-full rounded-lg border p-3"/></label>
  <div className="grid gap-4 md:grid-cols-2">{field("目標關鍵字","keywords","逗號分隔")}{field("Canonical URL","canonical_url")}{field("OG 圖片網址","og_image")}{field("封面圖片網址","cover_url")}</div>
  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.noindex} onChange={e=>change({noindex:e.target.checked})}/>禁止 Google 索引此課程</label>
  <div className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold">課程內容編輯</h2><div className="flex gap-2"><button onClick={()=>setMode("html")} className="rounded-lg border px-3 py-2">HTML 原始碼</button><button onClick={()=>setMode("visual")} className="rounded-lg border px-3 py-2">視覺化</button></div></div>
   <p className="my-2 text-xs text-gray-500">可貼上完整 HTML 或上傳 HTML 檔，切換兩種模式會保留內容。發布時會移除不安全的程式碼與樣式。</p>
   <div className="my-3 flex flex-wrap gap-2"><label className="cursor-pointer rounded-lg border px-3 py-2 text-sm">匯入 HTML <input type="file" accept=".html,text/html" hidden onChange={async e=>{const f=e.target.files?.[0];if(f){if(f.size>500000){setMessage("HTML 檔太大");return}change({html:await f.text()})}}}/></label>
   <label className="cursor-pointer rounded-lg border px-3 py-2 text-sm">上傳圖片<input hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f,"inline")}}/></label>
   <label className="cursor-pointer rounded-lg border px-3 py-2 text-sm">封面圖片<input hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f,"cover")}}/></label>
   <label className="cursor-pointer rounded-lg border px-3 py-2 text-sm">上傳 MP4<input hidden type="file" accept="video/mp4" onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f,"video")}}/></label>
   </div>
   {mode==="html"?<textarea key={serviceId} value={form.html} onChange={e=>change({html:e.target.value})} rows={18} spellCheck={false} className="w-full rounded-xl border p-4 font-mono text-sm"/>:<div><div className="mb-3 flex flex-wrap gap-1">{["h1","h2","h3","h4","h5","h6","p","blockquote"].map(tag=><button key={tag} onMouseDown={e=>e.preventDefault()} onClick={()=>editCommand(tag)} className="rounded border px-2 py-1 text-xs">{tag.toUpperCase()}</button>)}{["bold","italic","underline","insertUnorderedList","justifyCenter"].map(cmd=><button key={cmd} onMouseDown={e=>e.preventDefault()} onClick={()=>visualFrameRef.current?.contentDocument?.execCommand(cmd)} className="rounded border px-2 py-1 text-xs">{cmd}</button>)}</div><iframe key={serviceId+"-"+revision+"-"+mode} ref={visualFrameRef} title="視覺化 HTML 編輯" sandbox="allow-same-origin" srcDoc={'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{padding:20px;font:16px/1.9 sans-serif;outline:none}img,video,iframe{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #aaa;padding:8px}</style>'+visualHtml} onLoad={()=>{const doc=visualFrameRef.current?.contentDocument;if(!doc)return;doc.designMode="on";doc.addEventListener("input",()=>{setForm(current=>current?{...current,html:doc.body.innerHTML}:current)})}} className="w-full min-h-72 rounded-xl border" style={{height:450}}/>client";
import {useEffect,useMemo,useRef,useState} from "react";
type Service={id:string;name:string;category:string|null;duration_minutes:number;price_minor:number|null;is_active:boolean};
type Faq={question:string;answer:string};
type Draft={service_id:string;slug:string;title:string;category:string;html:string;cover_url:string|null;seo_title:string|null;seo_description:string|null;faq:Faq[];keywords:string;og_image:string|null;canonical_url:string|null;noindex:boolean};
type Published={service_id:string;slug:string;published_at:string};
const empty=(s:Service):Draft=>({service_id:s.id,slug:"",title:s.name,category:s.category||"",html:"<h2>"+s.name+"</h2><p>請輸入課程介紹。</p>",cover_url:null,seo_title:s.name+" | THE ENJOYE",seo_description:null,faq:[],keywords:"",og_image:null,canonical_url:null,noindex:false});
const slugValid=(s:string)=>/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);
function seoScore(d:Draft){let result=0;if((d.seo_title||"").length>=15)result+=20;if((d.seo_description||"").length>=60)result+=20;if(d.html.includes("<h2"))result+=20;if(d.html.includes("alt=")||!d.html.includes("<img"))result+=20;if(d.keywords.trim())result+=20;return result;}
export default function CourseCmsEditor(){
 const [services,setServices]=useState<Service[]>([]),[drafts,setDrafts]=useState<Draft[]>([]),[published,setPublished]=useState<Published[]>([]);
 const [serviceId,setServiceId]=useState(""),[form,setForm]=useState<Draft|null>(null),[mode,setMode]=useState<"html"|"visual">("html"),[preview,setPreview]=useState<"mobile"|"desktop">("desktop"),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[revision,setRevision]=useState(0);
 const visualFrameRef=useRef<HTMLIFrameElement>(null),restoreRef=useRef<HTMLInputElement>(null),lastSaved=useRef("");
 const current=services.find(x=>x.id===serviceId);
 const load=async()=>{try{const r=await fetch("/api/staff/course-cms",{cache:"no-store"});const j=await r.json();if(!r.ok)throw Error(j.error);setServices(j.services||[]);setDrafts(j.drafts||[]);setPublished(j.published||[]);setServiceId(old=>old||j.services?.[0]?.id||"");}catch(e){setMessage(String(e))}};
 useEffect(()=>{void load()},[]);
 useEffect(()=>{const s=services.find(x=>x.id===serviceId);if(!s)return;const d=drafts.find(x=>x.service_id===serviceId);const next=d||empty(s);setForm(next);setRevision(r=>r+1);lastSaved.current=JSON.stringify(next);setMessage("");setMode("html")},[serviceId,services,drafts]);
 const change=(patch:Partial<Draft>)=>setForm(old=>old?{...old,...patch}:null);
 const save=async(action:"save"|"publish"|"unpublish"="save",quiet=false)=>{
  if(!form||busy)return false;setBusy(true);
  try{
   const payload={...form,action,serviceId,coverUrl:form.cover_url,seoTitle:form.seo_title,seoDescription:form.seo_description,ogImage:form.og_image,canonicalUrl:form.canonical_url};
   const res=await fetch("/api/staff/course-cms",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
   const json=await res.json();if(!res.ok)throw Error(json.error||"操作失敗");
   if(action==="save"){lastSaved.current=JSON.stringify(form);setDrafts(old=>[...old.filter(x=>x.service_id!==serviceId),json.draft]);}
   else {const response=await fetch("/api/staff/course-cms",{cache:"no-store"});if(response.ok){const snapshot=await response.json();setPublished(snapshot.published||[]);}}
   if(!quiet)setMessage(action==="save"?"草稿已儲存":action==="publish"?"已正式發布":"已取消發布");return true;
  }catch(e){setMessage(String(e));return false}finally{setBusy(false)}
 };
 // Debounced autosave only after the first deliberate edit of an existing or selected draft.
 useEffect(()=>{if(!form||!slugValid(form.slug)||!form.title.trim()||JSON.stringify(form)===lastSaved.current||busy)return;
  const timer=setTimeout(()=>void save("save",true),3000);return()=>clearTimeout(timer);
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[form,revision]);
 const visualHtml=useMemo(()=>form?.html||"",[serviceId,revision,mode]);
 const upload=async(file:File,kind:"cover"|"inline"|"video")=>{
  setBusy(true);try{const data=new FormData();data.set("file",file);data.set("alt",file.name);
   const res=await fetch("/api/staff/course-cms/media",{method:"POST",body:data}),json=await res.json();if(!res.ok)throw Error(json.error);
   if(kind==="cover")change({cover_url:json.url});
   else change({html:(form?.html||"")+(kind==="video"?'<video controls src="'+json.url+'"></video>':'<img src="'+json.url+'" alt="'+file.name.replace(/[<>"]/g,"")+'" loading="lazy">')});
   setMessage("媒體上傳成功");
  }catch(e){setMessage(String(e))}finally{setBusy(false)}
 };
 if(!form)return <div className="space-y-5"><h1 className="text-2xl font-semibold">課程介紹管理</h1><p>{message||"讀取課程中，或尚無可編輯服務。"}</p></div>;
 const field=(label:string,key:keyof Draft,placeholder="")=><label className="flex flex-col gap-1 text-sm"><span>{label}</span><input className="rounded-lg border p-3" placeholder={placeholder} value={String(form[key]??"")} onChange={e=>change({[key]:e.target.value})}/></label>;
 const editCommand=(tag:string)=>{visualFrameRef.current?.contentDocument?.execCommand("formatBlock",false,tag)};
 const isPublished=published.some(x=>x.service_id===serviceId);
 return <div className="space-y-5 pb-20"><div><h1 className="text-2xl font-semibold">課程介紹管理</h1><p className="text-sm text-gray-500">主管與店長專用。內容發布後將顯示在會員公開課程頁。</p></div>
  <label className="block text-sm">選擇既有服務項目<select value={serviceId} onChange={e=>setServiceId(e.target.value)} className="mt-2 w-full rounded-lg border p-3">{services.map(s=><option value={s.id} key={s.id}>{s.name}{s.is_active?"":" (停售)"}</option>)}</select></label>
  <div className="rounded-xl border bg-white p-3 text-sm">{current?.category||"未分類"} · {current?.duration_minutes} 分鐘 · NT$ {current?.price_minor?.toLocaleString("zh-TW")??"未設定"} · {current?.is_active?"可預約":"停售"} · <strong>{isPublished?"已發布":"草稿"}</strong></div>
  <div className="grid gap-4 md:grid-cols-2">{field("課程標題","title")}{field("URL Slug","slug","例如 breast-spa")}{field("分類","category")}{field("SEO Title","seo_title")}</div>
  <label className="block text-sm">SEO Description<textarea value={form.seo_description||""} onChange={e=>change({seo_description:e.target.value})} rows={3} className="mt-1 w-full rounded-lg border p-3"/></label>
  <div className="grid gap-4 md:grid-cols-2">{field("目標關鍵字","keywords","逗號分隔")}{field("Canonical URL","canonical_url")}{field("OG 圖片網址","og_image")}{field("封面圖片網址","cover_url")}</div>
  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.noindex} onChange={e=>change({noindex:e.target.checked})}/>禁止 Google 索引此課程</label>
  <div className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold">課程內容編輯</h2><div className="flex gap-2"><button onClick={()=>setMode("html")} className="rounded-lg border px-3 py-2">HTML 原始碼</button><button onClick={()=>setMode("visual")} className="rounded-lg border px-3 py-2">視覺化</button></div></div>
   <p className="my-2 text-xs text-gray-500">可貼上完整 HTML 或上傳 HTML 檔，切換兩種模式會保留內容。發布時會移除不安全的程式碼與樣式。</p>
   <div className="my-3 flex flex-wrap gap-2"><label className="cursor-pointer rounded-lg border px-3 py-2 text-sm">匯入 HTML <input type="file" accept=".html,text/html" hidden onChange={async e=>{const f=e.target.files?.[0];if(f){if(f.size>500000){setMessage("HTML 檔太大");return}change({html:await f.text()})}}}/></label>
   <label className="cursor-pointer rounded-lg border px-3 py-2 text-sm">上傳圖片<input hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f,"inline")}}/></label>
   <label className="cursor-pointer rounded-lg border px-3 py-2 text-sm">封面圖片<input hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f,"cover")}}/></label>
   <label className="cursor-pointer rounded-lg border px-3 py-2 text-sm">上傳 MP4<input hidden type="file" accept="video/mp4" onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f,"video")}}/></label>
   </div>
   {mode==="html"?<textarea key={serviceId} value={form.html} onChange={e=>change({html:e.target.value})} rows={18} spellCheck={false} className="w-full rounded-xl border p-4 font-mono text-sm"/>:<div><div className="mb-3 flex flex-wrap gap-1">{["h1","h2","h3","h4","h5","h6","p","blockquote"].map(tag=><button key={tag} onMouseDown={e=>e.preventDefault()} onClick={()=>editCommand(tag)} className="rounded border px-2 py-1 text-xs">{tag.toUpperCase()}</button>)}{["bold","italic","underline","insertUnorderedList","justifyCenter"].map(cmd=><button key={cmd} onMouseDown={e=>e.preventDefault()} onClick={()=>visualFrameRef.current?.contentDocument?.execCommand(cmd)} className="rounded border px-2 py-1 text-xs">{cmd}</button>)}</div><div key={serviceId+"-"+revision+"-"+mode} ref={htmlRef} contentEditable suppressContentEditableWarning dangerouslySetInnerHTML={{__html:visualHtml}} onInput={e=>change({html:e.currentTarget.innerHTML})} className="min-h-72 rounded-xl border p-4 leading-8"/></div>}
   <label className="mt-3 block text-sm">YouTube 影片網址<input ref={restoreRef} className="mt-1 w-full rounded-lg border p-2" placeholder="https://www.youtube.com/watch?v=..." /></label>
   <button className="mt-2 rounded-lg border px-3 py-2 text-sm" onClick={()=>{const raw=restoreRef.current?.value||"";try{const u=new URL(raw);const id=u.hostname==="youtu.be"?u.pathname.slice(1):u.hostname.endsWith("youtube.com")?u.searchParams.get("v"):"";if(!id||!/^[\w-]{11}$/.test(id))throw Error("網址不正確");change({html:form.html+'<iframe src="https://www.youtube-nocookie.com/embed/'+id+'" title="課程影片" loading="lazy" allowfullscreen></iframe>'});if(restoreRef.current)restoreRef.current.value=""}catch{setMessage("YouTube 網址不正確")}}}>插入影片</button>
  </div>
  <div className="rounded-xl border bg-white p-4"><h2 className="text-lg font-semibold">常見問題 FAQ</h2>{form.faq.map((item,i)=><div className="mt-3 grid gap-2" key={i}><input className="rounded-lg border p-2" placeholder="問題" value={item.question} onChange={e=>change({faq:form.faq.map((x,j)=>j===i?{...x,question:e.target.value}:x)})}/><textarea className="rounded-lg border p-2" placeholder="答案" value={item.answer} onChange={e=>change({faq:form.faq.map((x,j)=>j===i?{...x,answer:e.target.value}:x)})}/><button className="text-left text-sm text-red-600" onClick={()=>change({faq:form.faq.filter((_,j)=>j!==i)})}>移除</button></div>)}<button className="mt-3 rounded-lg border px-3 py-2 text-sm" onClick={()=>change({faq:[...form.faq,{question:"",answer:""}]})}>新增 FAQ</button></div>
  <div className="rounded-xl border bg-white p-4"><h2 className="text-lg font-semibold">SEO 分析 · {seoScore(form)}/100</h2><p className="text-sm text-gray-500">檢查標題、說明、H2、圖片 ALT 及目標關鍵字</p><div className="my-3 rounded-lg border p-3"><small>Google 搜尋結果預覽</small><p className="text-blue-700">{form.seo_title||form.title}</p><p className="text-green-800">the-enjoye-member.vercel.app/courses/{form.slug}</p><p>{form.seo_description||"請填寫課程摘要。"}</p></div></div>
  <div className="rounded-xl border bg-white p-4"><div className="flex justify-between"><h2 className="text-lg font-semibold">即時預覽</h2><div><button className="mr-2 rounded border px-2 py-1" onClick={()=>setPreview("desktop")}>電腦</button><button className="rounded border px-2 py-1" onClick={()=>setPreview("mobile")}>手機</button></div></div><iframe title="課程 HTML 預覽" sandbox="" srcDoc={'<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:16px/1.8 sans-serif;padding:16px}img,video,iframe{max-width:100%}table{max-width:100%;overflow:auto}</style>'+form.html} style={{width:preview==="mobile"?390:"100%",maxWidth:"100%",height:430,margin:"16px auto",border:"1px solid #ddd",borderRadius:12}}/></div>
  <div className="sticky bottom-4 flex flex-wrap items-center gap-2 rounded-xl border bg-white p-3 shadow-lg"><button disabled={busy} onClick={()=>void save()} className="rounded-lg border px-4 py-3">儲存草稿</button><button disabled={busy||!current?.is_active||!slugValid(form.slug)} onClick={async()=>{if(!form)return; if(JSON.stringify(form)!==lastSaved.current){await save("save");setMessage("草稿已儲存，請再次按發布");return}await save("publish")}} className="rounded-lg bg-rose-700 px-4 py-3 text-white">發布課程</button><button disabled={busy||!isPublished} onClick={()=>void save("unpublish")} className="rounded-lg border px-4 py-3">取消發布</button><span className="text-sm">{busy?"處理中…":message}</span></div>
 </div>;
}

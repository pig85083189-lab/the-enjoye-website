"use client";
import { useState } from "react";
import { Send, HeartHandshake, CalendarClock, ClipboardList, Bell, Users } from "lucide-react";
const tabs = [{label:"建立群發",icon:Send},{label:"顧客關懷",icon:HeartHandshake},{label:"排程群發",icon:CalendarClock},{label:"發送紀錄",icon:ClipboardList}];
const audiences = ["全部會員","指定會員","指定療程顧客","久未回訪顧客","持有套票顧客","當月生日會員","諮詢未預約顧客","今日待關懷顧客"];
const destinations = ["會員首頁","立即預約","課程介紹","即時美容諮詢","抽獎活動","點數兌換","心靈卡牌"];
const field = "w-full rounded-xl border border-[#e8ded8] bg-white px-3 py-3 text-sm text-[#57463b]";
export default function BroadcastWorkspace(){
 const [tab,setTab]=useState(0);
 const [aud,setAud]=useState(audiences[0]);
 const [title,setTitle]=useState("");
 const [body,setBody]=useState("");
 const [destination,setDestination]=useState(destinations[0]);
 const [scheduled,setScheduled]=useState(false);
 const [preview,setPreview]=useState(false);
 const [filter,setFilter]=useState("全部");
 return <main className="mx-auto max-w-6xl space-y-5 rounded-3xl bg-[#f8f5f2] p-4 text-[#403832] md:p-7">
 <header className="flex items-center justify-between"><div><p className="text-xs tracking-widest text-[#a07872]">THE ENJOYE</p><h1 className="mt-2 text-2xl font-semibold">精準群發</h1><p className="mt-1 text-sm text-[#806b5b]">讓每一份關懷，傳遞給適合的會員。</p></div><Send className="h-10 w-10 rounded-xl bg-[#eee2d8] p-2 text-[#92755e]"/></header>
 <p className="rounded-xl border border-[#e8ded8] bg-white p-3 text-sm">介面預覽階段：尚未串接會員資料及發送服務，不會發送任何通知。</p>
 <div className="grid grid-cols-3 gap-2">{["可接收推播","今日待關懷","本月已發送"].map(label=><div key={label} className="rounded-2xl bg-white p-3 md:p-5"><p className="text-xs text-[#806b5b]">{label}</p><p className="mt-2 text-2xl text-[#92755e]">—</p></div>)}</div>
 <nav aria-label="精準群發功能" className="grid grid-cols-2 gap-2 sm:grid-cols-4">{tabs.map(({label,icon:Icon},i)=><button type="button" key={label} aria-pressed={tab===i} onClick={()=>{setTab(i);setPreview(false)}} className={"flex items-center justify-center gap-2 rounded-xl p-3 text-sm "+(tab===i?"bg-[#ead9cf] font-semibold":"bg-white")}><Icon className="h-4 w-4"/>{label}</button>)}</nav>
 {tab===0?<div className="grid gap-4 lg:grid-cols-2"><section className="space-y-4 rounded-2xl bg-white p-5"><h2 className="text-lg font-semibold">建立群發通知</h2>
 <label className="block space-y-2 text-sm">選擇發送對象<select className={field} value={aud} onChange={e=>setAud(e.target.value)}>{audiences.map(a=><option key={a}>{a}</option>)}</select></label>
 <div className="flex items-center justify-between rounded-xl bg-[#f7f1eb] p-3 text-sm"><span className="flex items-center gap-2"><Users className="h-4 w-4"/>預計發送對象</span><span>尚未串接</span></div>
 <label className="block space-y-2 text-sm">通知標題<input className={field} value={title} maxLength={80} onChange={e=>setTitle(e.target.value)} placeholder="請輸入推播標題"/></label>
 <label className="block space-y-2 text-sm">通知內容<textarea className={field} rows={4} maxLength={500} value={body} onChange={e=>setBody(e.target.value)} placeholder="想對會員說些什麼呢？"/></label>
 <label className="block space-y-2 text-sm">點擊通知後前往<select className={field} value={destination} onChange={e=>setDestination(e.target.value)}>{destinations.map(d=><option key={d}>{d}</option>)}</select></label>
 <fieldset className="space-y-2 text-sm"><legend>發送時間</legend><div className="flex gap-5"><label><input type="radio" name="timing" checked={!scheduled} onChange={()=>setScheduled(false)}/> 立即發送</label><label><input type="radio" name="timing" checked={scheduled} onChange={()=>setScheduled(true)}/> 預約發送</label></div>{scheduled&&<div className="grid gap-2 sm:grid-cols-2"><input aria-label="發送日期" type="date" className={field}/><input aria-label="發送時間" type="time" defaultValue="10:00" className={field}/></div>}</fieldset>
 <button type="button" onClick={()=>setPreview(true)} className="w-full rounded-xl bg-[#92755e] p-3 font-medium text-white">預覽推播通知</button>
 </section><section className="rounded-2xl bg-[#eee4da] p-5"><h2 className="text-center text-sm">會員手機通知預覽</h2><p className="my-5 text-center text-4xl font-light">10:30</p>{preview?<div className="space-y-2 rounded-2xl bg-white p-4"><p className="flex items-center gap-2 text-xs text-[#806b5b]"><Bell className="h-4 w-4"/>THE ENJOYE</p><h3 className="break-words font-semibold">{title||"專屬保養提醒"}</h3><p className="whitespace-pre-wrap break-words text-sm">{body||"為自己安排一段美好的保養時光。"}</p><p className="text-xs text-[#806b5b]">點擊後前往：{destination}</p></div>:<p className="rounded-xl bg-white/70 p-4 text-center text-sm">填寫內容後即可預覽</p>}<p className="mt-4 text-center text-xs">僅供預覽，不會實際發送</p></section></div>:<section className="space-y-4 rounded-2xl bg-white p-5"><div className="flex items-center justify-between"><h2 className="text-lg font-semibold">{tab===1?"今日顧客關懷":tabs[tab].label}</h2>{tab===2&&<button type="button" className="rounded-xl bg-[#ead9cf] px-4 py-2 text-sm" onClick={()=>{setScheduled(true);setTab(0)}}>＋ 新增</button>}</div>{tab===1&&<div className="flex flex-wrap gap-2">{["全部","待關懷","已完成"].map(f=><button type="button" key={f} aria-pressed={filter===f} onClick={()=>setFilter(f)} className={"rounded-xl px-4 py-2 text-sm "+(filter===f?"bg-[#ead9cf]":"bg-[#f8f5f2]")}>{f}</button>)}</div>}<div className="rounded-xl border border-dashed border-[#e8ded8] p-8 text-center text-sm text-[#806b5b]">{tab===1?"關懷名單尚未串接正式資料":tab===2?"排程服務尚未啟用":"發送服務尚未啟用，暫無紀錄"}</div></section>}
 <footer className="text-center text-xs text-[#806b5b]">THE ENJOYE 專屬推播 · 不使用 LINE 群發</footer></main>;
}

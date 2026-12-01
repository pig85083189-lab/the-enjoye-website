"use client";
import { createContext,useContext,useEffect,useRef,useState,type ReactNode } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useLeaveGuard } from "@/features/treatments/LeaveGuard";
import { shouldUseLeaveGuard } from "@/lib/navigation";
const Context=createContext({count:0});
export const useConsultationUnread=()=>useContext(Context).count;
export function ConsultationNotificationProvider({children,identity}:{children:ReactNode;identity:string}){
 const [count,setCount]=useState(0),[notice,setNotice]=useState(false),[sound,setSound]=useState(false);
 const last=useRef<string|null|undefined>(undefined),seen=useRef(new Set<string>()),audio=useRef<AudioContext|null>(null),soundRef=useRef(false);
 const {requestNavigate}=useLeaveGuard();
 const pathname=usePathname(),pathRef=useRef(pathname);pathRef.current=pathname;
 useEffect(()=>{
  let alive=true,busy=false;const controller=new AbortController();
  last.current=undefined;seen.current.clear();setCount(0);setNotice(false);setSound(false);soundRef.current=false;
  const refresh=async()=>{
   if(busy||document.visibilityState!=="visible")return;busy=true;
   try{
    const r=await fetch("/api/staff/live-consultations/unread",{cache:"no-store",signal:controller.signal});
    if(!alive)return;
    if(r.status===403||r.status===401){setCount(0);setNotice(false);last.current=undefined;seen.current.clear();return}
    if(!r.ok)return;
    const d=await r.json();if(!alive||!Number.isSafeInteger(d.count)||d.count<0)return;
    const id=typeof d.latestId==="string"?d.latestId:null;
    setCount(d.count);
    if(!d.count)setNotice(false);
    if(id&&last.current!==undefined&&id!==last.current&&!seen.current.has(id)&&!pathRef.current.startsWith("/staff/live-consultations")){
     setNotice(true);
     const a=audio.current;
     if(soundRef.current&&a?.state==="running"){try{const o=a.createOscillator(),g=a.createGain();o.frequency.value=660;g.gain.setValueAtTime(0.045,a.currentTime);g.gain.exponentialRampToValueAtTime(0.001,a.currentTime+0.22);o.connect(g);g.connect(a.destination);o.start();o.stop(a.currentTime+0.23)}catch{}}
    }
    if(id){seen.current.add(id);if(seen.current.size>500){const first=seen.current.values().next().value;if(first)seen.current.delete(first)}}
    last.current=id;
   }catch{}finally{busy=false}
  };
  void refresh();const timer=window.setInterval(refresh,5000);
  window.addEventListener("online",refresh);document.addEventListener("visibilitychange",refresh);
  return()=>{alive=false;controller.abort();clearInterval(timer);window.removeEventListener("online",refresh);document.removeEventListener("visibilitychange",refresh);void audio.current?.close().catch(()=>{});audio.current=null};
 },[identity]);
 useEffect(()=>{if(pathname.startsWith("/staff/live-consultations"))setNotice(false)},[pathname]);
 const toggle=async()=>{if(soundRef.current){soundRef.current=false;setSound(false);return}try{const a=audio.current??new AudioContext();audio.current=a;await a.resume();soundRef.current=a.state==="running";setSound(soundRef.current)}catch{setSound(false)}};
 return <Context.Provider value={{count}}>{children}{notice&&count>0&&<aside role="status" className="fixed right-4 top-16 z-50 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-border bg-surface p-4 text-text shadow-lg"><div className="flex items-center justify-between gap-2"><strong>您有新的諮詢訊息</strong><button type="button" aria-label="關閉通知" onClick={()=>setNotice(false)}>×</button></div><p className="mt-2 text-sm">目前有 {count} 則未讀訊息</p><Link className="mt-3 inline-block text-sm underline" href="/staff/live-consultations" onClick={event=>{if(shouldUseLeaveGuard(pathname)){event.preventDefault();requestNavigate("/staff/live-consultations")}setNotice(false)}}>查看對話</Link></aside>}{pathname.startsWith("/staff/live-consultations")&&<div className="fixed bottom-24 right-4 z-30 min-[1200px]:bottom-4"><button type="button" aria-pressed={sound} onClick={()=>void toggle()} className="rounded-full border border-border bg-surface px-3 py-2 text-xs text-text shadow-sm">諮詢提示音：{sound?"開啟":"關閉"}</button></div>}</Context.Provider>
}

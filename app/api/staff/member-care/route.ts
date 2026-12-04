import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
export const dynamic = "force-dynamic";
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const activationReady=()=>process.env.MEMBER_CARE_AUTOMATION_ENABLED==="true" && process.env.MEMBER_CARE_ACTIVATION_READY==="true";
const kinds = ["appointment_reminder","post_treatment","next_care","birthday"];
const reply = (data:object,status=200) => NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
async function authorized(){
 const auth=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 return auth.status==="ok" && auth.membership.isActive && ["OWNER","MANAGER"].includes(auth.membership.role);
}
export async function GET(){
 if(!await authorized())return reply({error:"無操作權限"},403);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const r=await db.from("member_care_rules").select("kind,enabled,local_time,delay_hours,title,body,updated_at").eq("organization_id",org);
 if(r.error||r.data.length!==4)return reply({error:"設定讀取失敗"},503);
 return reply({rules:r.data,activationReady:activationReady()});
}
export async function PUT(req:Request){
 if(!await authorized()||req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"無操作權限"},403);
 const raw=await req.text();if(raw.length>4000)return reply({error:"格式錯誤"},400);
 let r;try{r=JSON.parse(raw)}catch{return reply({error:"格式錯誤"},400)}
 if(!r||!kinds.includes(r.kind)||typeof r.enabled!=="boolean"||(r.enabled&&!activationReady())||typeof r.title!=="string"||!r.title.trim()||r.title.length>80||typeof r.body!=="string"||!r.body.trim()||r.body.length>500||typeof r.local_time!=="string"||!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.local_time)||!Number.isInteger(r.delay_hours)||r.delay_hours<1||r.delay_hours>168||typeof r.updated_at!=="string")return reply({error:"設定無效或自動發送尚未開放"},400);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const current=await db.from("member_care_rules").select("enabled,enabled_at").eq("organization_id",org).eq("kind",r.kind).eq("updated_at",r.updated_at).maybeSingle();
 if(current.error)return reply({error:"設定讀取失敗"},503);
 if(!current.data)return reply({error:"設定已變更，請重新讀取"},409);
 if(r.enabled&&r.kind==="appointment_reminder"){
 const line=await db.from("line_automation_rules").select("enabled").eq("organization_id","org-the-enjoye").eq("automation_type","appointment_reminder");
 if(line.error||line.data.some(x=>x.enabled))return reply({error:"既有 LINE 預約提醒仍啟用，暫不開放重複提醒"},409);
 }
 const saved=await db.from("member_care_rules").update({enabled:r.enabled,enabled_at:r.enabled?(current.data.enabled?current.data.enabled_at:new Date().toISOString()):null,title:r.title.trim(),body:r.body.trim(),local_time:r.local_time,delay_hours:r.delay_hours,updated_at:new Date().toISOString()}).eq("organization_id",org).eq("kind",r.kind).eq("updated_at",r.updated_at).select("kind,enabled,local_time,delay_hours,title,body,updated_at").maybeSingle();
 if(saved.error)return reply({error:"儲存失敗"},503);
 if(!saved.data)return reply({error:"設定已變更，請重新讀取"},409);
 return reply({rule:saved.data});
}

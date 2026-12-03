import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { defaultCareSettings, type CareSettings, type CareReason } from "@/lib/precision-broadcast/care-rules";
export const dynamic="force-dynamic";
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const keys=Object.keys(defaultCareSettings) as CareReason[];
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
async function authorized(){
 const auth=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 return auth.status==="ok"&&auth.membership.isActive&&["OWNER","MANAGER"].includes(auth.membership.role);
}
export async function GET(){
 if(!await authorized())return reply({error:"無操作權限"},403);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const r=await db.from("precision_broadcast_care_settings").select("*").eq("organization_id",org).single();
 if(r.error||!r.data)return reply({error:"設定讀取失敗"},503);
 const settings={} as CareSettings;
 for(const key of keys)settings[key]={days:r.data[key+"_days"],enabled:r.data[key+"_enabled"]};
 return reply({settings});
}
export async function PUT(req:Request){
 if(!await authorized()||req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"無操作權限"},403);
 const raw=await req.text();if(raw.length>4000)return reply({error:"格式錯誤"},400);
 let settings:CareSettings;
 try{settings=JSON.parse(raw).settings}catch{return reply({error:"格式錯誤"},400)}
 if(!settings||typeof settings!=="object"||Object.keys(settings).length!==keys.length)return reply({error:"格式錯誤"},400);
 const row:Record<string,string|number|boolean>={organization_id:org,updated_at:new Date().toISOString()};
 for(const key of keys){
 const rule=settings[key];
 if(!rule||typeof rule.enabled!=="boolean"||!Number.isInteger(rule.days)||rule.days<0||rule.days>365)return reply({error:"關懷規則無效"},400);
 row[key+"_days"]=rule.days;row[key+"_enabled"]=rule.enabled;
 }
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const r=await db.from("precision_broadcast_care_settings").upsert(row,{onConflict:"organization_id"});
 if(r.error)return reply({error:"設定儲存失敗"},503);
 return reply({saved:true});
}

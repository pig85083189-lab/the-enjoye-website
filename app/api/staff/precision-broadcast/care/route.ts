import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { readConsultationCustomer } from "@/lib/live-consultation/member-profile";
import { readCareEvents } from "@/lib/precision-broadcast/care-source";
export const dynamic="force-dynamic";
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function GET(){
 const auth=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(auth.status!=="ok"||!auth.membership.isActive||!["OWNER","MANAGER"].includes(auth.membership.role))return reply({error:"無查詢權限"},403);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 try{
 const links=await db.from("member_line_customer_links").select("line_subject_hash").eq("organization_id",org).not("verified_at","is",null).limit(501);
 if(links.error||links.data.length>500)throw Error("members unavailable");
 const seen=new Set<string>();
 const members=[];
 const now=new Date().toISOString();
 for(const link of links.data){
 const identity=await readConsultationCustomer(db,org,link.line_subject_hash,true);
 if(identity.status!=="verified"||seen.has(identity.customer.id))continue;
 const c=identity.customer;
 seen.add(c.id);
 const events=await readCareEvents(db,org,c.id,c.last_visit_date??null,now,link.line_subject_hash);
 if(events.length)members.push({id:c.id,name:c.full_name||c.preferred_name||"會員",events});
 }
 return reply({members,count:members.length,scope:"已驗證綁定會員"});
 }catch{return reply({error:"關懷名單暫時無法讀取"},503)}
}

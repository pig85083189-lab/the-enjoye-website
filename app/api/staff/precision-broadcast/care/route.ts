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
 const history=await db.from("precision_broadcast_care_completions").select("customer_id,reason,source_key,completed_at,completed_by").eq("organization_id",org).order("completed_at",{ascending:false}).limit(100);
 if(history.error)throw Error("history unavailable");
 const ids=[...new Set(history.data.map(row=>row.customer_id))];
 const names=new Map<string,string>();
 if(ids.length){
 const customers=await db.from("customers").select("id,full_name").eq("organization_id",org).in("id",ids);
 if(customers.error)throw Error("customer unavailable");
 for(const customer of customers.data)names.set(customer.id,customer.full_name);
 }
 return reply({members,count:members.length,history:history.data.filter(row=>names.has(row.customer_id)).map(row=>({customerId:row.customer_id,name:names.get(row.customer_id),reason:row.reason,sourceKey:row.source_key,completedAt:row.completed_at,completedBy:row.completed_by})),scope:"已驗證綁定會員",historyLimit:100});
 }catch{return reply({error:"關懷名單暫時無法讀取"},503)}
}

export async function POST(req:Request){
 const auth=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(auth.status!=="ok"||!auth.membership.isActive||!["OWNER","MANAGER"].includes(auth.membership.role))return reply({error:"無操作權限"},403);
 if(req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"來源驗證失敗"},403);
 const raw=await req.text();
 if(raw.length>1000)return reply({error:"格式錯誤"},400);
 let id:unknown;
 try{id=JSON.parse(raw).customerId}catch{return reply({error:"格式錯誤"},400)}
 if(typeof id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return reply({error:"會員無效"},400);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 try{
 const links=await db.from("member_line_customer_links").select("line_subject_hash").eq("organization_id",org).eq("customer_id",id).not("verified_at","is",null).limit(2);
 if(links.error)throw Error("identity unavailable");
 if(links.data.length!==1)return reply({error:"會員資格無效"},404);
 const identity=await readConsultationCustomer(db,org,links.data[0].line_subject_hash,true);
 if(identity.status!=="verified"||identity.customer.id!==id)return reply({error:"會員資格無效"},404);
 const events=await readCareEvents(db,org,id,identity.customer.last_visit_date??null,new Date().toISOString(),links.data[0].line_subject_hash);
 if(!events.length)return reply({completed:true});
 const rows=events.map(e=>({organization_id:org,customer_id:id,reason:e.reason,source_key:e.sourceKey,completed_by:auth.membership.id}));
 const result=await db.from("precision_broadcast_care_completions").upsert(rows,{onConflict:"organization_id,customer_id,reason,source_key",ignoreDuplicates:true});
 if(result.error)throw Error("completion unavailable");
 return reply({completed:true});
 }catch{return reply({error:"關懷完成儲存失敗"},503)}
}

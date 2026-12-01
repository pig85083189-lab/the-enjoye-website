import { NextResponse } from "next/server";
import { CONSULTATION_ORG,staffConsultationContext,staffConversation } from "@/lib/live-consultation/server";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store"};
type Params={params:Promise<{conversationId:string}>};
const blank={profile:null,appointments:[],treatments:[],packages:[],balance:null,notice:"會員尚未完成有效的 LINE 客戶資料綁定，暫不顯示個人保養及財務紀錄"};

export async function GET(_request:Request,{params}:Params){
 const ctx=await staffConsultationContext();
 if(!ctx)return NextResponse.json({error:"NOT_AUTHORIZED"},{status:403,headers});
 const {conversationId}=await params;
 const conversation=await staffConversation(ctx,conversationId);
 if(!conversation)return NextResponse.json({error:"NOT_FOUND"},{status:404,headers});
 // Resolve only existing verified finance identity: never infer by matching display name or phone.
 const links=await ctx.db.from("member_line_customer_links")
 .select("customer_id,verified_at").eq("organization_id",CONSULTATION_ORG)
 .eq("line_subject_hash",conversation.line_subject_hash).not("verified_at","is",null).limit(3);
 if(links.error||!links.data||links.data.length!==1)
  return NextResponse.json(blank,{headers});
 const verified=links.data[0];
 // An explicit unbound or blocked record overrides an old verified_at link.
 const bindings=await ctx.db.from("line_customer_bindings")
 .select("customer_uuid,verified,status,bound_at,confirmed_at,unbound_at,blocked_at")
 .eq("line_user_id_hash",conversation.line_subject_hash).limit(51);
 if(bindings.error||!bindings.data||bindings.data.length>50)
  return NextResponse.json(blank,{headers});
 const linked=bindings.data.filter(b=>b.customer_uuid===verified.customer_id);
 const revoked=bindings.data.some(b=>b.unbound_at||b.blocked_at||["unbound","blocked"].includes(b.status||""));
 if(revoked||!linked.some(b=>b.verified===true&&b.status==="active"&&!!b.confirmed_at&&!!b.bound_at))
  return NextResponse.json(blank,{headers});
 const customer=await ctx.db.from("customers")
 .select("id,full_name,preferred_name,phone,last_visit_date")
 .eq("organization_id",CONSULTATION_ORG).eq("id",verified.customer_id).maybeSingle();
 if(customer.error||!customer.data)return NextResponse.json(blank,{headers});
 // Read-only summaries only. Do not reveal body photos or clinical notes in chat.
 const [appointments,treatments,packages]=await Promise.all([
  ctx.db.from("appointments").select("starts_at,service_name_snapshot,status")
   .eq("organization_id",CONSULTATION_ORG).eq("customer_id",verified.customer_id)
   .order("starts_at",{ascending:false}).limit(5),
  ctx.db.from("member_treatment_mirrors").select("completed_at,service_name,status")
   .eq("organization_id",CONSULTATION_ORG).eq("customer_id",verified.customer_id)
   .order("completed_at",{ascending:false}).limit(5),
  ctx.db.from("customer_packages").select("name_snapshot,session_count_snapshot,status")
   .eq("organization_id",CONSULTATION_ORG).eq("customer_id",verified.customer_id)
   .order("created_at",{ascending:false}).limit(5),
 ]);
 return NextResponse.json({
  profile:{name:customer.data.preferred_name||customer.data.full_name,phone:customer.data.phone||null,lastVisitDate:customer.data.last_visit_date},
  appointments:appointments.error?[]:appointments.data||[],
  treatments:treatments.error?[]:treatments.data||[],
  packages:packages.error?[]:packages.data||[],
  balance:null,notice:"本畫面僅顯示授權會員的唯讀摘要。儲值餘額與套票實際剩餘堂數需沿用原本授權查詢，不顯示未驗證數值。",
 },{headers});
}

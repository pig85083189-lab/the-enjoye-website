import { GET as readStoredValueBalance } from "@/app/api/staff/stored-value/balance/route";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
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
 .eq("organization_id","org-the-enjoye").eq("line_user_id_hash",conversation.line_subject_hash).limit(51);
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
  ctx.db.from("customer_packages").select("id,name_snapshot,session_count_snapshot,status,expires_at")
   .eq("organization_id",CONSULTATION_ORG).eq("customer_id",verified.customer_id)
   .order("created_at",{ascending:false}).limit(5),
 ]);
 const identity=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 const canReadFinance=identity.status==="ok"&&canCheckout(identity.membership);
 const packageRows=canReadFinance&&!packages.error?packages.data||[]:[];
 const ids=packageRows.map(p=>p.id);
 const ledger=ids.length?await ctx.db.from("package_ledger_balances").select("customer_package_id,ledger_balance").eq("organization_id",CONSULTATION_ORG).in("customer_package_id",ids):null;
 const packageSummary=packageRows.map(p=>{
  const matches=ledger&&!ledger.error?(ledger.data||[]).filter(l=>l.customer_package_id===p.id):[];
  const value=matches.length===1?matches[0].ledger_balance:null;
  return {id:p.id,name:p.name_snapshot,total:p.session_count_snapshot,status:p.status,expiresAt:p.expires_at,remaining:typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?value:null};
 });
 const balanceUrl=new URL(_request.url);
 balanceUrl.pathname="/api/staff/stored-value/balance";
 balanceUrl.search="";
 balanceUrl.searchParams.set("organizationId","org-the-enjoye");
 balanceUrl.searchParams.set("customerId",verified.customer_id);
 let balance:number|null=null;
 try{
  const response=await readStoredValueBalance(new Request(balanceUrl,{headers:_request.headers}));
  if(response.ok){const data=await response.json();if(data.status==="active"&&typeof data.balanceMinor==="number"&&Number.isSafeInteger(data.balanceMinor))balance=data.balanceMinor;}
 }catch{/* Fail closed: never substitute an estimated or zero balance. */}
 if(!await staffConversation(ctx,conversationId))return NextResponse.json({error:"NOT_FOUND"},{status:404,headers});
 return NextResponse.json({
  profile:{name:customer.data.preferred_name||customer.data.full_name,phone:customer.data.phone||null,lastVisitDate:customer.data.last_visit_date},
  appointments:appointments.error?[]:appointments.data||[],
  treatments:treatments.error?[]:treatments.data||[],
  packages:packageSummary,
  balance,notice:"本畫面僅顯示授權會員的唯讀摘要。未取得授權或無法驗證的財務資料不顯示。",
 },{headers});
}

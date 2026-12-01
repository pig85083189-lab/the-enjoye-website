import { NextResponse } from "next/server";
import { CONSULTATION_ORG, staffConsultationContext } from "@/lib/live-consultation/server";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store"};
export async function GET(request:Request,{params}:{params:Promise<{customerId:string}>}){
 const ctx=await staffConsultationContext();
 if(!ctx)return NextResponse.json({error:"NOT_AUTHORIZED"},{status:403,headers});
 const {customerId}=await params;
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(customerId))return NextResponse.json({error:"NOT_FOUND"},{status:404,headers});
 const page=Number(new URL(request.url).searchParams.get("page")||"0");
 if(!Number.isSafeInteger(page)||page<0||page>10000)return NextResponse.json({error:"INVALID_PAGE"},{status:400,headers});
 const empty=()=>NextResponse.json({consultations:[],hasMore:false},{headers});
 const links=await ctx.db.from("member_line_customer_links").select("line_subject_hash").eq("organization_id",CONSULTATION_ORG).eq("customer_id",customerId).not("verified_at","is",null).limit(3);
 if(links.error||links.data?.length!==1)return empty();
 const hash=links.data[0].line_subject_hash;
 const [reverse,bindings,customer]=await Promise.all([
 ctx.db.from("member_line_customer_links").select("customer_id").eq("organization_id",CONSULTATION_ORG).eq("line_subject_hash",hash).not("verified_at","is",null).limit(3),
 ctx.db.from("line_customer_bindings").select("customer_uuid,verified,status,bound_at,confirmed_at,unbound_at,blocked_at").eq("organization_id","org-the-enjoye").eq("line_user_id_hash",hash).limit(51),
 ctx.db.from("customers").select("id").eq("organization_id",CONSULTATION_ORG).eq("id",customerId).maybeSingle()
 ]);
 if(reverse.error||reverse.data?.length!==1||reverse.data[0].customer_id!==customerId||bindings.error||!bindings.data||bindings.data.length!==1||customer.error||!customer.data)return empty();
 const b=bindings.data[0];
 if(b.customer_uuid!==customerId||b.verified!==true||b.status!=="active"||!b.bound_at||!b.confirmed_at||b.unbound_at||b.blocked_at)return empty();
 let q=ctx.db.from("live_consultation_conversations").select("id,topic,status,created_at,last_message_at,completed_at").eq("organization_id",CONSULTATION_ORG).eq("line_subject_hash",hash).eq("status","completed").order("last_message_at",{ascending:false,nullsFirst:false}).order("id",{ascending:false}).range(page*50,page*50+50);
 if(!ctx.manager)q=q.eq("assigned_membership_id",ctx.membershipId);
 const result=await q;
 if(result.error)return NextResponse.json({error:"HISTORY_UNAVAILABLE"},{status:503,headers});
 return NextResponse.json({consultations:(result.data||[]).slice(0,50),hasMore:(result.data||[]).length>50},{headers});
}

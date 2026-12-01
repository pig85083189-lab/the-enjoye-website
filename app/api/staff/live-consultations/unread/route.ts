import { NextResponse } from "next/server";
import { CONSULTATION_ORG, staffConsultationContext } from "@/lib/live-consultation/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = {"Cache-Control":"private, no-store"};
export async function GET(){
 const ctx=await staffConsultationContext();
 if(!ctx)return NextResponse.json({error:"NOT_AUTHORIZED"},{status:403,headers});
 let query=ctx.db.from("live_consultation_conversations").select("id,staff_read_at").eq("organization_id",CONSULTATION_ORG).order("last_message_at",{ascending:false,nullsFirst:false}).limit(150);
 if(!ctx.manager)query=query.eq("assigned_membership_id",ctx.membershipId);
 const rows=await query;
 if(rows.error)return NextResponse.json({error:"UNAVAILABLE"},{status:503,headers});
 const reads=new Map((rows.data||[]).map(c=>[c.id,c.staff_read_at]));
 if(!reads.size)return NextResponse.json({count:0,latestId:null},{headers});
 const messages=await ctx.db.from("live_consultation_messages").select("id,conversation_id,created_at").eq("organization_id",CONSULTATION_ORG).eq("sender_kind","member").in("conversation_id",[...reads.keys()]).order("created_at",{ascending:false}).order("id",{ascending:false}).limit(1000);
 if(messages.error)return NextResponse.json({error:"UNAVAILABLE"},{status:503,headers});
 const unread=(messages.data||[]).filter(m=>!reads.get(m.conversation_id)||Date.parse(m.created_at)>Date.parse(reads.get(m.conversation_id)!));
 return NextResponse.json({count:unread.length,latestId:unread[0]?.id||null},{headers});
}

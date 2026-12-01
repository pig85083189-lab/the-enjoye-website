import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { processConsultationLine } from "@/lib/live-consultation/line-worker";
import { resolveConsultationLineRecipient } from "@/lib/live-consultation/line-recipient";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
export async function GET(req:NextRequest){
 const headers={"Cache-Control":"private, no-store"};
 const secret=process.env.CRON_SECRET;
 const actual=Buffer.from(req.headers.get("authorization")||"");
 const expected=Buffer.from("Bearer "+(secret||""));
 if(!secret||actual.length!==expected.length||!timingSafeEqual(actual,expected))return NextResponse.json({error:"UNAUTHORIZED"},{status:401,headers});
 if(process.env.VERCEL_ENV!=="production"||process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN!=="true"||process.env.BEAUTY_OS_CONSULTATION_LINE_ORG!=="org-the-enjoye")return NextResponse.json({status:"disabled"},{headers});
 const db=createBeautyOsFinanceClient();
 if(!db)return NextResponse.json({error:"CONFIG_REQUIRED"},{status:503,headers});
 const pending=await db.from("live_consultation_notifications").select("message_id").eq("channel","line").eq("status","pending").is("claim_token",null).gte("created_at",new Date(Date.now()-86400000).toISOString()).lte("created_at",new Date(Date.now()-45000).toISOString()).order("created_at",{ascending:true}).limit(100);
 if(pending.error)return NextResponse.json({error:"QUEUE_UNAVAILABLE"},{status:503,headers});
 const counts:Record<string,number>={};
 let attempted=0;
 for(const row of pending.data||[]){
  if(attempted>=5)break;
  const decision=await db.rpc("live_consultation_line_decision",{p_message_id:row.message_id});
  if(decision.error)continue;
  if(decision.data==="skip"){
   await db.from("live_consultation_notifications").update({status:"skipped"}).eq("message_id",row.message_id).eq("channel","line").eq("status","pending").is("claim_token",null);
   continue;
  }
  if(decision.data!=="eligible")continue;
  attempted++;
  let status:string;
  try{status=await processConsultationLine(db,row.message_id,id=>resolveConsultationLineRecipient(db,id))}catch{status="confirmation_required"}
  counts[status]=(counts[status]||0)+1;
 }
 return NextResponse.json({counts},{headers});
}

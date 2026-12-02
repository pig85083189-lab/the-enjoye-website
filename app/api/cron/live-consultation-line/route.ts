import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { processEncryptedConsultationAuto } from "@/lib/live-consultation/encrypted-line-auto-worker";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { tryGetSupabaseEnv } from "@/lib/supabase/env";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
export async function GET(req:NextRequest){
 const headers={"Cache-Control":"private, no-store"};
 const secret=process.env.CRON_SECRET;
 const actual=Buffer.from(req.headers.get("authorization")||"");
 const expected=Buffer.from("Bearer "+(secret||""));
 if(!secret||actual.length!==expected.length||!timingSafeEqual(actual,expected))return NextResponse.json({error:"UNAUTHORIZED"},{status:401,headers});
 if(process.env.VERCEL_ENV!=="production"||process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN!=="true"||process.env.BEAUTY_OS_CONSULTATION_LINE_ORG!=="org-the-enjoye"||process.env.CONSULTATION_LINE_SINGLE_TEST_ENABLED==="true")return NextResponse.json({status:"disabled"},{headers});
 const db=createBeautyOsFinanceClient();
 if(!db)return NextResponse.json({error:"CONFIG_REQUIRED"},{status:503,headers});
 const env=tryGetSupabaseEnv();
 if(!env||env.url.replace(/\/$/,"")!=="https://knccefcxncglgpmvgqlp.supabase.co")return NextResponse.json({error:"CONFIG_REQUIRED"},{status:503,headers});
 const legacy=createServiceRoleClient();
 if(!legacy)return NextResponse.json({error:"CONFIG_REQUIRED"},{status:503,headers});
 const account=await legacy.from("line_official_accounts").select("token_configured,channel_id,bot_basic_id").eq("organization_id","org-the-enjoye").maybeSingle();
 const credential=await legacy.from("line_official_account_secrets").select("channel_access_token_cipher").eq("organization_id","org-the-enjoye").maybeSingle();
 const cipher=credential.data?.channel_access_token_cipher;
 if(account.error||account.data?.token_configured!==true||String(account.data.channel_id)!=="2009219238"||account.data.bot_basic_id!=="@357gospk"||credential.error||typeof cipher!=="string"||!cipher.startsWith("v1."))return NextResponse.json({error:"CREDENTIAL_UNAVAILABLE"},{status:503,headers});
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
  try{status=await processEncryptedConsultationAuto(db,row.message_id,cipher)}catch{status="confirmation_required"}
  counts[status]=(counts[status]||0)+1;
 }
 return NextResponse.json({counts},{headers});
}

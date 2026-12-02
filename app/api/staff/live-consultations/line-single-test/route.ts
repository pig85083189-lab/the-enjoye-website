import { NextRequest, NextResponse } from "next/server";
import { staffConsultationContext, CONSULTATION_STAFF_ORG } from "@/lib/live-consultation/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { createClient } from "@/lib/supabase/server";
import { getSupabaseEnv } from "@/lib/supabase/env";
import { OWNER_READ_LINE_TOKEN_CIPHER_RPC } from "@/lib/line/line-command";
import { processEncryptedConsultationTest } from "@/lib/live-consultation/encrypted-line-test-worker";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(req:NextRequest){
 const reply=(status:string,code=200)=>NextResponse.json({status},{status:code,headers:{"Cache-Control":"private, no-store"}});
 if(process.env.VERCEL_ENV!=="production"||req.nextUrl.origin!=="https://the-enjoye-website.vercel.app"||req.headers.get("origin")!==req.nextUrl.origin)return reply("forbidden",403);
 const ctx=await staffConsultationContext();
 if(ctx?.role!=="OWNER")return reply("forbidden",403);
 if(process.env.CONSULTATION_LINE_SINGLE_TEST_ENABLED!=="true"||process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN==="true")return reply("disabled",403);
 if(!req.headers.get("content-type")?.startsWith("application/json"))return reply("invalid_request",400);
 try{
 const body=await req.json();
 if(typeof body?.messageId!=="string"||body.messageId!==process.env.CONSULTATION_LINE_SINGLE_TEST_MESSAGE_ID||body.confirm!=="SEND_ONE_TEST_NOTIFICATION")return reply("invalid_request",400);
 if(new URL(getSupabaseEnv().url).origin!=="https://knccefcxncglgpmvgqlp.supabase.co")return reply("configuration_unavailable",503);
 const db=createBeautyOsFinanceClient();if(!db)return reply("configuration_unavailable",503);
 const owner=await createClient();
 const secret=await owner.rpc(OWNER_READ_LINE_TOKEN_CIPHER_RPC,{p_organization_id:CONSULTATION_STAFF_ORG});
 const cipher=secret.data&&typeof secret.data==="object"&&"channel_access_token_cipher" in secret.data?String(secret.data.channel_access_token_cipher??""):"";
 if(secret.error||!cipher.startsWith("v1."))return reply("credential_unavailable",503);
 return reply(await processEncryptedConsultationTest(db,body.messageId,cipher));
 }catch{return reply("confirmation_required",503)}
}

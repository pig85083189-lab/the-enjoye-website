import { NextResponse } from "next/server";
import { staffConsultationContext, CONSULTATION_STAFF_ORG } from "@/lib/live-consultation/server";
import { canEncryptLineCredentials, decryptLineCredential } from "@/lib/line/line-crypto";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(){
 const headers={"Cache-Control":"private, no-store"};
 const reply=(status:string,code=200)=>NextResponse.json({status},{status:code,headers});
 const ctx=await staffConsultationContext();
 if(!ctx?.manager)return reply("forbidden",403);
 if(process.env.VERCEL_ENV!=="production")return reply("production_required",403);
 if(!canEncryptLineCredentials())return reply("key_unavailable",503);
 const org=CONSULTATION_STAFF_ORG;
 const account=await ctx.db.from("line_official_accounts").select("token_configured").eq("organization_id",org).maybeSingle();
 const secret=await ctx.db.from("line_official_account_secrets").select("channel_access_token_cipher").eq("organization_id",org).maybeSingle();
 if(account.error||secret.error||account.data?.token_configured!==true||!secret.data?.channel_access_token_cipher)return reply("credential_unavailable",503);
 const token=decryptLineCredential(secret.data.channel_access_token_cipher);
 if(!token.ok||!token.plaintext.trim())return reply("decryption_failed",503);
 try{
 const response=await fetch("https://api.line.me/v2/bot/info",{headers:{Authorization:"Bearer "+token.plaintext},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(8000)});
 if(!response.ok)return reply(response.status===401||response.status===403?"line_credential_rejected":"line_unavailable",503);
 return reply("bot_info_verified");
 }catch{return reply("line_unavailable",503)}
}

import { NextResponse } from "next/server";
import { staffConsultationContext, CONSULTATION_STAFF_ORG } from "@/lib/live-consultation/server";
import { canEncryptLineCredentials, decryptLineCredential } from "@/lib/line/line-crypto";
import { createClient } from "@/lib/supabase/server";
import { getSupabaseEnv } from "@/lib/supabase/env";
import { OWNER_READ_LINE_TOKEN_CIPHER_RPC } from "@/lib/line/line-command";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(){
 const headers={"Cache-Control":"private, no-store"};
 const reply=(status:string,code=200)=>NextResponse.json({status},{status:code,headers});
 const ctx=await staffConsultationContext();
 if(ctx?.role!=="OWNER")return reply("forbidden",403);
 if(process.env.VERCEL_ENV!=="production")return reply("production_required",403);
 if(!canEncryptLineCredentials())return reply("key_unavailable",503);
 const org=CONSULTATION_STAFF_ORG;
 const {url}=getSupabaseEnv();
 if(new URL(url).origin!=="https://knccefcxncglgpmvgqlp.supabase.co")return reply("credential_source_mismatch",503);
 const db=await createClient();
 const secret=await db.rpc(OWNER_READ_LINE_TOKEN_CIPHER_RPC,{p_organization_id:org});
 const cipher=secret.data && typeof secret.data==="object" && "channel_access_token_cipher" in secret.data ? String(secret.data.channel_access_token_cipher??"") : "";
 if(secret.error||!cipher.startsWith("v1."))return reply("credential_unavailable",503);
 const token=decryptLineCredential(cipher);
 if(!token.ok||!token.plaintext.trim())return reply("decryption_failed",503);
 try{
 const response=await fetch("https://api.line.me/v2/bot/info",{headers:{Authorization:"Bearer "+token.plaintext},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(8000)});
 if(!response.ok)return reply(response.status===401||response.status===403?"line_credential_rejected":"line_unavailable",503);
 return reply("bot_info_verified");
 }catch{return reply("line_unavailable",503)}
}

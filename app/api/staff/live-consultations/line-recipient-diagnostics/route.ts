import { NextResponse } from "next/server";
import { staffConsultationContext } from "@/lib/live-consultation/server";
import { resolveConsultationLineRecipient } from "@/lib/live-consultation/line-recipient-readonly";
import { decryptLineCredential } from "@/lib/line/line-crypto";
import { createHash } from "node:crypto";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:Request){
 const reply=(status:string,code=200)=>NextResponse.json({status},{status:code,headers:{"Cache-Control":"private, no-store"}});
 const ctx=await staffConsultationContext();
 if(ctx?.role!=="OWNER"||process.env.VERCEL_ENV!=="production")return reply("forbidden",403);
 const id=new URL(request.url).searchParams.get("messageId")??"";
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return reply("invalid_message",400);
 try{
 const recipient=await resolveConsultationLineRecipient(ctx.db,id);
 if(!recipient)return reply("recipient_not_eligible");
 const user=decryptLineCredential(recipient.recipientCipher),token=decryptLineCredential(recipient.tokenCipher);
 if(!user.ok||!token.ok||!token.plaintext.trim()||!/^U[0-9a-f]{32}$/i.test(user.plaintext))return reply("credential_invalid");
 if(createHash("sha256").update(user.plaintext).digest("hex")!==recipient.subjectHash)return reply("identity_mismatch");
 return reply("local_recipient_verified");
 }catch{return reply("verification_unavailable",503)}
}

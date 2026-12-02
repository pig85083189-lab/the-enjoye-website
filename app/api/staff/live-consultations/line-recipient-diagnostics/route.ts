import { NextResponse } from "next/server";
import { staffConsultationContext } from "@/lib/live-consultation/server";
import { diagnoseConsultationRecipient } from "@/lib/live-consultation/recipient-diagnostics-v2";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:Request){
 const reply=(status:string,code=200)=>NextResponse.json({status},{status:code,headers:{"Cache-Control":"private, no-store"}});
 const ctx=await staffConsultationContext();
 if(ctx?.role!=="OWNER"||process.env.VERCEL_ENV!=="production")return reply("forbidden",403);
 const id=new URL(request.url).searchParams.get("messageId")??"";
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return reply("invalid_message",400);
 try{
 return reply(await diagnoseConsultationRecipient(ctx.db,id));
 }catch{return reply("verification_unavailable",503)}
}

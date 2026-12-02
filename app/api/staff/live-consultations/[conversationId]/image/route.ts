import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
 CONSULTATION_ORG, CONSULTATION_BUCKET,staffConsultationContext,staffConversation,validImage,
} from "@/lib/live-consultation/server";
export const runtime="nodejs";
const headers={"Cache-Control":"private, no-store"};
type Params={params:Promise<{conversationId:string}>};
export async function POST(req:NextRequest,{params}:Params){
 const fail=(status:number,error:string)=>NextResponse.json({error},{status,headers});
 if(req.headers.get("origin")!==req.nextUrl.origin)return fail(403,"ORIGIN_DENIED");
 const ctx=await staffConsultationContext();if(!ctx)return fail(403,"NOT_AUTHORIZED");
 const {conversationId}=await params;
 const conversation=await staffConversation(ctx,conversationId);if(!conversation)return fail(404,"NOT_FOUND");
 if(Number(req.headers.get("content-length")||0)>6000000)return fail(413,"TOO_LARGE");
 let form:FormData;try{form=await req.formData()}catch{return fail(400,"INVALID_FORM")}
 const file=form.get("file"),clientMessageId=form.get("clientMessageId");
 if(!(file instanceof File)||typeof clientMessageId!=="string"||!/^[0-9a-f-]{36}$/i.test(clientMessageId))return fail(400,"INVALID_FILE");
 if(file.size>5242880||file.size<16)return fail(413,"INVALID_IMAGE_SIZE");
 const data=new Uint8Array(await file.arrayBuffer());
 if(!validImage(data,file.type))return fail(415,"INVALID_IMAGE_TYPE");
 const old=await ctx.db.from("live_consultation_messages").select("id").eq("conversation_id",conversationId)
 .eq("sender_kind","staff").eq("client_message_id",clientMessageId).maybeSingle();
 if(old.error)return fail(503,"DUPLICATE_CHECK_FAILED");
 if(old.data)return NextResponse.json({ok:true,id:old.data.id,duplicate:true},{headers});
 const ext=file.type==="image/jpeg"?"jpg":file.type==="image/png"?"png":"webp";
 const objectPath=CONSULTATION_ORG+"/"+conversationId+"/"+randomUUID()+"."+ext;
 const upload=await ctx.db.storage.from(CONSULTATION_BUCKET).upload(objectPath,data,{contentType:file.type,upsert:false});
 if(upload.error)return fail(503,"UPLOAD_FAILED");
 const secondCheck=await ctx.db.from("live_consultation_messages").select("id")
 .eq("conversation_id",conversationId).eq("sender_kind","staff").eq("client_message_id",clientMessageId).maybeSingle();
 if(secondCheck.error){await ctx.db.storage.from(CONSULTATION_BUCKET).remove([objectPath]);return fail(503,"DUPLICATE_CHECK_FAILED")}
 if(secondCheck.data){await ctx.db.storage.from(CONSULTATION_BUCKET).remove([objectPath]);return NextResponse.json({ok:true,id:secondCheck.data.id,duplicate:true},{headers})}
 const message=await ctx.db.from("live_consultation_messages").insert({
 conversation_id:conversationId,organization_id:CONSULTATION_ORG,sender_kind:"staff",sender_key:ctx.membershipId,
 client_message_id:clientMessageId,kind:"image",body:"",attachment_path:objectPath,
 }).select("id,created_at").single();
 if(message.error?.code==="23505"){
  await ctx.db.storage.from(CONSULTATION_BUCKET).remove([objectPath]);
  const duplicate=await ctx.db.from("live_consultation_messages").select("id")
   .eq("organization_id",CONSULTATION_ORG).eq("conversation_id",conversationId)
   .eq("sender_kind","staff").eq("client_message_id",clientMessageId).maybeSingle();
  if(duplicate.data)return NextResponse.json({ok:true,id:duplicate.data.id,duplicate:true},{headers});
 }
 if(message.error||!message.data)return fail(503,"MESSAGE_FAILED");
 const attachment=await ctx.db.from("live_consultation_attachments").insert({
 message_id:message.data.id,conversation_id:conversationId,object_path:objectPath,mime_type:file.type,bytes:file.size,
 });
 if(attachment.error)return fail(503,"ATTACHMENT_AUDIT_FAILED");
 await ctx.db.from("live_consultation_conversations").update({
 status:"active",last_message_at:message.data.created_at,updated_at:new Date().toISOString(),
 }).eq("id",conversationId).eq("organization_id",CONSULTATION_ORG)
  .or(`last_message_at.is.null,last_message_at.lt.${message.data.created_at}`);
 return NextResponse.json({ok:true,id:message.data.id},{headers});
}

import { NextRequest } from "next/server";
import { staffConsultationContext, staffConversation } from "@/lib/live-consultation/server";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
export async function GET(req:NextRequest,{params}:{params:Promise<{conversationId:string}>}){
 const {conversationId}=await params;
 const ctx=await staffConsultationContext();
 if(!ctx||!await staffConversation(ctx,conversationId))return new Response(null,{status:404});
 const encoder=new TextEncoder();
 let dispose=()=>{};
 const stream=new ReadableStream<Uint8Array>({
  start(controller){
   let closed=false,busy=false;
   let heartbeat:ReturnType<typeof setInterval>|undefined;
   let timeout:ReturnType<typeof setTimeout>|undefined;
   const channel=ctx.db.channel("consultation-server:"+conversationId+":"+crypto.randomUUID());
   const close=()=>{if(closed)return;closed=true;if(heartbeat)clearInterval(heartbeat);if(timeout)clearTimeout(timeout);req.signal.removeEventListener("abort",close);void ctx.db.removeChannel(channel).catch(()=>{});try{controller.close()}catch{}};
   dispose=close;
   const notify=async()=>{
    if(closed||busy)return;busy=true;
    try{
     const current=await staffConsultationContext();
     if(!current||!await staffConversation(current,conversationId)){close();return}
     if(!closed)controller.enqueue(encoder.encode("event: refresh\ndata: {}\n\n"));
    }catch{close()}finally{busy=false}
   };
   req.signal.addEventListener("abort",close,{once:true});
   if(req.signal.aborted){close();return}
   heartbeat=setInterval(()=>void notify(),15000);
   timeout=setTimeout(close,45000);
   try{
    channel.on("postgres_changes",{event:"INSERT",schema:"public",table:"live_consultation_messages",filter:"conversation_id=eq."+conversationId},()=>void notify())
    .subscribe(status=>{if(status==="SUBSCRIBED")void notify();else if(status==="CHANNEL_ERROR"||status==="TIMED_OUT"||status==="CLOSED")close()});
   }catch{close()}
  },
  cancel(){dispose()}
 });
 return new Response(stream,{headers:{"Content-Type":"text/event-stream","Cache-Control":"private, no-store, no-transform","X-Accel-Buffering":"no"}});
}

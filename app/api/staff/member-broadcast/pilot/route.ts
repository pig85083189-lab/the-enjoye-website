import { NextRequest, NextResponse } from "next/server";
import { CONSULTATION_ORG, staffConsultationContext } from "@/lib/live-consultation/server";
import { sendSingleMemberPilot } from "@/lib/member-broadcast/single-member-push";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!==req.nextUrl.origin)return reply({error:"FORBIDDEN"},403);
 const ctx=await staffConsultationContext();
 if(!ctx?.manager)return reply({error:"FORBIDDEN"},403);
 const subject=process.env.MEMBER_BROADCAST_SINGLE_TEST_SUBJECT_HASH;
 if(!subject||! /^[a-f0-9]{64}$/.test(subject))return reply({error:"PILOT_NOT_CONFIGURED"},503);
 try{
 const result=await sendSingleMemberPilot({listDevices:async(org,hash,limit)=>{
 const r=await ctx.db.from("member_broadcast_push_subscriptions").select("id,endpoint").eq("organization_id",org).eq("line_subject_hash",hash).limit(limit);
 if(r.error)throw new Error("DEVICE_QUERY_FAILED");
 return r.data??[];
 }},CONSULTATION_ORG,subject);
 return reply({status:result.status,results:result.results.map(({status,httpStatus})=>({status,httpStatus}))},result.status==="attempted"?200:409);
 }catch{return reply({error:"PILOT_UNAVAILABLE"},503);}
}

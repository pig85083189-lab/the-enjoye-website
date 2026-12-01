import { NextResponse } from "next/server";
import { CONSULTATION_ORG,staffConsultationContext } from "@/lib/live-consultation/server";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store"};
const table="live_consultation_service_hours";
const defaults={paused:false,weekly:Array(7).fill(null),holidays:[],updated_at:null};
const respond=(data:unknown,status=200)=>NextResponse.json(data,{status,headers});
const time=(v:unknown):v is string=>typeof v==="string"&&/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v);
function date(v:unknown):v is string{
 if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
 const d=new Date(v+"T00:00:00Z");return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;
}
export async function GET(){
 const ctx=await staffConsultationContext();
 if(!ctx?.manager)return respond({error:"NOT_AUTHORIZED"},403);
 const r=await ctx.db.from(table).select("paused,weekly,holidays,updated_at").eq("organization_id",CONSULTATION_ORG).maybeSingle();
 if(r.error)return respond({error:"SETTINGS_UNAVAILABLE"},503);
 return respond({settings:r.data||defaults,configured:!!r.data});
}
export async function PUT(request:Request){
 const ctx=await staffConsultationContext();
 if(!ctx?.manager)return respond({error:"NOT_AUTHORIZED"},403);
 const origin=request.headers.get("origin");
 if(!origin||origin!==new URL(request.url).origin)return respond({error:"INVALID_ORIGIN"},403);
 let v:any;
 try{const raw=await request.text();if(raw.length>20000)return respond({error:"INVALID_SETTINGS"},400);v=JSON.parse(raw)}catch{return respond({error:"INVALID_SETTINGS"},400)}
 if(!v||typeof v.paused!=="boolean"||!Array.isArray(v.weekly)||v.weekly.length!==7||!Array.isArray(v.holidays)||v.holidays.length>366)return respond({error:"INVALID_SETTINGS"},400);
 if(!v.weekly.every((d:any)=>d===null||(d&&time(d.start)&&time(d.end)&&d.start<d.end))||!v.holidays.every(date))return respond({error:"INVALID_SETTINGS"},400);
 const weekly=v.weekly.map((d:any)=>d===null?null:{start:d.start,end:d.end});
 const holidays=[...new Set<string>(v.holidays)].sort();
 const r=await ctx.db.from(table).upsert({organization_id:CONSULTATION_ORG,paused:v.paused,weekly,holidays,updated_at:new Date().toISOString()},{onConflict:"organization_id"}).select("paused,weekly,holidays,updated_at").single();
 if(r.error)return respond({error:"SAVE_FAILED"},503);
 return respond({settings:r.data,configured:true});
}

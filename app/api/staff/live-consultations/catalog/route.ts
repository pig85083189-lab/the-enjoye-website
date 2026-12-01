import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { CONSULTATION_ORG, staffConsultationContext } from "@/lib/live-consultation/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "private, no-store" };
export async function GET() {
  const ctx = await staffConsultationContext();
  if (!ctx) return NextResponse.json({error:"NOT_AUTHORIZED"},{status:403,headers:noStore});
  const bookingUrl=process.env.COURSE_CMS_BOOKING_SUPABASE_URL;
  const bookingKey=process.env.COURSE_CMS_BOOKING_SUPABASE_SERVICE_ROLE_KEY;
  if(bookingUrl!=="https://knccefcxncglgpmvgqlp.supabase.co"||!bookingKey)
    return NextResponse.json({error:"BOOKING_READ_CONFIGURATION_REQUIRED"},{status:503,headers:noStore});
  const booking=createClient(bookingUrl,bookingKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const [published,care]=await Promise.all([
    ctx.db.from("course_cms_publications").select("slug,service_id,title,cover_url").eq("organization_id",CONSULTATION_ORG).not("published_at","is",null).limit(100),
    ctx.db.from("care_article_publications").select("slug,title,cover_url").eq("organization_id",CONSULTATION_ORG).not("published_at","is",null).limit(100),
  ]);
  if(published.error||care.error)return NextResponse.json({error:"CONTENT_UNAVAILABLE"},{status:503,headers:noStore});
  const ids=[...new Set((published.data||[]).map(c=>c.service_id).filter((id):id is string=>typeof id==="string"&&/^[0-9a-f-]{36}$/i.test(id)))];
  let services:Array<{id:string;name:string;price_minor:number;duration_minutes:number}>=[];
  if(ids.length){
    const result=await booking.from("services").select("id,name,price_minor,duration_minutes")
      .eq("organization_id","f59c48df-68d1-4718-822c-f03e21aa5d9d").eq("is_active",true).in("id",ids);
    if(result.error)return NextResponse.json({error:"BOOKING_CATALOG_UNAVAILABLE"},{status:503,headers:noStore});
    services=(result.data||[]).map(s=>({id:s.id,name:s.name,price_minor:Number(s.price_minor),duration_minutes:s.duration_minutes}));
  }
  const byId=new Map(services.map(s=>[s.id,s]));
  return NextResponse.json({
    courses:(published.data||[]).flatMap(p=>{
      const service=byId.get(p.service_id);if(!service)return [];
      return [{
        slug:p.slug,title:p.title,coverUrl:p.cover_url||null,
        priceMinor:Number(service.price_minor),durationMinutes:service.duration_minutes,
      }];
    }),
    articles:(care.data||[]).map(p=>({slug:p.slug,title:p.title,coverUrl:p.cover_url||null})),
  },{headers:noStore});
}

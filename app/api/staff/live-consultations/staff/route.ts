import {NextResponse} from "next/server";
import {staffConsultationContext} from "@/lib/live-consultation/server";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(){
 const ctx=await staffConsultationContext();
 if(!ctx||!ctx.manager)return NextResponse.json({error:"FORBIDDEN"},{status:403});
 const result=await ctx.db.from("staff_auth_memberships")
 .select("id,display_name,role").eq("organization_id","org-the-enjoye")
 .eq("is_active",true).in("role",["OWNER","MANAGER","STAFF"]).order("display_name");
 if(result.error)return NextResponse.json({error:"UNAVAILABLE"},{status:503});
 return NextResponse.json({staff:result.data||[]},{headers:{"Cache-Control":"private, no-store"}});
}

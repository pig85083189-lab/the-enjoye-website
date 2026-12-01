import {NextRequest,NextResponse} from "next/server";
import {CONSULTATION_ORG,staffConsultationContext} from "@/lib/live-consultation/server";
export const runtime="nodejs";export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store"};
export async function GET(){
 const ctx=await staffConsultationContext();
 if(!ctx)return NextResponse.json({error:"FORBIDDEN"},{status:403,headers});
 const result=await ctx.db.from("live_consultation_templates")
 .select("id,title,body").eq("organization_id",CONSULTATION_ORG).order("created_at",{ascending:true}).limit(100);
 if(result.error)return NextResponse.json({error:"UNAVAILABLE"},{status:503,headers});
 return NextResponse.json({templates:result.data||[]},{headers});
}
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!==req.nextUrl.origin)return NextResponse.json({error:"ORIGIN_DENIED"},{status:403});
 const ctx=await staffConsultationContext();
 if(!ctx||!ctx.manager)return NextResponse.json({error:"FORBIDDEN"},{status:403});
 if(Number(req.headers.get("content-length")||0)>4000)return NextResponse.json({error:"TOO_LARGE"},{status:413});
 let body:any;try{body=await req.json()}catch{return NextResponse.json({error:"INVALID_JSON"},{status:400})}
 if(typeof body?.title!=="string"||!body.title.trim()||body.title.length>100||typeof body.body!=="string"||!body.body.trim()||body.body.length>2000)return NextResponse.json({error:"INVALID_TEMPLATE"},{status:400});
 const result=await ctx.db.from("live_consultation_templates").insert({
 organization_id:CONSULTATION_ORG,title:body.title.trim(),body:body.body.trim(),created_by_membership_id:ctx.membershipId,
 }).select("id,title,body").single();
 if(result.error)return NextResponse.json({error:"SAVE_FAILED"},{status:503});
 return NextResponse.json({template:result.data},{headers});
}

import {NextResponse} from "next/server";
import {getAuthenticatedStaffMembership} from "@/lib/staff-auth/server";
import {createServiceRoleClient} from "@/lib/supabase/admin";
export const dynamic="force-dynamic";
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function handle(request:Request,write:boolean){
 const auth=await getAuthenticatedStaffMembership();
 if(auth.status!=="ok")return reply({error:"UNAUTHORIZED"},401);
 const m=auth.membership;
 if(!["OWNER","MANAGER","ADMIN"].includes(m.role))return reply({error:"MANAGER_REQUIRED"},403);
 if(write&&(request.headers.get("origin")!==new URL(request.url).origin||!request.headers.get("content-type")?.startsWith("application/json")))return reply({error:"ORIGIN_DENIED"},403);
 const db=createServiceRoleClient();if(!db)return reply({error:"DATABASE_UNAVAILABLE"},503);
 const org=await db.from("organizations").select("id").eq("app_id",m.organizationId).maybeSingle();
 if(org.error||!org.data)return reply({error:"ORG_UNAVAILABLE"},503);
 if(!write){
 const rows=await db.from("booking_addons").select("id,name,description,image_url,price_twd,duration_minutes,is_active,online_enabled,sort_order,all_services").eq("organization_id",org.data.id).order("sort_order").limit(501);
 if(rows.error||!rows.data||rows.data.length>500)return reply({error:"READ_FAILED"},503);
 return reply({addons:rows.data});
 }
 let b;try{const raw=await request.text();if(raw.length>8192)return reply({error:"TOO_LARGE"},400);b=JSON.parse(raw)}catch{return reply({error:"INVALID_BODY"},400)}
 if(!b||typeof b!=="object"||typeof b.name!=="string"||!b.name.trim()||b.name.trim().length>120||typeof b.description!=="string"||b.description.length>2000||!Number.isInteger(b.price_twd)||b.price_twd<0||b.price_twd>1000000||!Number.isInteger(b.duration_minutes)||b.duration_minutes<0||b.duration_minutes>240||typeof b.is_active!=="boolean"||(b.id!==undefined&&(typeof b.id!=="string"||!uuid.test(b.id))))return reply({error:"INVALID_ADDON"},400);
 if(b.image_url!=null&&b.image_url!==""&&(typeof b.image_url!=="string"||!b.image_url.startsWith("https://knccefcxncglgpmvgqlp.supabase.co/storage/v1/object/public/booking-addon-images/"+org.data.id+"/")||!/[a-f0-9-]{36}\.(jpg|png|webp)$/.test(b.image_url)))return reply({error:"INVALID_IMAGE"},400);
 if(b.online_enabled!==undefined&&typeof b.online_enabled!=="boolean")return reply({error:"INVALID_ONLINE_SETTING"},400);
 const row={name:b.name.trim(),description:b.description,image_url:b.image_url||null,price_twd:b.price_twd,duration_minutes:b.duration_minutes,is_active:b.is_active,online_enabled:b.is_active&&b.online_enabled===true};
 const result=b.id?await db.from("booking_addons").update(row).eq("organization_id",org.data.id).eq("id",b.id).select("id").maybeSingle():await db.from("booking_addons").insert({...row,organization_id:org.data.id}).select("id").single();
 if(result.error||!result.data)return reply({error:"SAVE_FAILED"},409);
 return reply({ok:true,id:result.data.id});
}
export async function GET(request:Request){return handle(request,false)}
export async function POST(request:Request){return handle(request,true)}

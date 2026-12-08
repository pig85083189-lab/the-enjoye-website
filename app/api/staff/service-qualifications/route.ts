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
 if(write&&(request.headers.get("origin")!==new URL(request.url).origin||!request.headers.get("content-type")?.startsWith("application/json")))return reply({error:"ORIGIN_OR_TYPE_DENIED"},403);
 let body:Record<string,unknown>;
 try{body=write?await request.json():Object.fromEntries(new URL(request.url).searchParams)}catch{return reply({error:"INVALID_BODY"},400)}
 if(!body||typeof body!=="object")return reply({error:"INVALID_BODY"},400);
 const {locationId,staffId,serviceIds}=body;
 if(typeof locationId!=="string"||!m.locationIds.includes(locationId)||typeof staffId!=="string"||!/^[a-zA-Z0-9_-]{1,128}$/.test(staffId))return reply({error:"INVALID_SCOPE"},403);
 const db=createServiceRoleClient();
 if(!db)return reply({error:"DATABASE_UNAVAILABLE"},503);
 const org=await db.from("organizations").select("id").eq("app_id",m.organizationId).maybeSingle();
 if(org.error||!org.data)return reply({error:"ORG_UNAVAILABLE"},503);
 const staff=await db.from("staff_auth_memberships").select("id").eq("organization_id",m.organizationId).eq("user_id",staffId).eq("is_active",true).maybeSingle();
 if(staff.error||!staff.data)return reply({error:"STAFF_UNAVAILABLE"},404);
 const loc=await db.from("staff_auth_membership_locations").select("membership_id").eq("membership_id",staff.data.id).eq("location_id",locationId).maybeSingle();
 if(loc.error||!loc.data)return reply({error:"STAFF_NOT_IN_LOCATION"},403);
 if(write){
  if(!Array.isArray(serviceIds)||serviceIds.length>500||serviceIds.some(x=>typeof x!=="string"||!uuid.test(x)))return reply({error:"INVALID_SERVICES"},400);
  const saved=await db.rpc("booking_staff_service_replace_v1",{p_org:org.data.id,p_location:locationId,p_staff:staffId,p_services:serviceIds});
  if(saved.error)return reply({error:"SAVE_FAILED"},409);
  return reply({ok:true});
 }
 const [services,selected]=await Promise.all([db.from("services").select("id,name,category").eq("organization_id",org.data.id).eq("is_active",true).order("name").limit(501),db.from("booking_staff_service_qualifications").select("service_id").eq("organization_id",org.data.id).eq("location_id",locationId).eq("staff_id",staffId).limit(501)]);
 if(services.error||selected.error||!services.data||!selected.data||services.data.length>500||selected.data.length>500)return reply({error:"READ_FAILED"},503);
 return reply({services:services.data,serviceIds:selected.data.map(x=>x.service_id)});
}
export async function GET(request:Request){return handle(request,false)}
export async function POST(request:Request){return handle(request,true)}

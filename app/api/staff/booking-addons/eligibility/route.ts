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
 let b;try{if(write){const raw=await request.text();if(raw.length>65536)return reply({error:"TOO_LARGE"},400);b=JSON.parse(raw)}else b=Object.fromEntries(new URL(request.url).searchParams)}catch{return reply({error:"INVALID_BODY"},400)}
 if(!b||typeof b.id!=="string"||!uuid.test(b.id))return reply({error:"INVALID_ID"},400);
 const db=createServiceRoleClient();if(!db)return reply({error:"DATABASE_UNAVAILABLE"},503);
 const org=await db.from("organizations").select("id").eq("app_id",m.organizationId).maybeSingle();
 if(org.error||!org.data)return reply({error:"ORG_UNAVAILABLE"},503);
 const oid=org.data.id;
 const addon=await db.from("booking_addons").select("id,all_services").eq("organization_id",oid).eq("id",b.id).maybeSingle();
 if(addon.error||!addon.data)return reply({error:"ADDON_UNAVAILABLE"},404);
 const [services,members,selected,assigned]=await Promise.all([
 db.from("services").select("id,name").eq("organization_id",oid).eq("is_active",true).order("name").limit(501),
 db.from("staff_auth_memberships").select("id,user_id,display_name").eq("organization_id",m.organizationId).eq("is_active",true).in("role",["OWNER","STAFF"]).limit(501),
 db.from("booking_addon_services").select("service_id").eq("organization_id",oid).eq("addon_id",b.id).limit(501),
 db.from("booking_addon_staff").select("location_id,staff_id").eq("organization_id",oid).eq("addon_id",b.id).limit(501)]);
 if(services.error||members.error||selected.error||assigned.error||!services.data||!members.data||!selected.data||!assigned.data||[services.data,members.data,selected.data,assigned.data].some(x=>x.length>500))return reply({error:"READ_FAILED"},503);
 const locations=members.data.length?await db.from("staff_auth_membership_locations").select("membership_id,location_id").in("membership_id",members.data.map(x=>x.id)).limit(501):{data:[],error:null};
 if(locations.error||!locations.data||locations.data.length>500)return reply({error:"READ_FAILED"},503);
 const staff=locations.data.flatMap(l=>{const person=members.data.find(x=>x.id===l.membership_id);return person&&m.locationIds.includes(l.location_id)?[{location_id:l.location_id,staff_id:person.user_id,name:person.display_name}]:[]});
 // Eligibility is organization-wide; only a manager covering all current assignments may replace it.
 if(assigned.data.some(x=>!m.locationIds.includes(x.location_id))||locations.data.some(x=>!m.locationIds.includes(x.location_id)))return reply({error:"FULL_LOCATION_SCOPE_REQUIRED"},403);
 if(!write)return reply({services:services.data,staff,all_services:addon.data.all_services,serviceIds:selected.data.map(x=>x.service_id),assigned:assigned.data});
 if(typeof b.all_services!=="boolean"||!Array.isArray(b.serviceIds)||b.serviceIds.length>500||b.serviceIds.some((x:unknown)=>typeof x!=="string"||!uuid.test(x))||!Array.isArray(b.assigned)||b.assigned.length>500||b.assigned.some((x:any)=>!x||!staff.some(s=>s.staff_id===x.staff_id&&s.location_id===x.location_id)))return reply({error:"INVALID_ELIGIBILITY"},400);
 const saved=await db.rpc("booking_addon_replace_eligibility",{p_org:oid,p_addon:b.id,p_all:b.all_services,p_services:b.serviceIds,p_staff:b.assigned.map((x:any)=>({staff_id:x.staff_id,location_id:x.location_id}))});
 return saved.error?reply({error:"SAVE_FAILED"},409):reply({ok:true});
}
export async function GET(request:Request){return handle(request,false)}
export async function POST(request:Request){return handle(request,true)}

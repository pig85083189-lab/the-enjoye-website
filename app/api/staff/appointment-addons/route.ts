import {NextResponse} from "next/server";
import {getAuthenticatedStaffMembership} from "@/lib/staff-auth/server";
import {createServiceRoleClient} from "@/lib/supabase/admin";
export const dynamic="force-dynamic";
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export async function GET(request:Request){
 const auth=await getAuthenticatedStaffMembership();if(auth.status!=="ok")return reply({error:"UNAUTHORIZED"},401);
 const m=auth.membership,id=new URL(request.url).searchParams.get("appointmentId")||"";
 if(!/^[a-zA-Z0-9_-]{1,128}$/.test(id))return reply({error:"INVALID_ID"},400);
 const db=createServiceRoleClient();if(!db)return reply({error:"DATABASE_UNAVAILABLE"},503);
 const org=await db.from("organizations").select("id").eq("app_id",m.organizationId).maybeSingle();
 if(org.error||!org.data)return reply({error:"ORG_UNAVAILABLE"},503);
 const field=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)?"id":"app_id";
 const a=await db.from("appointments").select("id,location_id,staff_id").eq("organization_id",org.data.id).eq(field,id).maybeSingle();
 if(a.error||!a.data)return reply({error:"APPOINTMENT_UNAVAILABLE"},404);
 const loc=await db.from("locations").select("app_id").eq("organization_id",org.data.id).eq("id",a.data.location_id).maybeSingle();
 if(loc.error||!loc.data||!m.locationIds.includes(loc.data.app_id))return reply({error:"SCOPE_DENIED"},403);
 if(!["OWNER","MANAGER","ADMIN"].includes(m.role)&&a.data.staff_id!==m.userId)return reply({error:"SCOPE_DENIED"},403);
 const rows=await db.from("booking_appointment_addons").select("addon_id,name_snapshot,price_twd,duration_minutes").eq("appointment_id",a.data.id).limit(21);
 if(rows.error||!rows.data||rows.data.length>20)return reply({error:"ADDONS_UNAVAILABLE"},503);
 const services=await db.from("booking_appointment_services")
  .select("service_id,name_snapshot,price_minor,duration_minutes")
  .eq("appointment_id",a.data.id).order("position").limit(13);
 if(services.error&&services.error.code!=="PGRST205"&&services.error.code!=="42P01")
  return reply({error:"SERVICES_UNAVAILABLE"},503);
 if((services.data?.length??0)>12)return reply({error:"SERVICES_UNAVAILABLE"},503);
 return reply({addons:rows.data,services:services.data??[]});
}

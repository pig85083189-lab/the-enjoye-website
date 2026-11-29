import {NextResponse} from "next/server";
import {getAuthenticatedStaffMembership} from "@/lib/staff-auth/server";
import {createServiceRoleClient} from "@/lib/supabase/admin";
export const dynamic="force-dynamic";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const phase2=process.env.ONSITE_SERVICE_ADJUSTMENT_PHASE2_ENABLED==="true";
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
async function handle(request:Request,write:boolean){
 if(process.env.ONSITE_SERVICE_ADJUSTMENT_ENABLED!=="true")return reply({error:"FEATURE_DISABLED"},404);
 const auth=await getAuthenticatedStaffMembership();if(auth.status!=="ok")return reply({error:"UNAUTHORIZED"},401);
 const m=auth.membership;
 if(write&&(request.headers.get("origin")!==new URL(request.url).origin||!request.headers.get("content-type")?.startsWith("application/json")))return reply({error:"ORIGIN_DENIED"},403);
 let b:any;try{if(write){const raw=await request.text();if(raw.length>8192)return reply({error:"TOO_LARGE"},400);b=JSON.parse(raw)}else b=Object.fromEntries(new URL(request.url).searchParams)}catch{return reply({error:"INVALID_BODY"},400)}
 if(!b||typeof b.appointmentId!=="string"||!/^[a-zA-Z0-9_-]{1,128}$/.test(b.appointmentId))return reply({error:"INVALID_ID"},400);
 const db=createServiceRoleClient();if(!db)return reply({error:"DATABASE_UNAVAILABLE"},503);
 const org=await db.from("organizations").select("id").eq("app_id",m.organizationId).maybeSingle();
 if(org.error||!org.data)return reply({error:"ORG_UNAVAILABLE"},503);
 const oid=org.data.id;
 const a=await db.from("appointments").select("id,location_id,staff_id,service_id,status,updated_at,duration_minutes,starts_at,ends_at").eq("organization_id",oid).eq(uuid.test(b.appointmentId)?"id":"app_id",b.appointmentId).maybeSingle();
 if(a.error||!a.data)return reply({error:"APPOINTMENT_UNAVAILABLE"},404);
 const ap=a.data;
 const loc=await db.from("locations").select("app_id").eq("organization_id",oid).eq("id",ap.location_id).eq("is_active",true).maybeSingle();
 if(loc.error||!loc.data||!m.locationIds.includes(loc.data.app_id)||(!["OWNER","MANAGER","ADMIN"].includes(m.role)&&!(m.role==="STAFF"&&ap.staff_id===m.userId)))return reply({error:"SCOPE_DENIED"},403);
 if(write){
 if(typeof b.serviceId!=="string"||!uuid.test(b.serviceId)||typeof b.requestId!=="string"||!uuid.test(b.requestId)||typeof b.version!=="string"||b.version.length>64||!Number.isFinite(Date.parse(b.version))||!Array.isArray(b.addonIds)||b.addonIds.length>20||b.addonIds.some((x:unknown)=>typeof x!=="string"||!uuid.test(x))||new Set(b.addonIds.map((x:string)=>x.toLowerCase())).size!==b.addonIds.length||typeof b.reason!=="string"||b.reason.length>500)return reply({error:"INVALID_INPUT"},400);
 if(!phase2&&b.serviceId!==ap.service_id&&!["BOOKED","CONFIRMED","ARRIVED"].includes(ap.status))return reply({error:"SERVICE_ALREADY_STARTED"},409);
 const r=await db.rpc("booking_adjust_before_service",{p_org:oid,p_appointment:ap.id,p_actor:m.userId,p_version:b.version,p_request:b.requestId,p_service:b.serviceId,p_addons:b.addonIds,p_reason:b.reason});
 if(r.error){const allowed=["STALE_OR_LOCKED","SERVICE_ALREADY_STARTED","CHECKOUT_ALREADY_OPEN","SERVICE_UNAVAILABLE","ADDON_UNAVAILABLE","STAFF_TIME_CONFLICT","STAFF_SCHEDULE_CONFLICT","INVALID_DURATION","REQUEST_REUSED","FORBIDDEN"];return reply({error:allowed.includes(r.error.message)?r.error.message:r.error.code==="23P01"?"STAFF_TIME_CONFLICT":"ADJUSTMENT_FAILED"},409)}
 return reply({ok:true,adjustment:r.data});
 }
 const [q,services,addons,assigned,eligible,current,history,drafts,treatments]=await Promise.all([
 db.from("booking_staff_service_qualifications").select("service_id").eq("organization_id",oid).eq("location_id",loc.data.app_id).eq("staff_id",ap.staff_id).limit(501),
 db.from("services").select("id,name,duration_minutes,price_minor,service_type").eq("organization_id",oid).eq("is_active",true).limit(501),
 db.from("booking_addons").select("id,name,price_twd,duration_minutes,all_services").eq("organization_id",oid).eq("is_active",true).limit(501),
 db.from("booking_addon_staff").select("addon_id").eq("organization_id",oid).eq("location_id",loc.data.app_id).eq("staff_id",ap.staff_id).limit(501),
 db.from("booking_addon_services").select("addon_id,service_id").eq("organization_id",oid).limit(501),
 db.from("booking_appointment_addons").select("addon_id,name_snapshot,price_twd,duration_minutes").eq("appointment_id",ap.id).limit(21),
 db.from("booking_service_adjustment_history").select("before_snapshot").eq("appointment_id",ap.id).eq("organization_id",oid).order("created_at",{ascending:true}).limit(1),
 db.from("checkout_drafts").select("id").eq("appointment_id",ap.id).limit(1),
 db.from("treatments").select("id,organization_id,service_id,template_type,status,completed_at,assessment,body_markers,operations,products,follow_up,skipped_steps,suggested_tracking_areas,selected_quick_phrases,photo_meta,note_manually_edited,quick_record_applied_at,professional_note,client_feeling,body_map_note,discomfort_note").eq("appointment_id",ap.id).limit(2)]);
 if([q,services,addons,assigned,eligible,current,history,drafts,treatments].some(r=>r.error||!r.data||r.data.length>500)||current.data!.length>20)return reply({error:"READ_FAILED"},503);
 const rows=treatments.data!;
 const t=rows[0];
 const oldType=services.data!.find(s=>s.id===ap.service_id)?.service_type;
 const pristine=rows.length===1&&t.organization_id===oid&&t.service_id===ap.service_id&&t.status==="DRAFT"&&t.completed_at===null&&t.template_type===oldType&&t.note_manually_edited===false&&t.quick_record_applied_at===null&&[t.assessment,t.follow_up].every(x=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===0)&&[t.body_markers,t.operations,t.products,t.skipped_steps,t.suggested_tracking_areas,t.selected_quick_phrases,t.photo_meta].every(x=>Array.isArray(x)&&x.length===0)&&[t.professional_note,t.client_feeling,t.body_map_note,t.discomfort_note].every(x=>x===null||typeof x==="string"&&!x.trim());
 const early=["BOOKED","CONFIRMED","ARRIVED"].includes(ap.status);
 const mainEditable=!drafts.data!.length&&((early&&!rows.length)||(phase2&&(early||ap.status==="IN_SERVICE")&&(!rows.length||pristine)));
 return reply({appointment:ap,editable:["BOOKED","CONFIRMED","ARRIVED","IN_SERVICE","COMPLETED"].includes(ap.status)&&!drafts.data!.length,mainEditable,services:services.data!.filter(s=>q.data!.some(x=>x.service_id===s.id)&&(!rows.length||!phase2||s.id===ap.service_id||s.service_type===oldType)),addons:addons.data!.filter(a=>assigned.data!.some(x=>x.addon_id===a.id)).map(a=>({...a,serviceIds:eligible.data!.filter(x=>x.addon_id===a.id).map(x=>x.service_id)})),current:current.data,original:history.data![0]?.before_snapshot??null});
}
export async function GET(request:Request){return handle(request,false)}
export async function POST(request:Request){return handle(request,true)}

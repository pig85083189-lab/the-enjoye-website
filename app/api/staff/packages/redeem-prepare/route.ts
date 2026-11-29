import { createServiceRoleClient } from "@/lib/supabase/admin";
import { NextResponse } from "next/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { getAuthenticatedStaffMembership, getServerStaffAuthUser } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const fail = (status:number,error:string)=>NextResponse.json({error},{status,headers});
const valid=(v:unknown):v is string=>typeof v==="string" && v.length>0 && v.length<=128 && /^[a-zA-Z0-9:_-]+$/.test(v);

export async function POST(request:Request) {
  if(request.headers.get("origin")!==new URL(request.url).origin)return fail(403,"無效請求來源");
  if(!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))return fail(415,"請使用 JSON");
  if(process.env.BEAUTY_OS_PACKAGE_REDEMPTION_ENABLED!=="1")return fail(503,"正式套票核銷尚未開放");
  let body:Record<string,unknown>;
  try {const value:unknown=await request.json();if(!value||typeof value!=="object"||Array.isArray(value))return fail(400,"資料格式不正確");body=value as Record<string,unknown>;}
  catch{return fail(400,"資料格式不正確");}
  const allowed=["organizationId","locationId","customerId","customerPackageAppId","serviceAppId","checkoutAppId"];
  if(Object.keys(body).some(k=>!allowed.includes(k)&&!["appointmentAppId","addonPayments"].includes(k))||allowed.some(k=>!valid(body[k])) ||
     !/^redemption:[a-zA-Z0-9_-]{12,90}$/.test(body.checkoutAppId as string))return fail(400,"核銷資料不完整");
  const organizationId=body.organizationId as string;
  const identity=await getAuthenticatedStaffMembership({organizationId});
  if(identity.status==="unauthenticated")return fail(401,"請先登入");
  if(identity.status!=="ok"||!canCheckout(identity.membership)||!["OWNER","MANAGER","STAFF"].includes(identity.membership.role))return fail(403,"沒有套票核銷權限");
  const actor=await getServerStaffAuthUser();
  if(!actor||actor.id!==identity.membership.authUserId)return fail(403,"沒有結帳權限");
  const db=createBeautyOsFinanceClient();
  if(!db)return fail(503,"財務資料庫未設定");
  const {data:orgs,error:orgError}=await db.from("organizations").select("id").eq("app_id",organizationId).limit(2);
  if(orgError||orgs?.length!==1)return fail(404,"找不到店家");
  const orgDbId=orgs[0]!.id;
  const [{data:locs,error:locError},{data:services,error:serviceError},{data:packages,error:packageError},
    {data:customers,error:customerError}]=await Promise.all([
    db.from("locations").select("id").eq("organization_id",orgDbId).eq("app_id",body.locationId).limit(2),
    db.from("services").select("id").eq("organization_id",orgDbId).eq("app_id",body.serviceAppId).eq("is_active",true).limit(2),
    db.from("customer_packages").select("id,customer_id").eq("organization_id",orgDbId).eq("app_id",body.customerPackageAppId).eq("status","ACTIVE").limit(2),
    db.from("customers").select("id").eq("organization_id",orgDbId).eq("app_id",body.customerId).limit(2),
  ]);
  if(locError||serviceError||packageError||customerError)return fail(503,"無法驗證核銷資料");
  if(locs?.length!==1||services?.length!==1||packages?.length!==1)return fail(409,"套票或指定療程無效");
  let customerDbId=customers?.length===1?customers[0]!.id:null;
  if(!customerDbId&&typeof body.customerId==="string"){
    const {data:links,error:linkError}=await db.from("booking_source_customer_links")
      .select("finance_booking_customer_id").eq("organization_id",orgDbId)
      .eq("source_customer_key",body.customerId).eq("status","ACTIVE").limit(2);
    if(linkError)return fail(503,"顧客身分對應無法確認");
    if(links?.length===1)customerDbId=links[0]!.finance_booking_customer_id;
  }
  if(!customerDbId||packages[0]!.customer_id!==customerDbId)return fail(409,"套票與顧客不符");
  let addonArgs: Record<string,unknown> | null=null;
  if(body.addonPayments!==undefined){
    if(process.env.BOOKING_ADDON_PACKAGE_ENABLED!=="true")return fail(503,"套票加購付款尚未開放");
    if(!valid(body.appointmentAppId)||!Array.isArray(body.addonPayments)||body.addonPayments.length<1||body.addonPayments.length>10)return fail(400,"加購付款資料無效");
    const booking=createServiceRoleClient();
    if(!booking)return fail(503,"預約資料庫未設定");
    const {data:apt,error:aptError}=await booking.from("appointments").select("id,organization_id,location_id,customer_id,service_id,status").eq("app_id",body.appointmentAppId).limit(2);
    if(aptError||apt?.length!==1||["CANCELLED","NO_SHOW","DRAFT"].includes(apt[0]!.status))return fail(409,"預約無效");
    const a=apt[0]!;
    const [org,loc,svc,link,addons]=await Promise.all([
      booking.from("organizations").select("app_id").eq("id",a.organization_id).single(),
      booking.from("locations").select("app_id").eq("id",a.location_id).single(),
      booking.from("services").select("app_id").eq("id",a.service_id).single(),
      db.from("booking_source_customer_links").select("finance_booking_customer_id").eq("organization_id",orgDbId).eq("source_customer_key",a.customer_id).eq("status","ACTIVE").is("revoked_at",null).limit(2),
      booking.from("booking_appointment_addons").select("addon_id,name_snapshot,price_twd").eq("appointment_id",a.id).limit(21),
    ]);
    if([org,loc,svc,link,addons].some(x=>x.error)||org.data?.app_id!==organizationId||loc.data?.app_id!==body.locationId||svc.data?.app_id!==body.serviceAppId||link.data?.length!==1||link.data[0]?.finance_booking_customer_id!==customerDbId||!addons.data?.length||addons.data.length>20)return fail(409,"預約加購身分或明細不符");
    addonArgs={p_addons:addons.data.map(x=>({id:x.addon_id,name:x.name_snapshot,price:x.price_twd})),p_payments:body.addonPayments};
  }
  const {data,error}=await db.rpc(addonArgs?"finance_prepare_package_addon_checkout":"finance_prepare_package_redemption_checkout",{
    p_actor_auth_user_id:actor.id,p_checkout_app_id:body.checkoutAppId,
    p_organization_app_id:organizationId,p_location_app_id:body.locationId,
    p_finance_customer_id:customerDbId,p_customer_package_id:packages[0]!.id,
    p_service_id:services[0]!.id,
    ...(addonArgs??{}),
  });
  if(error){console.error("[package-redemption] prepare rejected",{code:error.code});return fail(error.code==="PGRST202"?503:409,"核銷結帳單無法建立，請稍後重試");}
  return NextResponse.json({draft:data},{headers});
}

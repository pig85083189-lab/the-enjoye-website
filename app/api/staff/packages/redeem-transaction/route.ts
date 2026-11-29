import { resolveVoucherCustomer } from "@/lib/commerce/resolve-voucher-customer-server";
import { NextResponse } from "next/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedStaffMembership, getServerStaffAuthUser } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
const id = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 128 &&
  /^[a-zA-Z0-9:_-]+$/.test(value);

/**
 * Fail-closed settlement for an ALREADY PREPARED zero-value service checkout.
 * No creation or mutation of drafts is permitted here.
 * Requires a separately reviewed finance RPC and an explicit feature flag.
 */
export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return fail(403,"無效請求來源");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415,"請使用 JSON");
  if (process.env.BEAUTY_OS_PACKAGE_REDEMPTION_ENABLED !== "1") return fail(503,"套票扣堂尚未開放");
  let input: Record<string,unknown>;
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400,"資料格式不正確");
    input = body as Record<string,unknown>;
  } catch { return fail(400,"資料格式不正確"); }
  const allowed = ["organizationId","checkoutAppId","expectedUpdatedAt","customerPackageAppId","serviceAppId","appointmentAppId","voucherTickets"];
  if (Object.keys(input).some(k=>!allowed.includes(k)) ||
      ![input.organizationId,input.checkoutAppId,input.customerPackageAppId,input.serviceAppId,input.appointmentAppId].every(id) ||
      !/^redemption:[a-zA-Z0-9_-]{12,90}$/.test(input.checkoutAppId as string) ||
      typeof input.expectedUpdatedAt !== "string" ||
      !Number.isFinite(Date.parse(input.expectedUpdatedAt))) return fail(400,"套票核銷資料不完整");
  const rawTickets=input.voucherTickets??[];
  if(!Array.isArray(rawTickets)||rawTickets.length>100||rawTickets.some(t=>typeof t!=="string"||!/^(draw|points):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)))return fail(400,"票券資料不正確");
  const tickets=(rawTickets as string[]).map(t=>{const [source,id]=t.split(":");return {source,id};});
  const organizationId = input.organizationId as string;
  const auth = await getAuthenticatedStaffMembership({ organizationId });
  if (auth.status === "unauthenticated") return fail(401,"請先登入");
  if (auth.status !== "ok" || !canCheckout(auth.membership) || !["OWNER","MANAGER","STAFF"].includes(auth.membership.role)) return fail(403,"沒有套票核銷權限");
  const actor = await getServerStaffAuthUser();
  if (!actor || actor.id !== auth.membership.authUserId) return fail(403,"沒有結帳權限");
  const db = createBeautyOsFinanceClient();
  if (!db) return fail(503,"財務資料庫未設定");
  const {data:orgs,error:orgError} = await db.from("organizations").select("id").eq("app_id",organizationId).limit(2);
  if (orgError || orgs?.length !== 1) return fail(404,"找不到店家");
  const orgDbId = orgs[0]!.id;
  const {data:drafts,error:draftError} = await db.from("checkout_drafts")
    .select("id,organization_id,customer_id,status,total_minor,subtotal_minor,discount_total_minor,package_redemption,updated_at")
    .eq("organization_id",orgDbId).eq("app_id",input.checkoutAppId).limit(2);
  if (draftError || drafts?.length !== 1) return fail(404,"找不到正式結帳單");
  const draft = drafts[0]!;
  const paidAddon=draft.total_minor>0;
  if(paidAddon&&(process.env.BOOKING_ADDON_PACKAGE_ENABLED!=="true"||tickets.length))return fail(409,"套票加購付款尚未開放或含不支援票券");
  if (!["OPEN","READY"].includes(draft.status) ||
      draft.updated_at !== input.expectedUpdatedAt ||
      draft.total_minor < 0 || draft.subtotal_minor !== draft.total_minor || draft.discount_total_minor !== 0)
    return fail(409,"結帳單不是可核銷的零元交易");
  const [{data:packages,error:packageError},{data:services,error:serviceError},{data:items,error:itemError},
    {data:payments,error:paymentError},{data:discounts,error:discountError}] = await Promise.all([
    db.from("customer_packages").select("id,app_id,status,expires_at,included_service_ids_snapshot")
      .eq("organization_id",orgDbId).eq("customer_id",draft.customer_id)
      .eq("app_id",input.customerPackageAppId).limit(2),
    db.from("services").select("id,app_id,is_active").eq("organization_id",orgDbId)
      .eq("app_id",input.serviceAppId).limit(2),
    db.from("checkout_items").select("type,reference_id,quantity,unit_price_minor,line_total_minor,line_subtotal_minor,discount_amount_minor")
      .eq("checkout_draft_id",draft.id).limit(22),
    db.from("checkout_payments").select("id,method,amount_minor").eq("checkout_draft_id",draft.id).limit(11),
    db.from("checkout_discounts").select("id").eq("checkout_draft_id",draft.id).limit(1),
  ]);
  if (packageError || serviceError || itemError || paymentError || discountError) return fail(503,"無法驗證核銷資格");
  if (packages?.length !== 1 || services?.length !== 1 || !items?.length || (!paidAddon && items.length!==1) ||
      (!paidAddon && (payments?.length ?? 0)>0) || (discounts?.length ?? 0)>0) return fail(409,"套票核銷資料不一致");
  const pkg = packages[0]!, service = services[0]!, line = items.find(x=>x.type==="SERVICE")!;
  if (pkg.status !== "ACTIVE" || (pkg.expires_at && Date.parse(pkg.expires_at)<=Date.now()) ||
      !service.is_active || !(pkg.included_service_ids_snapshot?.includes(service.app_id) || pkg.included_service_ids_snapshot?.includes(service.id)) ||
      !line || line.type !== "SERVICE" || line.reference_id !== service.app_id || line.quantity !== 1 ||
      line.unit_price_minor !== 0 || line.line_total_minor !== 0 ||
      line.line_subtotal_minor !== 0 || line.discount_amount_minor !== 0 ||
      draft.package_redemption?.customerPackageId !== pkg.app_id ||
      draft.package_redemption?.serviceId !== service.app_id ||
      draft.package_redemption?.sessions !== 1) return fail(409,"套票或零元療程不符合核銷條件");
  const {data:entries,error:ledgerError} = await db.from("package_ledger_entries")
    .select("session_delta").eq("organization_id",orgDbId).eq("customer_package_id",pkg.id);
  if (ledgerError || (entries??[]).reduce((sum,e)=>sum+Number(e.session_delta),0)<1)
    return fail(409,"套票剩餘堂數不足");
  // Validate the actual booking source identity, never infer an appointment by name/time.
  const booking = createServiceRoleClient();
  if (!booking) return fail(503,"預約資料庫未設定");
  const {data:bookingRows,error:bookingError} = await booking.from("appointments")
    .select("id,organization_id,location_id,customer_id,service_id,status")
    .eq("app_id",input.appointmentAppId).limit(2);
  if (bookingError || bookingRows?.length !== 1) return fail(409,"找不到對應的預約");
  const booked = bookingRows[0]!;
  if (["CANCELLED","NO_SHOW","DRAFT"].includes(booked.status)) return fail(409,"此預約無法結帳");
  const {data:bookingService,error:bookingServiceError}=await booking.from("services").select("app_id").eq("organization_id",booked.organization_id).eq("id",booked.service_id).single();
  const [{data:bookingOrgs,error:bookingOrgError},{data:bookingLocations,error:bookingLocError},
    {data:customerLinks,error:customerLinkError}] = await Promise.all([
    booking.from("organizations").select("app_id").eq("id",booked.organization_id).limit(1),
    booking.from("locations").select("app_id").eq("id",booked.location_id).limit(1),
    db.from("booking_source_customer_links").select("source_customer_key")
      .eq("organization_id",orgDbId).eq("finance_booking_customer_id",draft.customer_id)
      .eq("source_customer_key",booked.customer_id).eq("status","ACTIVE").is("revoked_at",null).limit(2),
  ]);
  const {data:draftLocations,error:draftLocationError} = await db.from("checkout_drafts")
    .select("location_id").eq("id",draft.id).limit(1);
  const {data:financeLocations,error:financeLocationError} = draftLocations?.length===1
    ? await db.from("locations").select("app_id").eq("id",draftLocations[0]!.location_id).limit(1)
    : {data:null,error:null};
  if (bookingOrgError || bookingLocError || customerLinkError || draftLocationError || financeLocationError ||
      bookingOrgs?.[0]?.app_id !== organizationId ||
      !bookingLocations?.[0]?.app_id || bookingLocations[0]!.app_id !== financeLocations?.[0]?.app_id ||
      customerLinks?.length !== 1 || bookingServiceError || !bookingService?.app_id || bookingService.app_id !== service.app_id)
    return fail(409,"預約與套票核銷資料不符");
  // The legacy zero-value redemption must never silently waive booked add-ons.
  const {data:bookedAddons,error:addonError}=await booking.from("booking_appointment_addons")
    .select("addon_id,price_twd").eq("appointment_id",booked.id).limit(21);
  if(addonError||!bookedAddons||bookedAddons.length>20)return fail(503,"無法確認預約加購費用");
  if(bookedAddons.some(a=>!Number.isSafeInteger(a.price_twd)||a.price_twd<0))return fail(409,"加購金額無效");
  const expected=bookedAddons.reduce((sum,a)=>sum+a.price_twd,0);
  if(expected!==draft.total_minor)return fail(409,"加購應收金額與預約不符");
  if(paidAddon){
    const extra=items.filter(x=>x.type!=="SERVICE");
    if(items.length!==bookedAddons.length+1||extra.length!==bookedAddons.length||
      bookedAddons.some(a=>extra.filter(x=>x.type==="CUSTOM"&&x.reference_id==="booking-addon:"+a.addon_id&&x.quantity===1&&x.unit_price_minor===a.price_twd&&x.line_subtotal_minor===a.price_twd&&x.line_total_minor===a.price_twd&&x.discount_amount_minor===0).length!==1)||
      !payments?.length||payments.length>10||payments.some(p=>!["CASH","CARD","TRANSFER","STORED_VALUE"].includes(p.method)||!Number.isSafeInteger(p.amount_minor)||p.amount_minor<=0)||payments.reduce((sum,p)=>sum+p.amount_minor,0)!==expected)return fail(409,"加購結帳明細或付款不符");
  }
  // A booking may have only one completed package-redemption checkout.
  const {data:alreadyLinked,error:alreadyLinkedError} = await db
    .from("package_redemption_booking_links").select("transaction_id")
    .eq("organization_id",orgDbId).eq("booking_appointment_app_id",input.appointmentAppId).limit(1);
  if (alreadyLinkedError) return fail(503,"無法確認預約核銷狀態");
  if (alreadyLinked?.length) return fail(409,"此預約已完成套票核銷，請重新整理");
  // The RPC independently validates actor, branch, checkout, customer and
  // service and atomically settles and debits one session.
  const voucherIdentity=tickets.length?await resolveVoucherCustomer(organizationId,booked.customer_id,db,{id:orgDbId}):null;
  if(voucherIdentity && !voucherIdentity.ok)return fail(409,"無法確認票券會員身分");
  const {data,error} = await db.rpc(paidAddon?"finance_redeem_booking_addons_atomic":tickets.length?"finance_redeem_booking_with_vouchers":"finance_redeem_booking_atomic",{
    p_organization_id:orgDbId,
    p_appointment_app_id:input.appointmentAppId,
    p_actor_auth_user_id:actor.id,
    p_checkout_app_id:input.checkoutAppId,
    p_expected_updated_at:input.expectedUpdatedAt,
    p_customer_package_id:pkg.id,
    p_service_id:service.id,
    ...(voucherIdentity?.ok?{p_voucher_customer_id:voucherIdentity.walletCustomerId,p_tickets:tickets}:{}),
  });
  if (error) {
    console.error("[package-redemption] rejected",{code:error.code});
    return fail(error.code==="PGRST202" ? 503 : 409,"核銷未完成，請重新整理並確認交易狀態");
  }
  return NextResponse.json({bundle:data},{headers});
}

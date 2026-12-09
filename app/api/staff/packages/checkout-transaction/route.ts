import { NextResponse } from "next/server";
import { POST as runPackagePreflight } from "../checkout-preflight/route";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { getAuthenticatedStaffMembership, getServerStaffAuthUser } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { idPattern } from "@/lib/special-activities/qualification";
import { courseBookingCatalog } from "@/lib/course-cms/access";
import { validatePackageSaleTenders } from "@/lib/commerce/package-sale-tender-validation";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
const validId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 128 &&
  /^[a-zA-Z0-9:_-]+$/.test(value);

/**
 * Dedicated package-sale finance API. This is intentionally disabled until
 * the reviewed finance RPC has been migrated and integration tests pass.
 * All actions re-run booking and finance membership, LINE and service checks.
 */
export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return fail(403, "無效請求來源");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "請使用 JSON");
  let body: Record<string, unknown>;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail(400, "資料格式不正確");
    body = raw as Record<string, unknown>;
  } catch { return fail(400, "資料格式不正確"); }
  const action = body.action;
  const standardReady=process.env.BEAUTY_OS_PACKAGE_FINANCE_BRIDGE_ENABLED==="1";
  const awardReady=process.env.SPECIAL_ACTIVITY_TREATMENT_CHECKOUT_ENABLED==="true";
  if (action === "AWARD_REFUND_REVIEW" || action === "AWARD_QUOTE" || action === "AWARD_SETTLE") {
    if(!standardReady&&!awardReady)return fail(503,"套票權益付款尚未開啟");
    return action==="AWARD_REFUND_REVIEW"?requestAwardRefundReview(body):awardCheckout(request,body,action);
  }
  if(!standardReady)return fail(503,"套票付款尚未通過正式交易驗證，暫停收款");
  const walletPurchase = action === "WALLET_SETTLE";
  if (walletPurchase && process.env.BEAUTY_OS_PACKAGE_WALLET_PURCHASE_ENABLED !== "1") return fail(503, "套票儲值金付款尚未開放");
  if (action !== "OPEN" && action !== "SAVE" && action !== "SETTLE" && !walletPurchase) return fail(400, "不支援的交易操作");
  const allowed = action === "OPEN"
    ? ["action","organizationId","locationId","customerId","packageDefinitionId","checkoutAppId"]
    : ["action","checkoutAppId","expectedUpdatedAt",...(action === "SAVE" || walletPurchase ? ["payments"] : [])];
  if (Object.keys(body).some(key => !allowed.includes(key))) return fail(400, "包含不允許的欄位");
  if (!validId(body.checkoutAppId)) return fail(400, "結帳識別碼無效");
  const db = createBeautyOsFinanceClient();
  if (!db) return fail(503, "財務資料庫未設定");
  let organizationId: string, locationId: string, customerId: string, packageDefinitionId: string;
  let definitionDbId: string | null = null;
  let draftTotalMinor: number | null = null;
  let draftOrganizationDbId: string | null = null;
  let walletReplay = false;
  let expectedUpdatedAt: string | null = null;
  if (action === "OPEN") {
    if (![body.organizationId,body.locationId,body.customerId,body.packageDefinitionId].every(validId)) {
      return fail(400, "套票結帳資料不完整");
    }
    organizationId = body.organizationId as string;
    locationId = body.locationId as string;
    customerId = body.customerId as string;
    packageDefinitionId = body.packageDefinitionId as string;
  } else {
    if (typeof body.expectedUpdatedAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt) ||
      !Number.isFinite(Date.parse(body.expectedUpdatedAt))) return fail(400, "結帳版本無效");
    expectedUpdatedAt = body.expectedUpdatedAt;
    const { data: drafts, error: draftError } = await db.from("checkout_drafts")
      .select("id,organization_id,location_id,customer_id,status,total_minor,updated_at")
      .eq("app_id", body.checkoutAppId).limit(2);
    if (draftError || drafts?.length !== 1) return fail(404, "找不到套票結帳單");
    const draft = drafts[0]!;
    walletReplay = walletPurchase && draft.status === "COMPLETED";
    if (!walletReplay && !["OPEN","READY"].includes(draft.status)) return fail(409, "結帳已完成或不可修改");
    if (!walletReplay && draft.updated_at !== expectedUpdatedAt) return fail(409, "結帳資料已更新，請重新整理");
    if (!Number.isSafeInteger(draft.total_minor) || draft.total_minor <= 0) return fail(409, "結帳金額無效");
    draftTotalMinor = draft.total_minor;
    draftOrganizationDbId = draft.organization_id;
    const [{ data: org },{ data: loc },{ data: customer },{ data: items }] = await Promise.all([
      db.from("organizations").select("app_id").eq("id", draft.organization_id).limit(2),
      db.from("locations").select("app_id").eq("id", draft.location_id).eq("organization_id", draft.organization_id).limit(2),
      db.from("customers").select("app_id").eq("id", draft.customer_id).eq("organization_id", draft.organization_id).limit(2),
      db.from("checkout_items").select("type,reference_id,quantity").eq("checkout_draft_id",draft.id).limit(2),
    ]);
    if (org?.length !== 1 || loc?.length !== 1 || customer?.length !== 1 ||
        items?.length !== 1 || items[0]?.type !== "PACKAGE_PURCHASE" || items[0]?.quantity !== 1) {
      return fail(409, "不是有效的套票購買結帳");
    }
    organizationId = org[0]!.app_id;
    locationId = loc[0]!.app_id;
    customerId = customer[0]!.app_id;
    packageDefinitionId = items[0]!.reference_id;
  }
  // Reuse the same authorization gate for every write, not just opening.
  let amountMinor = draftTotalMinor;
  if (!walletReplay) {
    const preflightRequest = new Request(new URL("checkout-preflight",request.url), {
      method: "POST",
      headers: { "origin": new URL(request.url).origin, "content-type": "application/json" },
      body: JSON.stringify({ organizationId,locationId,customerId,packageDefinitionId }),
    });
    const preflight = await runPackagePreflight(preflightRequest);
    const check = await preflight.json() as { error?: string; amountMinor?: number; reason?: string };
    if (!preflight.ok) return fail(preflight.status, check.error ?? "套票結帳授權失敗");
    if (check.reason !== "FINANCE_AUTH_BRIDGE_REQUIRED" || !Number.isSafeInteger(check.amountMinor)) {
      return fail(503, "套票交易資格無法確認");
    }
    amountMinor = check.amountMinor!;
    if (action !== "OPEN" && draftTotalMinor !== amountMinor) {
      return fail(409, "套票價格已變動，請重新建立結帳單");
    }
  } else {
    // A committed receipt remains recoverable even if its offer or LINE status later changes.
    const identity = await getAuthenticatedStaffMembership({ organizationId });
    if (identity.status !== "ok" || !canCheckout(identity.membership) ||
        (identity.membership.locationIds.length > 0 && !identity.membership.locationIds.includes(locationId))) {
      return fail(403, "沒有此分店的結帳權限");
    }
  }
  const actor = await getServerStaffAuthUser();
  if (!actor) return fail(401, "請先登入");
  const { data: financeOrganizations, error: financeOrgError } = await db.from("organizations")
    .select("id").eq("app_id", organizationId).limit(2);
  if (financeOrgError || financeOrganizations?.length !== 1) return fail(409, "無法確認結帳店家");
  const financeOrganizationId = financeOrganizations[0]!.id;
  if (draftOrganizationDbId && financeOrganizationId !== draftOrganizationDbId) {
    return fail(409, "結帳單與店家不一致");
  }
  const definitionQuery = db.from("package_definitions")
    .select("id,organization_id,price_minor").eq("organization_id",financeOrganizationId)
    .eq("app_id",packageDefinitionId);
  const { data: definitions, error: defError } = await (walletReplay ? definitionQuery : definitionQuery.eq("is_active",true)).limit(2);
  if (defError || definitions?.length !== 1) return fail(409, "套票方案已失效");
  if ((!walletReplay && definitions[0]!.price_minor !== amountMinor) ||
      (draftOrganizationDbId && definitions[0]!.organization_id !== draftOrganizationDbId)) {
    return fail(409, "套票方案與結帳店家或金額不一致");
  }
  definitionDbId = definitions[0]!.id;
  let payments: Array<{method:string;amount:number;id:string;reference?:string}> | null = null;
  if (action === "SAVE" || walletPurchase) {
    try {
      payments = validatePackageSaleTenders(body.payments,amountMinor!,walletPurchase).map((payment,index) => ({
        ...payment, id: `${body.checkoutAppId}:tender:${index}`,
      }));
    } catch (error) {
      return fail(400, error instanceof Error ? error.message : "付款金額無效");
    }
  }
  const { data, error } = await db.rpc(walletPurchase ? "finance_package_wallet_purchase_bridge" : "finance_package_checkout_bridge", {
    p_action: action,
    p_actor_auth_user_id: actor.id,
    p_checkout_app_id: body.checkoutAppId,
    p_customer_app_id: action === "OPEN" ? customerId : null,
    p_location_app_id: action === "OPEN" ? locationId : null,
    p_package_definition_app_id: action === "OPEN" ? packageDefinitionId : null,
    p_expected_updated_at: expectedUpdatedAt,
    p_payments: payments,
    p_package_definition_id: action === "SETTLE" || walletPurchase ? definitionDbId : null,
  });
  if (error) {
    if (walletPurchase && error.code === "P0001" && error.message === "儲值金餘額不足") return fail(409, "儲值金餘額不足，本次未扣款");
    console.error("[package-finance] bridge rejected", { code: error.code, action });
    return fail(error.code === "PGRST202" ? 503 : 409, "財務交易未完成，請重新整理後確認狀態");
  }
  return NextResponse.json({ bundle: data }, { headers });
}

async function awardCheckout(request:Request, body:Record<string,unknown>, action:"AWARD_QUOTE"|"AWARD_SETTLE") {
  if (![body.organizationId,body.locationId,body.customerId,body.packageDefinitionId].every(validId)) {
    return fail(400,"請核對會員、分店與套票方案");
  }
  const settle=action==="AWARD_SETTLE";
  const isUuid=(value:unknown):value is string=>typeof value==="string"&&idPattern.test(value);
  if(settle&&(!isUuid(body.requestId)||!isUuid(body.awardId)||!Number.isSafeInteger(body.amountMinor)||body.paymentConfirmed!==true)){
    return fail(400,"請核對中獎權益與收款");
  }
  const preflight=await runPackagePreflight(new Request(new URL("checkout-preflight",request.url),{
    method:"POST",headers:{"origin":new URL(request.url).origin,"content-type":"application/json"},
    body:JSON.stringify({organizationId:body.organizationId,locationId:body.locationId,customerId:body.customerId,packageDefinitionId:body.packageDefinitionId}),
  }));
  if(!preflight.ok)return preflight;
  const actor=await getServerStaffAuthUser();
  const db=createBeautyOsFinanceClient();
  if(!actor||!db)return fail(actor?503:401,"無法確認套票結帳身分");
  const org=await db.from("organizations").select("id").eq("app_id",body.organizationId).maybeSingle();
  if(org.error||!org.data)return fail(409,"無法確認結帳店家");
  const [member,plan]=await Promise.all([
    db.from("customers").select("id").eq("organization_id",org.data.id).eq("app_id",body.customerId).eq("status","ACTIVE").maybeSingle(),
    db.from("package_definitions").select("id").eq("organization_id",org.data.id).eq("app_id",body.packageDefinitionId).eq("is_active",true).maybeSingle(),
  ]);
  if(member.error||plan.error||!member.data||!plan.data)return fail(409,"無法確認會員或套票方案");
  const scope={p_org:org.data.id,p_member:member.data.id};
  if (process.env.SPECIAL_ACTIVITY_FREE_BAG_OPERATIONS_ENABLED === "1") {
    const targets = await db.rpc("special_activity_course_bag_package_refresh_targets", {
      ...scope, p_plan: plan.data.id,
      p_draw: settle ? body.awardId : null,
      p_request: settle ? body.requestId : null,
    });
    if (targets.error || !Array.isArray(targets.data) || !targets.data.every(isUuid)) {
      return fail(503,"無法核對福袋的療程付款紀錄");
    }
    if (targets.data.length) {
      const booking = courseBookingCatalog();
      const checkedAt = new Date().toISOString();
      const observations = booking && await booking.rpc("special_activity_booking_receipts", {
        p_since: null, p_ids: targets.data,
      });
      if (!observations || observations.error || !Array.isArray(observations.data)) {
        return fail(503,"療程付款紀錄待確認，請沿用原交易重試");
      }
      const saved = await db.rpc("special_activity_record_booking_evidence", {
        p_org: scope.p_org, p_receipts: observations.data, p_checked_at: checkedAt,
      });
      if (saved.error || saved.data !== targets.data.length) {
        return fail(503,"療程付款紀錄待確認，請沿用原交易重試");
      }
    }
  }
  if(!settle){
    const results=await db.rpc("special_activity_package_award_quote",{...scope,p_package:plan.data.id});
    if(results.error||!Array.isArray(results.data))return fail(503,"無法讀取套票權益");
    const choices=results.data.map(row=>({
      award_id:row.award_id,name:row.name,original_amount:Number(row.original_amount),amount:Number(row.amount),
    }));
    if(choices.some(row=>!isUuid(row.award_id)||typeof row.name!=="string"||
      !Number.isSafeInteger(row.amount)||!Number.isSafeInteger(row.original_amount)||row.amount<=0||row.amount>=row.original_amount)){
      return fail(503,"無法核對套票權益金額");
    }
    return NextResponse.json({choices},{headers});
  }
  let payments;
  try {
    payments=validatePackageSaleTenders(body.payments,body.amountMinor as number).map((payment,index)=>({
      ...payment,id:"activity-package:"+body.requestId+":tender:"+index,
    }));
  } catch(error) { return fail(400,error instanceof Error?error.message:"付款金額無效"); }
  const result=await db.rpc("special_activity_settle_package_award",{
    ...scope,p_definition:plan.data.id,p_award:body.awardId,p_request:body.requestId,p_staff:actor.id,
    p_location_app:body.locationId,p_amount:body.amountMinor,p_payments:payments,
  });
  if(result.error)return fail(result.error.code==="23514"?409:503,"套票收款未確認，重試時請沿用原交易");
  return NextResponse.json({bundle:result.data},{headers});
}

async function requestAwardRefundReview(body:Record<string,unknown>) {
  if (!validId(body.organizationId)||typeof body.receiptId!=="string"||!idPattern.test(body.receiptId)||
      typeof body.reason!=="string"||!body.reason.trim()||body.reason.length>500) return fail(400,"請核對交易及退款審查原因");
  const staff=await getAuthenticatedStaffMembership({organizationId:body.organizationId});
  if(staff.status!=="ok"||!staff.membership.isActive||!["OWNER","MANAGER"].includes(staff.membership.role))
    return fail(403,"只有主管可提交套票退款審查");
  const db=createBeautyOsFinanceClient();
  if(!db)return fail(503,"財務資料庫未設定");
  const org=await db.from("organizations").select("id").eq("app_id",body.organizationId).maybeSingle();
  if(org.error||!org.data)return fail(409,"無法確認結帳店家");
  const receipt=await db.from("transactions").select("location_id").eq("id",body.receiptId).eq("organization_id",org.data.id).maybeSingle();
  if(receipt.error||!receipt.data)return fail(404,"找不到結帳交易");
  const branch=await db.from("locations").select("app_id").eq("id",receipt.data.location_id).eq("organization_id",org.data.id).maybeSingle();
  if(branch.error||!branch.data||(staff.membership.locationIds.length>0&&!staff.membership.locationIds.includes(branch.data.app_id)))
    return fail(403,"無此分店審查權限");
  const review=await db.rpc("special_activity_request_package_refund_review",{
    p_org:org.data.id,p_receipt:body.receiptId,p_actor:staff.membership.userId,p_reason:body.reason.trim(),
  });
  if(review.error||review.data!==true)return fail(409,"無法登記套票退款審查");
  return NextResponse.json({stage:"review"},{headers});
}

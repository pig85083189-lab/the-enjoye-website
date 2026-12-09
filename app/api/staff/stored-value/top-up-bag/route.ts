import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const methods = new Map([
  ["CASH", "CASH"], ["CREDIT_CARD", "CARD"], ["BANK_TRANSFER", "TRANSFER"], ["OTHER", "OTHER"],
]);

function reply(payload: unknown, status = 200) {
  return NextResponse.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

function validAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 100000000;
}

function savedTierAmount(value: unknown): number | null {
  const amount = typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : value;
  return validAmount(amount) ? amount : null;
}

async function scope(input: Record<string, unknown>) {
  const { organizationId, locationId, customerId } = input;
  if (typeof organizationId !== "string" || typeof locationId !== "string" || typeof customerId !== "string") {
    return reply({ error: "請選擇分店及會員" }, 400);
  }

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  if (identity.status === "unauthenticated") return reply({ error: "請先登入員工帳號" }, 401);
  if (identity.status !== "ok" || !canCheckout(identity.membership) ||
      (identity.membership.role !== "OWNER" && !identity.membership.locationIds.includes(locationId))) {
    return reply({ error: "沒有此分店的結帳權限" }, 403);
  }

  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "無法連線至財務資料庫" }, 503);
  const { data: org, error } = await db.from("organizations").select("id").eq("app_id", organizationId).maybeSingle();
  if (error || !org) return reply({ error: "無法確認正式組織" }, 409);
  const [branch, member] = await Promise.all([
    db.from("locations").select("id").eq("organization_id", org.id).eq("app_id", locationId).eq("is_active", true).maybeSingle(),
    db.from("customers").select("id").eq("organization_id", org.id).eq("app_id", customerId).eq("status", "ACTIVE").maybeSingle(),
  ]);
  if (branch.error || member.error || !branch.data || !member.data) {
    return reply({ error: "無法確認會員或分店資料" }, 409);
  }
  return { db, p_org: org.id, p_location: branch.data.id, p_member: member.data.id, actor: identity.membership.userId, role: identity.membership.role };
}

export async function GET(request: Request) {
  const input = Object.fromEntries(new URL(request.url).searchParams);
  const order = input.orderId;
  if (order && !uuid.test(order)) return reply({ error: "無效的福袋交易編號" }, 400);
  const result = await scope(input);
  if (result instanceof Response) return result;
  const { db, actor: _actor, role: _role, ...ids } = result;
  if (input.view === "tiers" && !order) {
    const releases = await db.from("special_activity_current_top_up_releases")
      .select("activity_id,version").eq("organization_id", ids.p_org);
    if (releases.error) return reply({ error: "目前無法載入活動級距" }, 503);
    const versions = await Promise.all((releases.data ?? []).map(async release => {
      const result = await db.from("special_activity_qualification_versions")
        .select("configuration").eq("activity_id", release.activity_id)
        .eq("version", release.version).maybeSingle();
      return { release, ...result };
    }));
    if (versions.some(version => version.error)) return reply({ error: "目前無法載入活動級距" }, 503);
    return reply({ tiers: versions.flatMap(({ release, data }) => {
      const tiers: unknown = data?.configuration?.topUpTiers;
      return Array.isArray(tiers) ? tiers.flatMap(tier => {
        if (typeof tier?.name !== "string") return [];
        const minimum = savedTierAmount(tier.minimum);
        const maximum = savedTierAmount(tier.maximum);
        const price = savedTierAmount(tier.price);
        if (minimum === null || price === null || (tier.maximum != null && (maximum === null || maximum < minimum))) return [];
        return [{ activityId: release.activity_id, name: tier.name, minimum, maximum, price }];
      }) : [];
    }) });
  }
  const planned = Number(input.planned);
  const { data, error } = await db.rpc("special_activity_top_up_staff_offer", {
    ...ids, p_planned: validAmount(planned) ? planned : null, p_order: order || null,
  });
  if (error) return reply({ error: "目前無法查詢福袋交易" }, 503);
  return reply(data);
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "無效的請求來源" }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return reply({ error: "請使用 JSON 格式" }, 415);
  }
  let input: Record<string, unknown>;
  try {
    const value: unknown = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) return reply({ error: "無效的請求資料" }, 400);
    input = value as Record<string, unknown>;
  } catch {
    return reply({ error: "無效的請求資料" }, 400);
  }
  const { action, orderId, activityId, version, planned, amount, method, reason, reference, unknownSince } = input;
  if (typeof action !== "string" || !["open", "unknown-bag", "bag", "unknown-principal", "principal", "review", "refund-bag", "confirm-unpaid", "convert-course-benefit"].includes(action) ||
      typeof orderId !== "string" || !uuid.test(orderId)) return reply({ error: "無效的福袋交易操作" }, 400);
  if (action === "open" && (typeof activityId !== "string" || !uuid.test(activityId) ||
       typeof version !== "number" || !Number.isInteger(version) || version < 1 ||
       version > 2147483647 || !validAmount(planned))) return reply({ error: "福袋級距或儲值金額無效" }, 400);

  const collecting = action === "bag" || action === "principal";
  const paymentMethod = typeof method === "string" ? methods.get(method) : undefined;
  if (collecting && (!paymentMethod || !validAmount(amount) || input.manualPaymentConfirmed !== true)) {
    return reply({ error: "請核對實收金額與付款方式，再確認已收款" }, 400);
  }
  const reconcile = action === "refund-bag" || action === "confirm-unpaid";
  if ((action === "review" || reconcile) && (typeof reason !== "string" || !reason.trim() || reason.trim().length > 500)) {
    return reply({ error: "請填寫送審原因" }, 400);
  }

  const result = await scope(input);
  if (result instanceof Response) return result;
  const { db, actor, role, ...ids } = result;
  if(action==="convert-course-benefit"){
    if(!["OWNER","MANAGER"].includes(role))return reply({error:"僅主管可以確認續辦方案"},403);
    if(input.conversionConfirmed!==true)return reply({error:"請先核對續辦方案"},400);
    const found=await db.rpc("special_activity_top_up_staff_offer",{...ids,p_planned:null,p_order:orderId});
    if(found.error||found.data?.order?.id!==orderId)return reply({error:"無法核對原交易及收據"},409);
    const applied=await db.rpc("activity_course_wallet_convert_legacy",{p_org:ids.p_org,p_order:orderId,p_actor:actor});
    if(applied.error)return reply({error:"付款狀態已變更，請送財務審查。"},409);
    return reply(applied.data);
  }
  if (reconcile) {
    if (!["OWNER","MANAGER"].includes(role)) return reply({error:"僅主管可以核對退款或失敗收款"},403);
    if (typeof reference !== "string" || !reference.trim() || reference.trim().length>200)
      return reply({error:"請填寫核對憑證"},400);
    if (action === "refund-bag" && (input.refundConfirmed !== true || !validAmount(amount)))
      return reply({error:"請確認已原路退款"},400);
    if (action === "confirm-unpaid" && (input.unpaidConfirmed !== true || typeof unknownSince !== "string" || !Number.isFinite(Date.parse(unknownSince))))
      return reply({error:"請先核對原交易收款紀錄"},400);
    // The existing scoped lookup also checks customer and branch.
    const lookup=await db.rpc("special_activity_top_up_staff_offer",{...ids,p_planned:null,p_order:orderId});
    if (lookup.error) return reply({error:"無法核對原退款交易"},503);
    if (lookup.data?.order?.id!==orderId) return reply({error:"無法存取這筆福袋交易"},403);
    if (action === "confirm-unpaid") {
      const result=await db.rpc("special_activity_top_up_confirm_unpaid",{p_org:ids.p_org,p_order:orderId,
        p_held_at:unknownSince,p_actor:actor,p_reference:reference.trim(),p_reason:reason});
      if(result.error)return reply({error:"交易已變更或已有收款，請重新核對原始紀錄。"},409);
      return reply(result.data);
    }
    const refund=await db.rpc("special_activity_top_up_refund_bag",{p_org:ids.p_org,p_order:orderId,
      p_actor:actor,p_amount:amount,p_reference:reference.trim(),p_reason:reason});
    if (refund.error) return reply({error:"退款未入帳。請先核對原退款憑證；已抽獎、已入帳或款項不明須由財務審查。"},409);
    return reply({id:orderId,state:"cancelled",refunded:true});
  }
  const { data, error } = await db.rpc("special_activity_top_up_staff_action", {
    ...ids, p_actor: actor, p_action: action, p_order: orderId,
    p_activity: action === "open" ? activityId : null,
    p_version: action === "open" ? version : null,
    p_planned: action === "open" ? planned : null,
    p_amount: collecting ? amount : null, p_method: collecting ? paymentMethod : null,
    p_reason: action === "review" ? reason : null,
  });
  if (error) {
    if(error.message.includes("top_up_principal_rule_review"))return reply({error:"舊版本金已停止收款，請主管先確認續辦方案。"},409);
    if (error.message.includes("top_up_release_closed")) return reply({error:"目前已停售，不能開始新的福袋收款。"},409);
    if (error.code === "42501") return reply({ error: "無法存取這筆福袋交易" }, 403);
    if (error.message.includes("top_up_collection_unavailable") || error.message.includes("top_up_pool_sold_out")) {
      return reply({ error: "目前無法保留福袋收款名額，請勿收款" }, 409);
    }
    return reply({ error: "福袋交易未確認，請重新查詢原交易，勿再次收款" }, 409);
  }
  return reply(data);
}

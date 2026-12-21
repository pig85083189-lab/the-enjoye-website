/**
 * 體驗價 server 邏輯（Booking 專案）。
 *
 * trial_price_settings / trial_price_records 與兩支 RPC 都只給
 * service_role，前端一律經這裡的 server route；不暴露金鑰。
 * 結帳單價直接改 checkout_items.unit_price_minor（RPC 會核對
 * 交易明細單價＝體驗價），不是用折扣充數。
 */
import { commerceBundleFromRemoteJson } from "@/lib/persistence/commerce-mapping";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import {
  getAuthenticatedStaffMembership,
  getServerStaffAuthUser,
} from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import {
  buildTrialPriceStatus,
  trialPriceErrorMessage,
  type TrialPriceStatus,
} from "./shared";

type Admin = NonNullable<ReturnType<typeof createServiceRoleClient>>;

export class TrialPriceError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "TrialPriceError";
    this.status = status;
  }
}

interface DraftRow {
  id: string;
  app_id: string;
  organization_id: string;
  location_id: string;
  customer_id: string;
  appointment_id: string | null;
  treatment_id: string | null;
  subtotal_minor: number;
  discount_total_minor: number;
  total_minor: number;
  currency: string;
  status: string;
  package_redemption: unknown;
  created_by_staff_id: string;
  created_at: string;
  updated_at: string;
}

interface ItemRow {
  id: string;
  app_id: string | null;
  type: string;
  reference_id: string | null;
  name_snapshot: string;
  unit_price_minor: number;
  quantity: number;
  line_subtotal_minor: number;
  discount_amount_minor: number;
  line_total_minor: number;
  session_count_snapshot: number | null;
  sort_order: number;
}

interface ServiceRow {
  id: string;
  app_id: string | null;
  name: string;
  price_minor: number | null;
  trial_price_enabled: boolean | null;
  trial_price_minor: number | null;
  is_active: boolean;
}

const DRAFT_COLUMNS =
  "id,app_id,organization_id,location_id,customer_id,appointment_id,treatment_id,subtotal_minor,discount_total_minor,total_minor,currency,status,package_redemption,created_by_staff_id,created_at,updated_at";
const ITEM_COLUMNS =
  "id,app_id,type,reference_id,name_snapshot,unit_price_minor,quantity,line_subtotal_minor,discount_amount_minor,line_total_minor,session_count_snapshot,sort_order";

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

async function appIdOf(
  admin: Admin,
  table: string,
  id: string | null,
): Promise<string | null> {
  if (!id) return null;
  const row = await admin.from(table).select("app_id").eq("id", id).maybeSingle();
  if (row.error) throw new TrialPriceError("目前無法讀取結帳資料，請稍後再試", 503);
  return typeof row.data?.app_id === "string" ? row.data.app_id : null;
}

/** 驗證員工身分、可結帳權限與門市範圍（同換課程的授權方式）。 */
async function authorizeTrialDraft(draftId: string) {
  const admin = createServiceRoleClient();
  if (!admin) throw new TrialPriceError("體驗價目前無法使用，請稍後再試", 503);
  const draft = await admin
    .from("checkout_drafts")
    .select(DRAFT_COLUMNS)
    .eq("app_id", draftId)
    .maybeSingle();
  if (draft.error || !draft.data) {
    throw new TrialPriceError("找不到結帳資料", 404);
  }
  const draftRow = draft.data as DraftRow;
  const organizationAppId = await appIdOf(admin, "organizations", draftRow.organization_id);
  if (!organizationAppId) {
    throw new TrialPriceError("體驗價目前無法使用，請稍後再試", 503);
  }
  const identity = await getAuthenticatedStaffMembership({
    organizationId: organizationAppId,
  });
  if (identity.status === "unauthenticated") {
    throw new TrialPriceError("沒有權限結帳", 401);
  }
  if (identity.status !== "ok" || !canCheckout(identity.membership)) {
    throw new TrialPriceError("沒有權限結帳", 403);
  }
  const actor = await getServerStaffAuthUser();
  if (!actor || actor.id !== identity.membership.authUserId) {
    throw new TrialPriceError("沒有權限結帳", 403);
  }
  const locationAppId = await appIdOf(admin, "locations", draftRow.location_id);
  if (!locationAppId) {
    throw new TrialPriceError("體驗價目前無法使用，請稍後再試", 503);
  }
  if (
    identity.membership.role !== "OWNER" &&
    !identity.membership.locationIds.includes(locationAppId)
  ) {
    throw new TrialPriceError("沒有權限結帳", 403);
  }
  return { admin, draft: draftRow, identity };
}

async function loadItems(admin: Admin, draftDbId: string): Promise<ItemRow[]> {
  const items = await admin
    .from("checkout_items")
    .select(ITEM_COLUMNS)
    .eq("checkout_draft_id", draftDbId)
    .order("sort_order");
  if (items.error || !items.data) {
    throw new TrialPriceError("目前無法讀取結帳資料，請稍後再試", 503);
  }
  return items.data as ItemRow[];
}

async function loadService(
  admin: Admin,
  draft: DraftRow,
  item: ItemRow,
): Promise<ServiceRow | null> {
  if (!item.reference_id) return null;
  const byApp = await admin
    .from("services")
    .select("id,app_id,name,price_minor,trial_price_enabled,trial_price_minor,is_active")
    .eq("organization_id", draft.organization_id)
    .eq("app_id", item.reference_id)
    .maybeSingle();
  if (byApp.data) return byApp.data as ServiceRow;
  const byId = await admin
    .from("services")
    .select("id,app_id,name,price_minor,trial_price_enabled,trial_price_minor,is_active")
    .eq("organization_id", draft.organization_id)
    .eq("id", item.reference_id)
    .maybeSingle();
  return (byId.data as ServiceRow | null) ?? null;
}

interface TrialContext {
  admin: Admin;
  draft: DraftRow;
  items: ItemRow[];
  serviceItem: ItemRow | null;
  service: ServiceRow | null;
  status: TrialPriceStatus;
}

async function loadTrialContext(draftId: string): Promise<TrialContext> {
  const { admin, draft } = await authorizeTrialDraft(draftId);
  const items = await loadItems(admin, draft.id);
  const serviceItems = items.filter((row) => row.type === "SERVICE");
  const serviceItem = serviceItems.length === 1 ? serviceItems[0] : null;
  const service = serviceItem ? await loadService(admin, draft, serviceItem) : null;

  const statusRpc = await admin.rpc("trial_price_status", {
    p_organization_id: draft.organization_id,
    p_customer_id: draft.customer_id,
  });
  if (statusRpc.error) {
    console.error("[trial-price] status_failed");
    throw new TrialPriceError("體驗價目前無法使用，請稍後再試", 503);
  }
  const raw = (statusRpc.data ?? {}) as Record<string, unknown>;
  const triedIds = Array.isArray(raw.tried_service_ids)
    ? raw.tried_service_ids.map(String)
    : [];
  const status = buildTrialPriceStatus({
    enabled: Boolean(service?.is_active && service?.trial_price_enabled),
    trialPriceMinor:
      typeof service?.trial_price_minor === "number" ? service.trial_price_minor : null,
    originalPriceMinor:
      typeof service?.price_minor === "number" ? service.price_minor : null,
    totalLimit: num(raw.total_limit),
    used: num(raw.used),
    remaining: num(raw.remaining),
    alreadyTried: Boolean(service && triedIds.includes(service.id)),
    currentUnitPriceMinor: serviceItem ? serviceItem.unit_price_minor : null,
  });
  return { admin, draft, items, serviceItem, service, status };
}

export async function getTrialPriceStatusForDraft(
  draftId: string,
): Promise<TrialPriceStatus> {
  const ctx = await loadTrialContext(draftId);
  return ctx.status;
}

/** 組回與 commerce_checkout_bundle 相同形狀的 bundle（不含交易）。 */
async function buildBundle(admin: Admin, draft: DraftRow) {
  const [items, discounts, payments, organizationId, locationId, customerId, appointmentId, treatmentId] =
    await Promise.all([
      loadItems(admin, draft.id),
      admin
        .from("checkout_discounts")
        .select("app_id,type,value,label,reason,created_by_staff_id")
        .eq("checkout_draft_id", draft.id),
      admin
        .from("checkout_payments")
        .select("app_id,method,amount_minor,reference,note")
        .eq("checkout_draft_id", draft.id),
      appIdOf(admin, "organizations", draft.organization_id),
      appIdOf(admin, "locations", draft.location_id),
      appIdOf(admin, "customers", draft.customer_id),
      appIdOf(admin, "appointments", draft.appointment_id),
      appIdOf(admin, "treatments", draft.treatment_id),
    ]);
  if (discounts.error || payments.error) {
    throw new TrialPriceError("目前無法讀取結帳資料，請稍後再試", 503);
  }
  return commerceBundleFromRemoteJson({
    draft: {
      id: draft.app_id,
      organizationId,
      locationId,
      customerId,
      appointmentId,
      treatmentId,
      items: items.map((row) => ({
        id: row.app_id,
        type: row.type,
        referenceId: row.reference_id,
        nameSnapshot: row.name_snapshot,
        unitPrice: row.unit_price_minor,
        quantity: row.quantity,
        lineSubtotal: row.line_subtotal_minor,
        discountAmount: row.discount_amount_minor,
        lineTotal: row.line_total_minor,
        sessionCountSnapshot: row.session_count_snapshot,
      })),
      discounts: (discounts.data ?? []).map((row) => ({
        id: row.app_id,
        type: row.type,
        value: row.value,
        label: row.label,
        reason: row.reason,
        createdByStaffId: row.created_by_staff_id,
      })),
      payments: (payments.data ?? []).map((row) => ({
        id: row.app_id,
        method: row.method,
        amount: row.amount_minor,
        reference: row.reference,
        note: row.note,
      })),
      packageRedemption: draft.package_redemption ?? undefined,
      subtotal: draft.subtotal_minor,
      discountTotal: draft.discount_total_minor,
      total: draft.total_minor,
      currency: draft.currency,
      status: draft.status,
      createdByStaffId: draft.created_by_staff_id,
      createdAt: draft.created_at,
      updatedAt: draft.updated_at,
    },
    transaction: null,
  });
}

/**
 * 選體驗價／改回原價：改主課程單價、清付款與折扣（價格變了要重選
 * 付款方式，同換課程）、重算總額。加購維持原價。
 */
export async function applyTrialPriceMode(input: {
  draftId: string;
  expectedUpdatedAt: string;
  mode: "trial" | "original";
}) {
  const ctx = await loadTrialContext(input.draftId);
  const { admin, draft, items, serviceItem, service, status } = ctx;
  if (draft.status !== "OPEN" && draft.status !== "READY") {
    throw new TrialPriceError("已完成的結帳不能改價格");
  }
  if (draft.updated_at !== input.expectedUpdatedAt) {
    throw new TrialPriceError("資料已更新，請重新整理後再試");
  }
  if (!serviceItem || !service) {
    throw new TrialPriceError("這張結帳單不是單一主課程，不能用體驗價，請通知主管");
  }
  if (serviceItem.quantity !== 1) {
    throw new TrialPriceError("課程數量不是 1，不能用體驗價，請通知主管");
  }
  if (items.some((row) => row.type !== "SERVICE" && row.type !== "CUSTOM")) {
    throw new TrialPriceError("這張單有商品／套票／儲值品項，不能用體驗價");
  }
  if (draft.package_redemption) {
    throw new TrialPriceError("已選套票核銷，取消套票後才能選體驗價");
  }

  let unitPrice: number;
  if (input.mode === "trial") {
    if (!status.eligible) throw new TrialPriceError(status.reason);
    unitPrice = status.trialPriceMinor as number;
  } else {
    if (typeof service.price_minor !== "number" || service.price_minor < 0) {
      throw new TrialPriceError("這堂課程尚未設定原價，不能改回原價，請通知主管");
    }
    unitPrice = service.price_minor;
  }
  if (serviceItem.unit_price_minor === unitPrice && input.mode === "trial" && status.applied) {
    return { bundle: await buildBundle(admin, draft), status };
  }

  const updatedItem = await admin
    .from("checkout_items")
    .update({
      unit_price_minor: unitPrice,
      line_subtotal_minor: unitPrice,
      discount_amount_minor: 0,
      line_total_minor: unitPrice,
    })
    .eq("id", serviceItem.id)
    .eq("checkout_draft_id", draft.id)
    .select("id");
  if (updatedItem.error || !updatedItem.data?.length) {
    throw new TrialPriceError("價格未更新，請重新整理後再試，先不要收款", 503);
  }
  // 價格變了：付款與手動折扣清空重選（體驗價與折扣互斥）。
  const clearedPayments = await admin
    .from("checkout_payments")
    .delete()
    .eq("checkout_draft_id", draft.id);
  const clearedDiscounts = await admin
    .from("checkout_discounts")
    .delete()
    .eq("checkout_draft_id", draft.id);
  if (clearedPayments.error || clearedDiscounts.error) {
    throw new TrialPriceError("價格未更新完成，請重新整理後再試，先不要收款", 503);
  }
  const nextItems = await loadItems(admin, draft.id);
  const subtotal = nextItems.reduce((sum, row) => sum + row.line_subtotal_minor, 0);
  const lineDiscount = nextItems.reduce((sum, row) => sum + row.discount_amount_minor, 0);
  const updatedDraft = await admin
    .from("checkout_drafts")
    .update({
      subtotal_minor: subtotal,
      discount_total_minor: lineDiscount,
      total_minor: subtotal - lineDiscount,
      package_redemption: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", draft.id)
    .eq("updated_at", draft.updated_at)
    .select(DRAFT_COLUMNS)
    .maybeSingle();
  if (updatedDraft.error || !updatedDraft.data) {
    throw new TrialPriceError("資料已更新，請重新整理後再試");
  }
  const nextDraft = updatedDraft.data as DraftRow;
  const nextStatus = buildTrialPriceStatus({
    enabled: status.enabled,
    trialPriceMinor: status.trialPriceMinor,
    originalPriceMinor: status.originalPriceMinor,
    totalLimit: status.totalLimit,
    used: status.used,
    remaining: status.remaining,
    alreadyTried: status.alreadyTried,
    currentUnitPriceMinor: unitPrice,
  });
  return { bundle: await buildBundle(admin, nextDraft), status: nextStatus };
}

/**
 * 體驗價完成結帳：驗證後用 service_role 呼叫
 * settle_checkout_with_trial（驗額度→收款→寫紀錄扣次，失敗整筆退回）。
 */
export async function settleTrialCheckout(input: {
  draftId: string;
  expectedUpdatedAt: string;
}) {
  const ctx = await loadTrialContext(input.draftId);
  const { admin, draft, items, serviceItem, service, status } = ctx;
  if (!serviceItem || !service) {
    throw new TrialPriceError("這張結帳單不是單一主課程，不能用體驗價結帳，先不要收款");
  }
  if (!status.applied) {
    throw new TrialPriceError("尚未套用體驗價，請先選體驗價再結帳，先不要收款");
  }
  if (!status.eligible) throw new TrialPriceError(status.reason + "先不要收款。");
  if (items.some((row) => row.type !== "SERVICE" && row.type !== "CUSTOM")) {
    throw new TrialPriceError("這張單有商品／套票／儲值品項，不能用體驗價結帳，先不要收款");
  }
  if (draft.package_redemption) {
    throw new TrialPriceError("已選套票核銷，不能同時用體驗價，先不要收款");
  }
  const discounts = await admin
    .from("checkout_discounts")
    .select("id")
    .eq("checkout_draft_id", draft.id)
    .limit(1);
  if (discounts.error) {
    throw new TrialPriceError("體驗價結帳未完成，請重新整理後再試，先不要收款", 503);
  }
  if (discounts.data?.length) {
    throw new TrialPriceError("已套用折扣或票券，不能同時用體驗價，請先清除折扣，先不要收款");
  }
  const result = await admin.rpc("settle_checkout_with_trial", {
    p_checkout_app_id: input.draftId,
    p_expected_updated_at: input.expectedUpdatedAt,
    p_service_id: service.id,
  });
  if (result.error) {
    console.error("[trial-price] settle_failed");
    throw new TrialPriceError(trialPriceErrorMessage(result.error.message || ""));
  }
  return commerceBundleFromRemoteJson(result.data);
}

/**
 * 一般結帳防呆：已套體驗價單價的單不能走一般收款（會沒扣次）。
 * 查不到時不擋一般結帳（體驗價未套用時本來就與此無關），只記代碼。
 */
export async function trialAppliedBlockReason(
  draftId: string,
): Promise<string | null> {
  try {
    const admin = createServiceRoleClient();
    if (!admin) return null;
    const draft = await admin
      .from("checkout_drafts")
      .select("id,organization_id")
      .eq("app_id", draftId)
      .maybeSingle();
    if (draft.error || !draft.data) return null;
    const items = await admin
      .from("checkout_items")
      .select("reference_id,unit_price_minor")
      .eq("checkout_draft_id", draft.data.id)
      .eq("type", "SERVICE");
    if (items.error || !items.data?.length) return null;
    for (const item of items.data) {
      if (!item.reference_id) continue;
      const service = await admin
        .from("services")
        .select("price_minor,trial_price_enabled,trial_price_minor")
        .eq("organization_id", draft.data.organization_id)
        .eq("app_id", item.reference_id)
        .maybeSingle();
      const row = service.data;
      if (
        row?.trial_price_enabled &&
        typeof row.trial_price_minor === "number" &&
        item.unit_price_minor === row.trial_price_minor &&
        row.trial_price_minor !== row.price_minor
      ) {
        return "已選體驗價，請用體驗價結帳，或改回原價後再收款，先不要收款。";
      }
    }
    return null;
  } catch {
    console.error("[trial-price] applied_check_failed");
    return null;
  }
}

/** 全店共用總次數設定（OWNER / MANAGER）。 */
async function authorizeTrialSettings(organizationAppId: string) {
  const admin = createServiceRoleClient();
  if (!admin) throw new TrialPriceError("體驗價設定目前無法使用，請稍後再試", 503);
  const identity = await getAuthenticatedStaffMembership({
    organizationId: organizationAppId,
  });
  if (identity.status === "unauthenticated") {
    throw new TrialPriceError("沒有權限設定體驗價", 401);
  }
  if (
    identity.status !== "ok" ||
    (identity.membership.role !== "OWNER" && identity.membership.role !== "MANAGER")
  ) {
    throw new TrialPriceError("只有店主或店長可以設定體驗總次數", 403);
  }
  const actor = await getServerStaffAuthUser();
  if (!actor || actor.id !== identity.membership.authUserId) {
    throw new TrialPriceError("沒有權限設定體驗價", 403);
  }
  const organization = await admin
    .from("organizations")
    .select("id")
    .eq("app_id", organizationAppId)
    .maybeSingle();
  if (organization.error || !organization.data?.id) {
    throw new TrialPriceError("找不到店家資料", 404);
  }
  return { admin, organizationDbId: organization.data.id as string };
}

export async function getTrialPriceSettings(organizationAppId: string) {
  const { admin, organizationDbId } = await authorizeTrialSettings(organizationAppId);
  const row = await admin
    .from("trial_price_settings")
    .select("total_limit,updated_at")
    .eq("organization_id", organizationDbId)
    .maybeSingle();
  if (row.error) {
    console.error("[trial-price] settings_read_failed");
    throw new TrialPriceError("體驗價設定讀取失敗，請稍後再試", 503);
  }
  return { totalLimit: num(row.data?.total_limit) };
}

export async function saveTrialPriceSettings(input: {
  organizationAppId: string;
  totalLimit: number;
}) {
  const { admin, organizationDbId } = await authorizeTrialSettings(
    input.organizationAppId,
  );
  const saved = await admin
    .from("trial_price_settings")
    .upsert(
      {
        organization_id: organizationDbId,
        total_limit: input.totalLimit,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id" },
    )
    .select("total_limit")
    .single();
  if (saved.error || !saved.data) {
    console.error("[trial-price] settings_save_failed");
    throw new TrialPriceError("體驗總次數儲存失敗，請稍後再試", 503);
  }
  return { totalLimit: num(saved.data.total_limit) };
}

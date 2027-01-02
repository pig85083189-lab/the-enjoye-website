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
  type TrialPackageSummary,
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
  is_trial_package: boolean | null;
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
    throw new TrialPriceError("登入已失效，請重新登入後再結帳，先不要收款。", 401);
  }
  if (identity.status !== "ok" || !canCheckout(identity.membership)) {
    throw new TrialPriceError(
      "目前登入帳號在這家店沒有可結帳的員工角色，請確認登入帳號，或請主管檢查員工設定，先不要收款。",
      403,
    );
  }
  const actor = await getServerStaffAuthUser();
  if (!actor || actor.id !== identity.membership.authUserId) {
    throw new TrialPriceError(
      "登入身分與員工資料對不上，請重新登入後再結帳，先不要收款。",
      403,
    );
  }
  const locationAppId = await appIdOf(admin, "locations", draftRow.location_id);
  if (!locationAppId) {
    throw new TrialPriceError("體驗價目前無法使用，請稍後再試", 503);
  }
  if (
    identity.membership.role !== "OWNER" &&
    !identity.membership.locationIds.includes(locationAppId)
  ) {
    throw new TrialPriceError(
      "目前登入帳號不在這家分店的範圍內，不能結這張單，請確認分店或請主管檢查員工設定，先不要收款。",
      403,
    );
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
    .select("id,app_id,name,price_minor,trial_price_enabled,trial_price_minor,is_trial_package,is_active")
    .eq("organization_id", draft.organization_id)
    .eq("app_id", item.reference_id)
    .maybeSingle();
  if (byApp.data) return byApp.data as ServiceRow;
  const byId = await admin
    .from("services")
    .select("id,app_id,name,price_minor,trial_price_enabled,trial_price_minor,is_trial_package,is_active")
    .eq("organization_id", draft.organization_id)
    .eq("id", item.reference_id)
    .maybeSingle();
  return (byId.data as ServiceRow | null) ?? null;
}

interface TrialContext {
  admin: Admin;
  draft: DraftRow;
  identity: Awaited<ReturnType<typeof authorizeTrialDraft>>["identity"];
  items: ItemRow[];
  serviceItem: ItemRow | null;
  service: ServiceRow | null;
  status: TrialPriceStatus;
}

async function loadTrialContext(draftId: string): Promise<TrialContext> {
  const { admin, draft, identity } = await authorizeTrialDraft(draftId);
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
  // A+B 體驗套餐：包含課程任一已體驗，套餐就不能再用體驗價；
  // 包含課程少於兩堂啟用中的非套餐主課程時灰掉（同 RPC 驗證）。
  const isTrialPackage = service?.is_trial_package === true;
  let componentNames: string[] = [];
  let triedComponentNames: string[] = [];
  let componentsInvalid = false;
  let componentTried = false;
  if (isTrialPackage && service) {
    // 加購元件欄位（component_addon_id）SQL 未跑時退回舊查詢，不擋既有套餐
    let links = await admin
      .from("trial_package_components")
      .select("component_service_id,component_addon_id,sort_order")
      .eq("organization_id", draft.organization_id)
      .eq("package_service_id", service.id)
      .order("sort_order");
    if (links.error) {
      links = (await admin
        .from("trial_package_components")
        .select("component_service_id,sort_order")
        .eq("organization_id", draft.organization_id)
        .eq("package_service_id", service.id)
        .order("sort_order")) as typeof links;
    }
    if (links.error) {
      console.error("[trial-price] package_components_failed");
      throw new TrialPriceError("體驗套餐目前無法使用，請稍後再試，先不要收款", 503);
    }
    const linkRows = (links.data ?? []) as Array<Record<string, unknown>>;
    const componentIds = linkRows
      .map((row) => row.component_service_id)
      .filter(Boolean)
      .map(String);
    const addonIds = linkRows
      .map((row) => row.component_addon_id)
      .filter(Boolean)
      .map(String);
    const componentRows = componentIds.length
      ? await admin
          .from("services")
          .select("id,name,is_active,is_trial_package")
          .eq("organization_id", draft.organization_id)
          .in("id", componentIds)
      : { data: [], error: null };
    if (componentRows.error) {
      console.error("[trial-price] package_components_failed");
      throw new TrialPriceError("體驗套餐目前無法使用，請稍後再試，先不要收款", 503);
    }
    const addonRows = addonIds.length
      ? await admin
          .from("booking_addons")
          .select("id,name,is_active")
          .eq("organization_id", draft.organization_id)
          .in("id", addonIds)
      : { data: [], error: null };
    if (addonRows.error) {
      console.error("[trial-price] package_components_failed");
      throw new TrialPriceError("體驗套餐目前無法使用，請稍後再試，先不要收款", 503);
    }
    const triedAddonIds = Array.isArray(raw.tried_addon_ids)
      ? raw.tried_addon_ids.map(String)
      : [];
    const byId = new Map(
      (componentRows.data ?? []).map((row) => [String(row.id), row]),
    );
    const addonById = new Map(
      (addonRows.data ?? []).map((row) => [String(row.id), row]),
    );
    const ordered = linkRows
      .map((row) =>
        row.component_addon_id
          ? addonById.get(String(row.component_addon_id))
          : byId.get(String(row.component_service_id)),
      )
      .filter((row): row is NonNullable<typeof row> => Boolean(row));
    componentNames = ordered.map((row) => String(row.name));
    const validCount = ordered.filter(
      (row) =>
        row.is_active &&
        ("is_trial_package" in row ? row.is_trial_package !== true : true),
    ).length;
    componentsInvalid = validCount < 2 || ordered.length !== linkRows.length;
    triedComponentNames = [
      ...componentIds
        .map((id) => byId.get(id))
        .filter((row) => row && triedIds.includes(String(row.id)))
        .map((row) => String(row!.name)),
      ...addonIds
        .map((id) => addonById.get(id))
        .filter((row) => row && triedAddonIds.includes(String(row.id)))
        .map((row) => String(row!.name)),
    ];
    componentTried = triedComponentNames.length > 0;
  }
  const status = buildTrialPriceStatus({
    enabled: Boolean(service?.is_active && service?.trial_price_enabled),
    trialPriceMinor:
      typeof service?.trial_price_minor === "number" ? service.trial_price_minor : null,
    originalPriceMinor:
      typeof service?.price_minor === "number" ? service.price_minor : null,
    totalLimit: num(raw.total_limit),
    used: num(raw.used),
    remaining: num(raw.remaining),
    alreadyTried: Boolean(
      service && (triedIds.includes(service.id) || componentTried),
    ),
    currentUnitPriceMinor: serviceItem ? serviceItem.unit_price_minor : null,
    isTrialPackage,
    componentNames,
    triedComponentNames,
    componentsInvalid,
  });
  return { admin, draft, identity, items, serviceItem, service, status };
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
    isTrialPackage: status.isTrialPackage,
    componentNames: status.componentNames,
    componentsInvalid: status.componentsInvalid,
  });
  return { bundle: await buildBundle(admin, nextDraft), status: nextStatus };
}

/**
 * 體驗價完成結帳：驗證後用 service_role 呼叫 4 參數版
 * settle_checkout_with_trial（帶收款員工 id 驗身分→驗額度→收款→寫紀錄扣次，失敗整筆退回）。
 */
/**
 * 扣儲值金前先驗：草稿版本、已結帳、體驗資格都通過才准扣款，
 * 避免儲值已扣、體驗價結帳卻被版本衝突或重複結帳擋下。
 */
export async function assertTrialCheckoutReady(input: {
  draftId: string;
  expectedUpdatedAt: string;
}) {
  const ctx = await loadTrialContext(input.draftId);
  const { admin, draft, items, serviceItem, service, status } = ctx;
  if (draft.status !== "OPEN" && draft.status !== "READY") {
    throw new TrialPriceError("這張結帳單已完成，請查交易紀錄，先不要重複收款。");
  }
  if (draft.updated_at !== input.expectedUpdatedAt) {
    throw new TrialPriceError(
      "結帳資料剛被更新，尚未收款。請重新確認金額與付款方式後再按確認收款。",
    );
  }
  const existing = await admin
    .from("transactions")
    .select("id")
    .eq("status", "COMPLETED")
    .or(
      draft.appointment_id
        ? `checkout_draft_id.eq.${draft.id},appointment_id.eq.${draft.appointment_id}`
        : `checkout_draft_id.eq.${draft.id}`,
    )
    .limit(1);
  if (existing.error) {
    throw new TrialPriceError("體驗價結帳未完成，尚未收款，請稍後再試。", 503);
  }
  if (existing.data?.length) {
    throw new TrialPriceError("這張預約已結帳，請查交易紀錄，先不要重複收款。");
  }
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
    throw new TrialPriceError("體驗價結帳未完成，尚未收款，請稍後再試。", 503);
  }
  if (discounts.data?.length) {
    throw new TrialPriceError("已套用折扣或票券，不能同時用體驗價，請先清除折扣，先不要收款");
  }
}

export async function settleTrialCheckout(input: {
  draftId: string;
  expectedUpdatedAt: string;
  /** 路由已在扣儲值金前驗過版本；扣款後改用草稿目前版本，避免已扣款卻被版本擋下 */
  versionPrechecked?: boolean;
}) {
  const ctx = await loadTrialContext(input.draftId);
  const { admin, draft, identity, items, serviceItem, service, status } = ctx;
  if (!input.versionPrechecked && draft.updated_at !== input.expectedUpdatedAt) {
    throw new TrialPriceError(
      "結帳資料剛被更新，尚未收款。請重新確認金額與付款方式後再按確認收款。",
    );
  }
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
  // service_role 呼叫沒有登入員工的 JWT，必須把已驗證的收款員工 id 帶給
  // 4 參數版 RPC；RPC 會再驗 membership/角色並放回 claims，讓原結帳函式
  // settle_checkout_draft 的 auth.uid() 把關（含分店範圍）正常運作。
  // 修復 SQL 未跑時 4 參數版不存在（PGRST202），白話提示且不收款。
  const result = await admin.rpc("settle_checkout_with_trial", {
    p_checkout_app_id: input.draftId,
    p_expected_updated_at: input.versionPrechecked
      ? draft.updated_at
      : input.expectedUpdatedAt,
    p_service_id: service.id,
    p_actor_auth_user_id: identity.membership.authUserId,
  });
  if (result.error) {
    // Log only the code and constraint/index name (no customer data) so a
    // 23505 can be located instead of guessing which unique key collided.
    const detail = `${result.error.message || ""} ${result.error.details || ""}`;
    const constraint = detail.match(/constraint "([^"]+)"/)?.[1]
      ?? detail.match(/index "([^"]+)"/)?.[1]
      ?? "unknown_constraint";
    console.error(
      "[trial-price] settle_failed",
      result.error.code || "unknown_code",
      constraint,
    );
    throw new TrialPriceError(
      trialPriceErrorMessage(result.error.message || "", result.error.code),
    );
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

/**
 * 體驗價管理權限（比照服務管理：OWNER / MANAGER）。
 * deniedMessage 依操作給白話（總次數設定／體驗套餐）。
 */
async function authorizeTrialManager(
  organizationAppId: string,
  deniedMessage: string,
) {
  const admin = createServiceRoleClient();
  if (!admin) throw new TrialPriceError("體驗價設定目前無法使用，請稍後再試", 503);
  const identity = await getAuthenticatedStaffMembership({
    organizationId: organizationAppId,
  });
  if (identity.status === "unauthenticated") {
    throw new TrialPriceError(deniedMessage, 401);
  }
  if (
    identity.status !== "ok" ||
    (identity.membership.role !== "OWNER" && identity.membership.role !== "MANAGER")
  ) {
    throw new TrialPriceError(deniedMessage, 403);
  }
  const actor = await getServerStaffAuthUser();
  if (!actor || actor.id !== identity.membership.authUserId) {
    throw new TrialPriceError(deniedMessage, 403);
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
  const { admin, organizationDbId } = await authorizeTrialManager(
    organizationAppId,
    "只有店主或店長可以設定體驗總次數",
  );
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
  const { admin, organizationDbId } = await authorizeTrialManager(
    input.organizationAppId,
    "只有店主或店長可以設定體驗總次數",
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

/**
 * A+B 體驗套餐管理（服務項目→體驗套餐分頁）。
 * trial_package_components 只給 service_role，一律經這裡讀寫；
 * 權限比照服務管理（OWNER / MANAGER）。儲存失敗不留半套：
 * 新增失敗補償刪除套餐服務，編輯失敗回復原欄位與原包含課程。
 */

const PACKAGE_SERVICE_COLUMNS =
  "id,app_id,name,duration_minutes,price_minor,trial_price_enabled,trial_price_minor,is_active,created_at";

interface PackageServiceRow {
  id: string;
  app_id: string;
  name: string;
  duration_minutes: number;
  price_minor: number | null;
  trial_price_enabled: boolean | null;
  trial_price_minor: number | null;
  is_active: boolean;
  created_at: string;
}

async function loadPackageSummaries(
  admin: Admin,
  organizationDbId: string,
  packageRows: PackageServiceRow[],
): Promise<TrialPackageSummary[]> {
  if (packageRows.length === 0) return [];
  let links = await admin
    .from("trial_package_components")
    .select("package_service_id,component_service_id,component_addon_id,sort_order")
    .eq("organization_id", organizationDbId)
    .in(
      "package_service_id",
      packageRows.map((row) => row.id),
    )
    .order("sort_order");
  if (links.error) {
    // 加購元件 SQL 未跑：退回舊欄位，既有套餐照常顯示
    links = (await admin
      .from("trial_package_components")
      .select("package_service_id,component_service_id,sort_order")
      .eq("organization_id", organizationDbId)
      .in(
        "package_service_id",
        packageRows.map((row) => row.id),
      )
      .order("sort_order")) as typeof links;
  }
  if (links.error) {
    console.error("[trial-price] package_list_failed");
    throw new TrialPriceError("體驗套餐讀取失敗，請稍後再試", 503);
  }
  const linkRows = (links.data ?? []) as Array<Record<string, unknown>>;
  const componentIds = Array.from(
    new Set(
      linkRows.map((row) => row.component_service_id).filter(Boolean).map(String),
    ),
  );
  const addonIds = Array.from(
    new Set(
      linkRows.map((row) => row.component_addon_id).filter(Boolean).map(String),
    ),
  );
  const componentRows = componentIds.length
    ? await admin
        .from("services")
        .select(
          "id,app_id,name,duration_minutes,price_minor,is_active,is_trial_package",
        )
        .eq("organization_id", organizationDbId)
        .in("id", componentIds)
    : { data: [], error: null };
  if (componentRows.error) {
    console.error("[trial-price] package_list_failed");
    throw new TrialPriceError("體驗套餐讀取失敗，請稍後再試", 503);
  }
  const addonRows = addonIds.length
    ? await admin
        .from("booking_addons")
        .select("id,name,duration_minutes,price_twd,is_active")
        .eq("organization_id", organizationDbId)
        .in("id", addonIds)
    : { data: [], error: null };
  if (addonRows.error) {
    console.error("[trial-price] package_list_failed");
    throw new TrialPriceError("體驗套餐讀取失敗，請稍後再試", 503);
  }
  const byId = new Map(
    (componentRows.data ?? []).map((row) => [String(row.id), row]),
  );
  const addonById = new Map(
    (addonRows.data ?? []).map((row) => [String(row.id), row]),
  );
  return packageRows.map((pkg) => ({
    serviceId: pkg.app_id,
    name: pkg.name,
    durationMinutes: pkg.duration_minutes,
    priceMinor: typeof pkg.price_minor === "number" ? pkg.price_minor : null,
    trialPriceEnabled: pkg.trial_price_enabled === true,
    trialPriceMinor:
      typeof pkg.trial_price_minor === "number" ? pkg.trial_price_minor : null,
    isActive: pkg.is_active,
    components: linkRows
      .filter((row) => String(row.package_service_id) === pkg.id)
      .flatMap((row): TrialPackageSummary["components"] => {
        if (row.component_addon_id) {
          const addon = addonById.get(String(row.component_addon_id));
          return addon
            ? [
                {
                  serviceId: `addon:${String(addon.id)}`,
                  kind: "addon" as const,
                  name: `加購｜${String(addon.name)}`,
                  durationMinutes: num(addon.duration_minutes),
                  priceMinor:
                    typeof addon.price_twd === "number" ? addon.price_twd : null,
                  isActive: addon.is_active === true,
                  isTrialPackage: false as boolean,
                },
              ]
            : [];
        }
        const row2 = byId.get(String(row.component_service_id));
        return row2
          ? [
              {
                serviceId: String(row2.app_id),
                kind: "service" as const,
                name: String(row2.name),
                durationMinutes: num(row2.duration_minutes),
                priceMinor:
                  typeof row2.price_minor === "number" ? row2.price_minor : null,
                isActive: row2.is_active === true,
                isTrialPackage: row2.is_trial_package === true,
              },
            ]
          : [];
      }),
  }));
}

export async function listTrialPackages(
  organizationAppId: string,
): Promise<{ packages: TrialPackageSummary[] }> {
  const { admin, organizationDbId } = await authorizeTrialManager(
    organizationAppId,
    "只有店主或店長可以管理體驗套餐",
  );
  const rows = await admin
    .from("services")
    .select(PACKAGE_SERVICE_COLUMNS)
    .eq("organization_id", organizationDbId)
    .eq("is_trial_package", true)
    .order("created_at");
  if (rows.error) {
    console.error("[trial-price] package_list_failed");
    throw new TrialPriceError("體驗套餐讀取失敗，請稍後再試", 503);
  }
  return {
    packages: await loadPackageSummaries(
      admin,
      organizationDbId,
      (rows.data ?? []) as PackageServiceRow[],
    ),
  };
}

export interface SaveTrialPackageInput {
  organizationAppId: string;
  /** 編輯既有套餐時帶 services.app_id；新增為空 */
  serviceId?: string;
  name: string;
  /** 包含課程 A、B 的 services.app_id，恰好兩堂 */
  componentServiceIds: string[];
  durationMinutes: number;
  priceMinor: number;
  trialPriceEnabled: boolean;
  trialPriceMinor: number | null;
  isActive: boolean;
}

function assertPackageFields(input: SaveTrialPackageInput): string {
  const name = input.name.trim();
  if (!name || name.length > 100) {
    throw new TrialPriceError("請輸入套餐名稱（100 字以內）", 400);
  }
  if (
    !Number.isInteger(input.durationMinutes) ||
    input.durationMinutes <= 0 ||
    input.durationMinutes > 10080
  ) {
    throw new TrialPriceError("總時間請填大於 0 的整數分鐘", 400);
  }
  if (!Number.isSafeInteger(input.priceMinor) || input.priceMinor < 0) {
    throw new TrialPriceError("套餐原價請填非負整數（NT$）", 400);
  }
  if (
    input.trialPriceMinor !== null &&
    (!Number.isSafeInteger(input.trialPriceMinor) || input.trialPriceMinor < 0)
  ) {
    throw new TrialPriceError("體驗價請填非負整數（NT$）", 400);
  }
  if (input.trialPriceEnabled && input.trialPriceMinor === null) {
    throw new TrialPriceError("已開啟體驗價，請填體驗價金額", 400);
  }
  const ids = input.componentServiceIds.map((id) => id.trim()).filter(Boolean);
  if (ids.length !== 2 || ids[0] === ids[1]) {
    throw new TrialPriceError("請選兩堂不同的包含課程（A 和 B）", 400);
  }
  return name;
}

export async function saveTrialPackage(
  input: SaveTrialPackageInput,
): Promise<{ package: TrialPackageSummary }> {
  const name = assertPackageFields(input);
  const { admin, organizationDbId } = await authorizeTrialManager(
    input.organizationAppId,
    "只有店主或店長可以管理體驗套餐",
  );
  // 包含課程可為主要課程（services.app_id）或加購課程（addon:<booking_addons.id>）
  const componentRefs = input.componentServiceIds.map((id) => id.trim());
  const serviceAppIds = componentRefs.filter((ref) => !ref.startsWith("addon:"));
  const addonRefIds = componentRefs
    .filter((ref) => ref.startsWith("addon:"))
    .map((ref) => ref.slice("addon:".length));
  const components = serviceAppIds.length
    ? await admin
        .from("services")
        .select("id,app_id,name,is_active,is_trial_package")
        .eq("organization_id", organizationDbId)
        .in("app_id", serviceAppIds)
    : { data: [], error: null };
  if (components.error) {
    console.error("[trial-price] package_components_read_failed");
    throw new TrialPriceError("體驗套餐儲存失敗，請稍後再試", 503);
  }
  const addonComponents = addonRefIds.length
    ? await admin
        .from("booking_addons")
        .select("id,name,is_active")
        .eq("organization_id", organizationDbId)
        .in("id", addonRefIds)
    : { data: [], error: null };
  if (addonComponents.error) {
    console.error("[trial-price] package_components_read_failed");
    throw new TrialPriceError("體驗套餐儲存失敗，請稍後再試", 503);
  }
  const componentByAppId = new Map(
    (components.data ?? []).map((row) => [String(row.app_id), row]),
  );
  const addonById = new Map(
    (addonComponents.data ?? []).map((row) => [String(row.id), row]),
  );
  const orderedRefs = componentRefs.map((ref) =>
    ref.startsWith("addon:")
      ? { kind: "addon" as const, row: addonById.get(ref.slice(6)) }
      : { kind: "service" as const, row: componentByAppId.get(ref) },
  );
  if (
    orderedRefs.some(
      ({ kind, row }) =>
        !row ||
        row.is_active !== true ||
        (kind === "service" &&
          (row as { is_trial_package?: boolean }).is_trial_package === true),
    )
  ) {
    throw new TrialPriceError(
      "包含課程必須是兩堂啟用中的課程（主要或加購，不能選體驗套餐或已停售課程），請重新選 A、B",
      400,
    );
  }
  const componentDbIds = orderedRefs
    .filter(({ kind }) => kind === "service")
    .map(({ row }) => String(row!.id));
  const fields = {
    name,
    duration_minutes: input.durationMinutes,
    price_minor: input.priceMinor,
    trial_price_enabled: input.trialPriceEnabled,
    trial_price_minor: input.trialPriceMinor,
    is_active: input.isActive,
    is_trial_package: true,
    updated_at: new Date().toISOString(),
  };
  // SQL 未跑前不送 component_addon_id 欄位，既有主課程套餐儲存不受影響；
  // 選了加購但欄位不存在時在下方 probe 直接擋下並提示跑 SQL。
  const hasAddonComponent = orderedRefs.some(({ kind }) => kind === "addon");
  if (hasAddonComponent) {
    const probe = await admin
      .from("trial_package_components")
      .select("component_addon_id")
      .limit(1);
    if (probe.error) {
      throw new TrialPriceError(
        "加購課程加入體驗套餐的修復 SQL 尚未執行（Booking 專案），請先通知主管跑 SQL 再儲存，先不要建立這個套餐",
        503,
      );
    }
  }
  const linkRows = (packageDbId: string) =>
    orderedRefs.map(({ kind, row }, index) => ({
      organization_id: organizationDbId,
      package_service_id: packageDbId,
      component_service_id: kind === "service" ? String(row!.id) : null,
      ...(hasAddonComponent
        ? { component_addon_id: kind === "addon" ? String(row!.id) : null }
        : {}),
      sort_order: index,
    }));

  if (!input.serviceId) {
    // 新增：先建套餐服務再寫包含課程；任一步失敗補償刪除，不留半套。
    const appId = `svc-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const created = await admin
      .from("services")
      .insert({
        id: crypto.randomUUID(),
        organization_id: organizationDbId,
        app_id: appId,
        service_type: "OTHER",
        currency: "TWD",
        category: null,
        ...fields,
      })
      .select(PACKAGE_SERVICE_COLUMNS)
      .single();
    if (created.error || !created.data) {
      console.error("[trial-price] package_create_failed");
      throw new TrialPriceError("體驗套餐儲存失敗，請稍後再試", 503);
    }
    const packageRow = created.data as PackageServiceRow;
    const linked = await admin
      .from("trial_package_components")
      .insert(linkRows(packageRow.id))
      .select("sort_order");
    if (linked.error || (linked.data ?? []).length !== 2) {
      console.error("[trial-price] package_link_failed");
      await admin.from("services").delete().eq("id", packageRow.id);
      throw new TrialPriceError(
        "體驗套餐儲存失敗（包含課程未寫入，已取消建立），請稍後再試",
        503,
      );
    }
    const [summary] = await loadPackageSummaries(admin, organizationDbId, [
      packageRow,
    ]);
    return { package: summary! };
  }

  // 編輯：只准改既有體驗套餐（不能把主要課程改成套餐）。
  const existing = await admin
    .from("services")
    .select(PACKAGE_SERVICE_COLUMNS)
    .eq("organization_id", organizationDbId)
    .eq("app_id", input.serviceId)
    .eq("is_trial_package", true)
    .maybeSingle();
  if (existing.error) {
    console.error("[trial-price] package_read_failed");
    throw new TrialPriceError("體驗套餐儲存失敗，請稍後再試", 503);
  }
  if (!existing.data) {
    throw new TrialPriceError("找不到這個體驗套餐，請重新整理後再試", 404);
  }
  const before = existing.data as PackageServiceRow;
  if (componentDbIds.includes(before.id)) {
    throw new TrialPriceError("包含課程不能選套餐本身，請重新選 A、B", 400);
  }
  let beforeLinks = await admin
    .from("trial_package_components")
    .select("component_service_id,component_addon_id,sort_order")
    .eq("organization_id", organizationDbId)
    .eq("package_service_id", before.id)
    .order("sort_order");
  if (beforeLinks.error) {
    beforeLinks = (await admin
      .from("trial_package_components")
      .select("component_service_id,sort_order")
      .eq("organization_id", organizationDbId)
      .eq("package_service_id", before.id)
      .order("sort_order")) as typeof beforeLinks;
  }
  if (beforeLinks.error) {
    console.error("[trial-price] package_read_failed");
    throw new TrialPriceError("體驗套餐儲存失敗，請稍後再試", 503);
  }
  const restore = async (): Promise<boolean> => {
    const restoredService = await admin
      .from("services")
      .update({
        name: before.name,
        duration_minutes: before.duration_minutes,
        price_minor: before.price_minor,
        trial_price_enabled: before.trial_price_enabled === true,
        trial_price_minor: before.trial_price_minor,
        is_active: before.is_active,
        is_trial_package: true,
        updated_at: new Date().toISOString(),
      })
      .eq("id", before.id)
      .select("id");
    const cleared = await admin
      .from("trial_package_components")
      .delete()
      .eq("organization_id", organizationDbId)
      .eq("package_service_id", before.id);
    let restoredLinksOk = !cleared.error;
    if (restoredLinksOk && (beforeLinks.data ?? []).length > 0) {
      const restoredLinks = await admin
        .from("trial_package_components")
        .insert(
          (beforeLinks.data ?? []).map((row: Record<string, unknown>) => ({
            organization_id: organizationDbId,
            package_service_id: before.id,
            component_service_id: row.component_service_id
              ? String(row.component_service_id)
              : null,
            ...(row.component_addon_id !== undefined
              ? {
                  component_addon_id: row.component_addon_id
                    ? String(row.component_addon_id)
                    : null,
                }
              : {}),
            sort_order: num(row.sort_order),
          })),
        )
        .select("sort_order");
      restoredLinksOk =
        !restoredLinks.error &&
        (restoredLinks.data ?? []).length === (beforeLinks.data ?? []).length;
    }
    return !restoredService.error && restoredLinksOk;
  };

  const updated = await admin
    .from("services")
    .update(fields)
    .eq("id", before.id)
    .eq("organization_id", organizationDbId)
    .select(PACKAGE_SERVICE_COLUMNS)
    .single();
  let savedRow: PackageServiceRow | null =
    !updated.error && updated.data ? (updated.data as PackageServiceRow) : null;
  if (savedRow) {
    const cleared = await admin
      .from("trial_package_components")
      .delete()
      .eq("organization_id", organizationDbId)
      .eq("package_service_id", before.id);
    if (cleared.error) {
      savedRow = null;
    } else {
      const linked = await admin
        .from("trial_package_components")
        .insert(linkRows(before.id))
        .select("sort_order");
      if (linked.error || (linked.data ?? []).length !== 2) savedRow = null;
    }
  }
  if (!savedRow) {
    console.error("[trial-price] package_update_failed");
    const restored = await restore();
    throw new TrialPriceError(
      restored
        ? "體驗套餐儲存失敗，已回復原設定，請稍後再試"
        : "體驗套餐儲存失敗，回復原設定也未完成，請通知主管檢查這個套餐",
      503,
    );
  }
  const [summary] = await loadPackageSummaries(admin, organizationDbId, [
    savedRow,
  ]);
  return { package: summary! };
}

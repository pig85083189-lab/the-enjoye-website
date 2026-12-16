/**
 * Server-only employee checkout stats extras.
 *
 * Roster lives in Booking staff_auth_memberships (app ids). Product /
 * package / stored-value checkout amounts come from completed non-service
 * transactions in Booking + Finance, plus Finance stored-value entries that
 * have no transaction. Therapy money is NOT read here: it stays on the
 * customer-confirmation basis so mixed therapy checkouts are never counted
 * twice. Any read failure throws; the route surfaces it beside the card
 * instead of presenting a partial category total as complete.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  financeWalletMirrors,
  resolveHistoryScope,
} from "@/lib/commerce/production-transaction-history";
import { readFinanceRefundEvents } from "@/lib/finance/refund-events-server";
import { readFinanceStoredValue } from "@/lib/finance/stored-value-server";
import { normalizeStaffAuthRole } from "@/lib/staff-auth/membership-schema";
import {
  taipeiMonthBoundsUtc,
  type EmployeeCategorySale,
  type EmployeeRosterEntry,
  type EmployeeSaleCategory,
} from "./domain";
import type { ConfirmationScope } from "./server";

const ROSTER_ROLES = new Set([
  "OWNER",
  "MANAGER",
  "STAFF",
  "RECEPTIONIST",
  "ACCOUNTANT",
]);
const PAGE_SIZE = 1000;
const MAX_TRANSACTIONS_PER_SOURCE = 5000;

type Row = Record<string, unknown>;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function intOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    return Number.parseInt(value, 10);
  }
  return null;
}
function throwQuery(action: string, error: unknown): never {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : "";
  throw Object.assign(new Error(`${action}: ${message || "查詢失敗"}`), {
    code: code || undefined,
  });
}

/** Every active employee assigned to this location, zero sales included. */
export async function listEmployeeRoster(
  db: SupabaseClient,
  organizationAppId: string,
  locationAppId: string,
): Promise<EmployeeRosterEntry[]> {
  const memberships = await db
    .from("staff_auth_memberships")
    .select("id,user_id,display_name,role,is_active")
    .eq("organization_id", organizationAppId)
    .eq("is_active", true);
  if (memberships.error) throwQuery("staff_auth_memberships", memberships.error);
  const rows = (memberships.data ?? []) as Row[];
  if (rows.length === 0) return [];

  const links = await db
    .from("staff_auth_membership_locations")
    .select("membership_id,location_id")
    .eq("location_id", locationAppId)
    .in(
      "membership_id",
      rows.map((row) => str(row.id)).filter(Boolean),
    );
  if (links.error) {
    throwQuery("staff_auth_membership_locations", links.error);
  }
  const linked = new Set(
    ((links.data ?? []) as Row[]).map((row) => str(row.membership_id)),
  );

  const byStaffId = new Map<string, EmployeeRosterEntry>();
  for (const row of rows) {
    if (!linked.has(str(row.id))) continue;
    const role = normalizeStaffAuthRole(str(row.role));
    if (!role || !ROSTER_ROLES.has(role)) continue;
    const staffId = str(row.user_id).trim();
    const displayName = str(row.display_name).trim();
    if (!staffId || !displayName || byStaffId.has(staffId)) continue;
    byStaffId.set(staffId, { staffId, displayName, role });
  }
  return [...byStaffId.values()].sort((a, b) =>
    a.displayName.localeCompare(b.displayName, "zh-Hant"),
  );
}

type CategoryTransaction = {
  id: string;
  app_id: string | null;
  total_minor: number;
  created_by_staff_id: string;
  completed_at: string;
  draft: { app_id: string | null } | null;
  items: { type: string; line_total_minor: number }[];
  payments: { method: string; amount_minor: number }[];
  refund?: { stage: string } | null;
};

async function readCategoryTransactions(input: {
  db: SupabaseClient;
  organizationDbId: string;
  locationDbId: string;
  startIso: string;
  endIso: string;
  finance: boolean;
}): Promise<CategoryTransaction[]> {
  const rows: CategoryTransaction[] = [];
  for (
    let offset = 0;
    offset < MAX_TRANSACTIONS_PER_SOURCE;
    offset += PAGE_SIZE
  ) {
    const result = await input.db
      .from("transactions")
      .select(
        "id,app_id,total_minor,created_by_staff_id,completed_at," +
          "draft:checkout_drafts!transactions_checkout_draft_id_fkey(app_id)," +
          "items:transaction_items(type,line_total_minor)," +
          "payments:transaction_payments(method,amount_minor)" +
          (input.finance ? ",refund:package_purchase_refunds(stage)" : ""),
      )
      .eq("organization_id", input.organizationDbId)
      .eq("location_id", input.locationDbId)
      .eq("status", "COMPLETED")
      .gte("completed_at", input.startIso)
      .lt("completed_at", input.endIso)
      .order("completed_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (result.error) throwQuery("transactions", result.error);
    const page = (result.data ?? []) as unknown as CategoryTransaction[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
  throw new Error(
    `transactions 超過單月讀取上限 ${MAX_TRANSACTIONS_PER_SOURCE} 筆，分類統計不顯示不完整總額`,
  );
}

const CATEGORY_BY_ITEM_TYPE: Record<string, EmployeeSaleCategory> = {
  PRODUCT: "PRODUCT",
  PACKAGE_PURCHASE: "PACKAGE",
  STORED_VALUE_TOP_UP: "STORED_VALUE",
};

function categorySalesFromTransactions(
  transactions: readonly CategoryTransaction[],
): EmployeeCategorySale[] {
  const sales: EmployeeCategorySale[] = [];
  for (const tx of transactions) {
    const items = Array.isArray(tx.items) ? tx.items : [];
    // Mixed therapy checkout already sits in the confirmed therapy total.
    if (items.some((item) => item.type === "SERVICE")) continue;
    const refundStage = str(tx.refund?.stage).trim().toUpperCase();
    const packageRefunded = ["REFUNDED", "COMPLETED"].includes(refundStage);

    const lineByCategory = new Map<EmployeeSaleCategory, number>();
    for (const item of items) {
      const category = CATEGORY_BY_ITEM_TYPE[item.type];
      if (!category) continue;
      if (category === "PACKAGE" && packageRefunded) continue;
      const line = intOrNull(item.line_total_minor) ?? 0;
      lineByCategory.set(
        category,
        (lineByCategory.get(category) ?? 0) + Math.max(0, line),
      );
    }
    const categories = [...lineByCategory.entries()].filter(
      ([, line]) => line > 0,
    );
    const total = intOrNull(tx.total_minor) ?? 0;
    if (categories.length === 0 || total <= 0) continue;

    // Allocate the actual collected total across categories by line share,
    // so order discounts are not double-counted in the employee total.
    const lineTotal = categories.reduce((sum, [, line]) => sum + line, 0);
    let allocated = 0;
    categories.forEach(([category, line], index) => {
      const amount =
        index === categories.length - 1
          ? total - allocated
          : Math.round((total * line) / lineTotal);
      allocated += amount;
      if (amount <= 0) return;
      sales.push({
        staffId: str(tx.created_by_staff_id).trim(),
        category,
        amountMinor: amount,
        completedAt: tx.completed_at,
      });
    });
  }
  return sales;
}

export async function listEmployeeCategorySales(input: {
  bookingDb: SupabaseClient;
  bookingScope: ConfirmationScope;
  financeDb: SupabaseClient | null;
  organizationAppId: string;
  locationAppId: string;
  month: string;
}): Promise<EmployeeCategorySale[]> {
  if (!input.financeDb) {
    throw new Error("Finance 資料庫連線尚未設定，產品／儲值／套票未計入");
  }
  const { startIso, endIso } = taipeiMonthBoundsUtc(input.month);
  const financeScope = await resolveHistoryScope(
    input.financeDb,
    input.organizationAppId,
    [input.locationAppId],
  );
  const financeLocation = financeScope.locations.find(
    (row) => row.app_id === input.locationAppId,
  );
  if (!financeLocation) {
    throw new Error("Finance 找不到這個門市，產品／儲值／套票未計入");
  }

  const [
    bookingTransactions,
    financeTransactions,
    walletLinks,
    stored,
    refunds,
    membershipAliases,
  ] = await Promise.all([
      readCategoryTransactions({
        db: input.bookingDb,
        organizationDbId: input.bookingScope.organizationDbId,
        locationDbId: input.bookingScope.locationDbId,
        startIso,
        endIso,
        finance: false,
      }),
      readCategoryTransactions({
        db: input.financeDb,
        organizationDbId: financeScope.organizationId,
        locationDbId: financeLocation.id,
        startIso,
        endIso,
        finance: true,
      }),
      input.financeDb
        .from("stored_value_ledger_entries")
        .select("transaction_id,effect_key,amount_delta_minor")
        .eq("organization_id", financeScope.organizationId)
        .eq("location_id", financeLocation.id)
        .eq("type", "PAYMENT")
        .like("effect_key", "booking-checkout:%"),
      readFinanceStoredValue(input.financeDb, {
        organizationDbId: financeScope.organizationId,
        locationId: input.locationAppId,
      }),
      readFinanceRefundEvents(
        input.financeDb,
        financeScope.organizationId,
        financeLocation.id,
      ),
      input.bookingDb
        .from("staff_auth_memberships")
        .select("user_id,auth_user_id")
        .eq("organization_id", input.organizationAppId),
    ]);
  if (walletLinks.error) {
    throwQuery("stored_value_ledger_entries", walletLinks.error);
  }
  if (membershipAliases.error) {
    throwQuery("staff_auth_memberships", membershipAliases.error);
  }
  if (refunds.truncated) {
    throw new Error("退款紀錄超過讀取上限，分類統計不顯示不完整總額");
  }
  if (stored.truncated) {
    throw new Error("儲值入帳超過讀取上限，分類統計不顯示不完整總額");
  }
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  const unassignedInMonth = stored.unassigned.filter((entry) => {
    const at = Date.parse(entry.completedAt);
    return at >= startMs && at < endMs;
  });
  if (unassignedInMonth.length > 0) {
    throw new Error(
      "有儲值入帳無法歸屬門市，分類統計不顯示不完整總額",
    );
  }

  // A Finance wallet mirror of a Booking checkout is the same money.
  const mirrors = financeWalletMirrors(
    bookingTransactions as never[],
    financeTransactions as never[],
    (walletLinks.data ?? []) as never[],
  );
  const sales = categorySalesFromTransactions([
    ...bookingTransactions,
    ...financeTransactions.filter((tx) => !mirrors.has(tx.id)),
  ]);

  // Partial oil/course-bag refunds keep the original product sale COMPLETED,
  // so deduct them in the refund period (finance basis) against the original
  // handler. Package refunds and stored-value reversals are already excluded
  // above; deducting those events again would double-count.
  const productRefunds = refunds.events.filter((event) => {
    const at = Date.parse(event.refundedAt);
    return (
      at >= startMs &&
      at < endMs &&
      (event.source === "oil" || event.source === "course") &&
      event.deductedMinor > 0
    );
  });
  if (productRefunds.length > 0) {
    const originalIds = [
      ...new Set(
        productRefunds.map((event) => event.originalTransactionId).filter(Boolean),
      ),
    ];
    const originalStaffById = new Map<string, string>();
    if (originalIds.length > 0) {
      const originals = await input.financeDb
        .from("transactions")
        .select("id,created_by_staff_id")
        .eq("organization_id", financeScope.organizationId)
        .eq("location_id", financeLocation.id)
        .in("id", originalIds);
      if (originals.error) throwQuery("transactions", originals.error);
      for (const row of (originals.data ?? []) as Row[]) {
        originalStaffById.set(str(row.id), str(row.created_by_staff_id).trim());
      }
    }
    for (const event of productRefunds) {
      sales.push({
        staffId: originalStaffById.get(event.originalTransactionId) ?? "",
        category: "PRODUCT",
        amountMinor: -event.deductedMinor,
        completedAt: event.refundedAt,
        countDelta: 0,
      });
    }
  }

  for (const entry of stored.entries) {
    const at = Date.parse(entry.completedAt);
    if (at < startMs || at >= endMs) continue;
    sales.push({
      staffId: entry.createdByStaffId.trim(),
      category: "STORED_VALUE",
      amountMinor: entry.topUpMinor + entry.bagMinor,
      completedAt: entry.completedAt,
    });
  }
  // Some checkout bridges record the Auth UUID instead of the operational
  // staff id (notably package checkout). Normalize through the membership
  // table so those sales land on the roster employee, not an unknown row.
  const staffIdByAuthId = new Map<string, string>();
  for (const row of (membershipAliases.data ?? []) as Row[]) {
    const authId = str(row.auth_user_id).trim();
    const staffId = str(row.user_id).trim();
    if (authId && staffId) staffIdByAuthId.set(authId, staffId);
  }
  return sales.map((sale) => ({
    ...sale,
    staffId: staffIdByAuthId.get(sale.staffId) ?? sale.staffId,
  }));
}

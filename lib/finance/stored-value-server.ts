/**
 * Server-only Finance stored-value collected read.
 *
 * stored_value_ledger_entries and ticket_stored_value_purchases live in
 * the Finance Supabase project, while the browser client is connected
 * to Booking/auth, so this read runs here with the dedicated Finance
 * server client after the route has validated staff membership, role
 * (OWNER/MANAGER/ACCOUNTANT), organization and location. The Finance
 * client is service_role and bypasses RLS, so the route's checks are
 * the permission boundary; only the requested location's entries (plus
 * an aggregate unassigned list without customer detail) are returned.
 *
 * Attribution: ledger rows carry location_id; ticket purchases have no
 * location column and legacy ledger rows may have none. Location-less
 * money is attributed only when the organization has exactly one
 * location; with multiple locations it is reported as unassigned and
 * excluded from totals rather than guessed into a store.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  manualReceiptMethod,
  mapStoredValuePaymentMethod,
  type FinanceStoredValueEntry,
  type FinanceStoredValueUnassigned,
} from "./stored-value";

export const FINANCE_STORED_VALUE_SERVER_LIMIT = 20000;
const PAGE_SIZE = 1000;

const LEDGER_COLUMNS =
  "id, type, amount_delta_minor, reason, transaction_id, reverses_entry_id, " +
  "location_id, customer_id, created_by_staff_id, created_at, " +
  "customer:customers!stored_value_ledger_entries_customer_id_fkey(id,app_id,full_name)";
const PURCHASE_COLUMNS =
  "id, top_up_amount, bag_price, total_amount, payment_method, status, " +
  "ticket_name, created_by, created_at";

type QueryResult = {
  data: unknown;
  error: { message: string; code?: string } | null;
};

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function intOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  return null;
}

function throwQueryError(action: string, error: { message: string; code?: string }): never {
  throw Object.assign(new Error(`${action}: ${error.message}`), { code: error.code });
}

async function readPages(
  action: string,
  fetchPage: (offset: number) => PromiseLike<QueryResult>,
): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const rows: Record<string, unknown>[] = [];
  let truncated = false;
  for (let offset = 0; offset < FINANCE_STORED_VALUE_SERVER_LIMIT; offset += PAGE_SIZE) {
    const result = await fetchPage(offset);
    if (result.error) throwQueryError(action, result.error);
    if (!Array.isArray(result.data)) throw new Error(`${action}: 儲值入帳資料格式不正確`);
    for (const row of result.data) {
      if (!row || typeof row !== "object") {
        throw new Error(`${action}: 儲值入帳資料格式不正確`);
      }
      rows.push(row as Record<string, unknown>);
    }
    if (result.data.length < PAGE_SIZE) break;
    if (offset + PAGE_SIZE >= FINANCE_STORED_VALUE_SERVER_LIMIT) truncated = true;
  }
  return { rows, truncated };
}

export type FinanceStoredValueScope = {
  organizationDbId: string;
  /** Requested location app_id (already validated by the route). */
  locationId: string;
};

export async function readFinanceStoredValue(
  db: SupabaseClient,
  scope: FinanceStoredValueScope,
): Promise<{
  entries: FinanceStoredValueEntry[];
  unassigned: FinanceStoredValueUnassigned[];
  truncated: boolean;
}> {
  // Every organization location, to map ledger location_id and to decide
  // whether location-less money may be attributed to the single store.
  const locationsResult = (await db
    .from("locations")
    .select("id, app_id")
    .eq("organization_id", scope.organizationDbId)) as QueryResult;
  if (locationsResult.error) throwQueryError("locations select", locationsResult.error);
  if (!Array.isArray(locationsResult.data)) {
    throw new Error("locations: 儲值入帳資料格式不正確");
  }
  const locationAppIdByDbId = new Map<string, string>();
  for (const row of locationsResult.data as Record<string, unknown>[]) {
    if (str(row.id) && str(row.app_id)) locationAppIdByDbId.set(str(row.id), str(row.app_id));
  }
  const singleLocationAppId =
    locationsResult.data.length === 1
      ? str((locationsResult.data[0] as Record<string, unknown>).app_id) || null
      : null;

  const [ledger, purchases] = await Promise.all([
    readPages("stored_value_ledger_entries select", (offset) =>
      db
        .from("stored_value_ledger_entries")
        .select(LEDGER_COLUMNS)
        .eq("organization_id", scope.organizationDbId)
        .in("type", ["TOP_UP", "REVERSAL"])
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1) as PromiseLike<QueryResult>,
    ),
    readPages("ticket_stored_value_purchases select", (offset) =>
      db
        .from("ticket_stored_value_purchases")
        .select(PURCHASE_COLUMNS)
        .eq("organization_id", scope.organizationDbId)
        .in("status", ["pending_draw", "active"])
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1) as PromiseLike<QueryResult>,
    ),
  ]);

  const entries: FinanceStoredValueEntry[] = [];
  const unassigned: FinanceStoredValueUnassigned[] = [];

  // REVERSAL deltas net against the TOP_UP they reverse, wherever the
  // reversal row itself was recorded.
  const reversalDeltaByEntryId = new Map<string, number>();
  for (const row of ledger.rows) {
    if (str(row.type) !== "REVERSAL") continue;
    const target = str(row.reverses_entry_id);
    const delta = intOrNull(row.amount_delta_minor);
    if (!target || delta == null) continue;
    reversalDeltaByEntryId.set(target, (reversalDeltaByEntryId.get(target) ?? 0) + delta);
  }

  for (const row of ledger.rows) {
    if (str(row.type) !== "TOP_UP") continue;
    // Already represented by its transaction; never count twice.
    if (str(row.transaction_id)) continue;
    const amount = intOrNull(row.amount_delta_minor);
    const createdAt = str(row.created_at);
    if (!str(row.id) || amount == null || !createdAt || Number.isNaN(Date.parse(createdAt))) {
      throw new Error("stored_value_ledger_entries: 儲值入帳資料格式不正確");
    }
    const net = amount + (reversalDeltaByEntryId.get(str(row.id)) ?? 0);
    if (net <= 0) continue; // fully reversed (or never collected)
    const method = manualReceiptMethod(row.reason);
    if (!method) {
      // Collected-looking top-up without a manual-receipt method: do not
      // guess a tender or silently drop it; surface it as unclassified.
      unassigned.push({
        completedAt: createdAt,
        amountMinor: net,
        source: "ledger_top_up",
        reason: "unknown_reason",
      });
      continue;
    }
    const locationDbId = str(row.location_id);
    let attributedAppId: string | null = null;
    if (locationDbId) {
      attributedAppId = locationAppIdByDbId.get(locationDbId) ?? null;
      if (!attributedAppId) {
        unassigned.push({
          completedAt: createdAt,
          amountMinor: net,
          source: "ledger_top_up",
          reason: "unknown_location",
        });
        continue;
      }
    } else if (singleLocationAppId) {
      attributedAppId = singleLocationAppId;
    } else {
      unassigned.push({
        completedAt: createdAt,
        amountMinor: net,
        source: "ledger_top_up",
        reason: "no_location_multi_store",
      });
      continue;
    }
    if (attributedAppId !== scope.locationId) continue; // another store's money
    const customer =
      row.customer && typeof row.customer === "object"
        ? (row.customer as Record<string, unknown>)
        : null;
    entries.push({
      id: str(row.id),
      source: "ledger_top_up",
      completedAt: createdAt,
      customerId: str(customer?.app_id),
      customerName: str(customer?.full_name),
      createdByStaffId: str(row.created_by_staff_id),
      topUpMinor: net,
      bagMinor: 0,
      paymentMethod: method,
      bagName: "",
    });
  }

  for (const row of purchases.rows) {
    // pending_draw / active only (returned excluded in the query and here).
    const status = str(row.status);
    if (status !== "pending_draw" && status !== "active") continue;
    const topUp = intOrNull(row.top_up_amount);
    const bag = intOrNull(row.bag_price);
    const total = intOrNull(row.total_amount);
    const createdAt = str(row.created_at);
    const method = mapStoredValuePaymentMethod(row.payment_method);
    if (
      !str(row.id) ||
      topUp == null ||
      topUp <= 0 ||
      bag == null ||
      bag < 0 ||
      total == null ||
      total !== topUp + bag ||
      !createdAt ||
      Number.isNaN(Date.parse(createdAt)) ||
      !method
    ) {
      throw new Error("ticket_stored_value_purchases: 儲值入帳資料格式不正確");
    }
    // No location column: only a single-location organization may
    // attribute the purchase to that store.
    if (!singleLocationAppId) {
      unassigned.push({
        completedAt: createdAt,
        amountMinor: total,
        source: "ticket_purchase",
        reason: "no_location_multi_store",
      });
      continue;
    }
    if (singleLocationAppId !== scope.locationId) continue;
    entries.push({
      id: str(row.id),
      source: "ticket_purchase",
      completedAt: createdAt,
      customerId: "",
      customerName: "",
      createdByStaffId: str(row.created_by),
      topUpMinor: topUp,
      bagMinor: bag,
      paymentMethod: method,
      bagName: str(row.ticket_name) ? `儲值福袋（${str(row.ticket_name)}）` : "儲值福袋",
    });
  }

  entries.sort((a, b) => a.completedAt.localeCompare(b.completedAt));
  unassigned.sort((a, b) => a.completedAt.localeCompare(b.completedAt));
  return {
    entries,
    unassigned,
    truncated: ledger.truncated || purchases.truncated,
  };
}

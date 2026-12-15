/**
 * Finance Smart Center analytics — server-only, read-only.
 *
 * Column provenance (grep-proven select/insert fields in this codebase;
 * nothing here is guessed from the audit alone):
 * - stored_value_accounts: id,customer_id,status,currency,created_at,
 *   updated_at (app/api/staff/stored-value/overview/route.ts)
 * - stored_value_ledger_entries: id,account_id,customer_id,type,
 *   amount_delta_minor,created_at,location_id,transaction_id,
 *   reverses_entry_id (overview route; lib/finance/stored-value-server.ts)
 * - customer_packages: id,customer_id,name_snapshot,
 *   session_count_snapshot,purchase_transaction_id and
 *   package_ledger_entries: id,customer_package_id,customer_id,type,
 *   session_delta,transaction_id,created_at
 *   (app/api/staff/stored-value/customer-detail/route.ts)
 * - ticket_game_activities: id,name,game_type,status,participation,
 *   bag_price,top_up_amount,draw_mode,starts_on,ends_on,updated_at;
 *   ticket_draw_qualifications: id,activity_id,status,won_ticket_name,
 *   created_at,drawn_at,cancelled_at; ticket_wallet_entries:
 *   id,ticket_definition_id,activity_id,status,remaining_uses,
 *   remaining_balance,created_at; ticket_redemptions:
 *   id,wallet_entry_id,kind,original_total,discount_total,payable_total,
 *   uses_consumed,balance_consumed,status,created_at
 *   (app/api/staff/tickets/route.ts select("*") + row/insert fields)
 * - customers: id,status,membership_tier,is_vip,source,created_at
 *   (customer-detail route select list)
 * - locations: id,app_id (lib/finance/stored-value-server.ts)
 *
 * NOT proven in this working copy, therefore never selected:
 * member_points_* (no grep hit at all), treatments (no table access),
 * appointments beyond id/app_id/organization_id (production-transaction-
 * history.ts) — insufficient for period/status/location analytics, so
 * those sections are unavailable instead of guessed. customer_packages
 * price/status/expiry are likewise unproven, so package liability is
 * reported in sessions only, never monetised.
 *
 * Fail-closed: any query error, malformed row, or bounded-read truncation
 * makes the whole affected section unavailable (never a partial total
 * presented as complete, never zero-as-complete). Tables without a proven
 * location_id are organisation-scoped and labelled scope:"organization".
 * The Finance client is service_role and bypasses RLS; the route's role /
 * organisation / location checks are the permission boundary.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const SMART_ANALYTICS_MAX_ROWS_PER_TABLE = 20000;
const PAGE_SIZE = 1000;

export type SmartAnalyticsScope = {
  organizationDbId: string;
  locationDbId: string;
  /** Requested location app_id (validated by the route). */
  locationId: string;
  startYmd: string;
  endYmd: string;
};

type Row = Record<string, unknown>;
type Section<T> =
  | ({ availability: "ready"; scope: "location" | "organization" | "mixed"; source: string } & T)
  | { availability: "unavailable"; scope: "location" | "organization" | "mixed"; source: string; message: string };

export type SmartAnalyticsResult = {
  availability: "ready" | "partial" | "unavailable";
  message?: string;
  generatedAt: string;
  period: { startYmd: string; endYmd: string; timezone: "Asia/Taipei" };
  appointments: Section<Record<string, never>>;
  treatments: Section<Record<string, never>>;
  liabilities: Section<{
    storedValue: {
      accountCount: number;
      activeAccountCount: number;
      /** SUM(amount_delta_minor) for created_at < period start (org). */
      openingBalanceMinor: number;
      /** SUM(amount_delta_minor) inside the period (org). */
      periodDeltaMinor: number;
      /** opening + periodDelta; balance as of period end (org). */
      closingBalanceMinor: number;
      /** Period delta on rows whose location_id is the requested store. */
      locationPeriodDeltaMinor: number;
      /** Period delta on rows with no location_id (never guessed). */
      unassignedPeriodDeltaMinor: number;
      /** Period delta on rows belonging to other stores. */
      otherLocationPeriodDeltaMinor: number;
      locationCount: number;
      /** Per-type period sums (org): TOP_UP/PAYMENT/REFUND/REVERSAL/other. */
      periodByType: Record<string, { count: number; amountDeltaMinor: number }>;
      /** -SUM(PAYMENT delta in period): stored value consumed (non-cash). */
      periodPaymentValueMinor: number;
      locationPeriodPaymentValueMinor: number;
    };
    packages: {
      packageCount: number;
      /** SUM(session_delta) before period / in period / as of period end. */
      openingSessions: number;
      periodSessionDelta: number;
      closingSessions: number;
      periodPurchaseSessions: number;
      /** -SUM(session_delta) for REDEMPTION rows in period. */
      periodRedeemedSessions: number;
      periodByType: Record<string, { count: number; sessionDelta: number }>;
      /** Sessions only: package price/status columns are unproven here. */
      monetised: false;
    };
  }>;
  activities: Section<{
    activityCount: number;
    activitiesByStatus: Record<string, number>;
    qualifications: {
      createdInPeriod: number;
      byStatus: Record<string, number>;
      drawnInPeriod: number;
      cancelledInPeriod: number;
      /** drawn / (drawn + cancelled + pending…) as created-in-period funnel. */
      drawRate: number | null;
    };
    wallet: {
      issuedInPeriod: number;
      issuedByStatus: Record<string, number>;
      /** Current-status snapshot (not as-of period end). */
      availableNow: number;
      availableRemainingUses: number;
      availableRemainingBalanceMinor: number;
    };
    redemptions: {
      redeemedInPeriod: number;
      returnedInPeriod: number;
      /** SUM(discount_total) for status=redeemed in period; returned excluded. */
      discountTotalMinor: number;
      originalTotalMinor: number;
      payableTotalMinor: number;
      usesConsumed: number;
      balanceConsumedMinor: number;
    };
    byActivity: Array<{
      activityId: string;
      name: string;
      gameType: string;
      status: string;
      startsOn: string | null;
      endsOn: string | null;
      qualificationsCreatedInPeriod: number;
      qualificationsByStatus: Record<string, number>;
      walletIssuedInPeriod: number;
      redemptionDiscountMinor: number;
    }>;
  }>;
  members: Section<{
    customerCountAsOfPeriodEnd: number;
    newInPeriod: number;
    byStatus: Record<string, number>;
    byMembershipTier: Record<string, number>;
    bySource: Record<string, number>;
    vipCount: number;
    points: { availability: "unavailable"; scope: "organization"; message: string };
  }>;
  reconciliation: Section<{
    checks: Array<{ key: string; ok: boolean; detail: string }>;
    allOk: boolean;
  }>;
  truncation: { truncated: boolean; tables: string[]; maxRowsPerTable: number };
};

const unavailable = <T>(
  scope: "location" | "organization" | "mixed",
  source: string,
  message: string,
): Section<T> => ({ availability: "unavailable", scope, source, message });

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}
function int(v: unknown): number | null {
  if (typeof v === "number" && Number.isSafeInteger(v)) return v;
  if (typeof v === "string" && /^-?\d+$/.test(v)) {
    const n = Number.parseInt(v, 10);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}
function reqInt(row: Row, key: string, table: string): number {
  const n = int(row[key]);
  if (n == null) throw new Error(`${table}.${key} 格式不正確`);
  return n;
}
function reqStr(row: Row, key: string, table: string): string {
  const s = str(row[key]);
  if (!s) throw new Error(`${table}.${key} 格式不正確`);
  return s;
}
function reqTime(row: Row, key: string, table: string): number {
  const s = reqStr(row, key, table);
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error(`${table}.${key} 格式不正確`);
  return t;
}
function bump(map: Record<string, number>, key: string, by = 1) {
  map[key || "(未填)"] = (map[key || "(未填)"] ?? 0) + by;
}

/** Asia/Taipei business-day bounds as UTC instants: [start, endExclusive). */
export function taipeiPeriodBounds(startYmd: string, endYmd: string) {
  const startMs = Date.parse(`${startYmd}T00:00:00+08:00`);
  const endDayMs = Date.parse(`${endYmd}T00:00:00+08:00`);
  if (Number.isNaN(startMs) || Number.isNaN(endDayMs)) throw new Error("期間格式不正確");
  return { startMs, endExclusiveMs: endDayMs + 24 * 60 * 60 * 1000 };
}

type ReadOutcome = { rows: Row[]; truncated: boolean };

async function readTable(
  db: SupabaseClient,
  table: string,
  columns: string,
  orgDbId: string,
  maxRows: number,
  dateFilter?: { column: string; ltIso: string },
): Promise<ReadOutcome> {
  const rows: Row[] = [];
  const pageSize = Math.min(PAGE_SIZE, maxRows);
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    let q = db.from(table).select(columns).eq("organization_id", orgDbId);
    if (dateFilter) q = q.lt(dateFilter.column, dateFilter.ltIso);
    const result = (await q
      .order("id", { ascending: true })
      .range(offset, Math.min(offset + pageSize, maxRows) - 1)) as {
      data: unknown;
      error: { message?: string; code?: string } | null;
    };
    if (result.error) {
      throw Object.assign(new Error(`${table}: ${result.error.message ?? "查詢失敗"}`), {
        code: result.error.code,
      });
    }
    if (!Array.isArray(result.data)) throw new Error(`${table}: 資料格式不正確`);
    for (const row of result.data) {
      if (!row || typeof row !== "object") throw new Error(`${table}: 資料格式不正確`);
      rows.push(row as Row);
    }
    if (result.data.length < pageSize) return { rows, truncated: false };
    if (offset + pageSize >= maxRows) return { rows, truncated: true };
  }
  return { rows, truncated: true };
}

export async function readSmartAnalytics(
  db: SupabaseClient,
  scope: SmartAnalyticsScope,
  options: { now?: Date; maxRowsPerTable?: number } = {},
): Promise<SmartAnalyticsResult> {
  const maxRows = options.maxRowsPerTable ?? SMART_ANALYTICS_MAX_ROWS_PER_TABLE;
  const { startMs, endExclusiveMs } = taipeiPeriodBounds(scope.startYmd, scope.endYmd);
  const endExclusiveIso = new Date(endExclusiveMs).toISOString();
  const inPeriod = (t: number) => t >= startMs && t < endExclusiveMs;
  const truncatedTables: string[] = [];

  const read = async (
    table: string,
    columns: string,
    dateColumn?: string,
  ): Promise<Row[]> => {
    const outcome = await readTable(
      db, table, columns, scope.organizationDbId, maxRows,
      dateColumn ? { column: dateColumn, ltIso: endExclusiveIso } : undefined,
    );
    if (outcome.truncated) {
      truncatedTables.push(table);
      throw new Error(`${table} 超過單表讀取上限 ${maxRows} 筆，為避免不完整總額，本段不顯示`);
    }
    return outcome.rows;
  };

  const appointments = unavailable<Record<string, never>>(
    "location", "finance:appointments",
    "預約分析尚不可用：本工作副本僅證明 Finance appointments 的 id/app_id/organization_id，starts_at/status/location_id 未經程式證明，不猜欄位（Booking 預約亦無已證明的 server helper 可安全重用）。",
  );
  const treatments = unavailable<Record<string, never>>(
    "location", "finance:treatments",
    "療程分析尚不可用：本工作副本無 treatments 表的欄位程式證據，不猜欄位。",
  );

  let liabilities: SmartAnalyticsResult["liabilities"];
  let storedCheck: { opening: number; delta: number; closing: number } | null = null;
  let packageCheck: { opening: number; delta: number; closing: number } | null = null;
  try {
    const [locations, accounts, ledger, packages, packageLedger] = await Promise.all([
      read("locations", "id,app_id"),
      read("stored_value_accounts", "id,customer_id,status,currency,created_at,updated_at"),
      read(
        "stored_value_ledger_entries",
        "id,account_id,customer_id,type,amount_delta_minor,created_at,location_id,transaction_id,reverses_entry_id",
        "created_at",
      ),
      read("customer_packages", "id,customer_id,name_snapshot,session_count_snapshot,purchase_transaction_id"),
      read(
        "package_ledger_entries",
        "id,customer_package_id,customer_id,type,session_delta,transaction_id,created_at",
        "created_at",
      ),
    ]);
    for (const a of accounts) {
      reqStr(a, "id", "stored_value_accounts");
      reqStr(a, "customer_id", "stored_value_accounts");
      reqStr(a, "status", "stored_value_accounts");
    }
    for (const p of packages) {
      reqStr(p, "id", "customer_packages");
      reqStr(p, "customer_id", "customer_packages");
      reqInt(p, "session_count_snapshot", "customer_packages");
    }
    let opening = 0, delta = 0, locDelta = 0, unassignedDelta = 0, otherDelta = 0;
    let paymentValue = 0, locPaymentValue = 0;
    const byType: Record<string, { count: number; amountDeltaMinor: number }> = {};
    for (const row of ledger) {
      const amount = reqInt(row, "amount_delta_minor", "stored_value_ledger_entries");
      const t = reqTime(row, "created_at", "stored_value_ledger_entries");
      reqStr(row, "id", "stored_value_ledger_entries");
      const type = reqStr(row, "type", "stored_value_ledger_entries");
      if (t < startMs) { opening += amount; continue; }
      if (!inPeriod(t)) continue; // unreachable given lt filter; defensive
      delta += amount;
      const bucket = (byType[type] ??= { count: 0, amountDeltaMinor: 0 });
      bucket.count += 1;
      bucket.amountDeltaMinor += amount;
      const loc = str(row.location_id);
      if (!loc) unassignedDelta += amount;
      else if (loc === scope.locationDbId) locDelta += amount;
      else otherDelta += amount;
      if (type === "PAYMENT") {
        paymentValue += -amount;
        if (loc === scope.locationDbId) locPaymentValue += -amount;
      }
    }
    let pOpening = 0, pDelta = 0, pPurchase = 0, pRedeemed = 0;
    const pByType: Record<string, { count: number; sessionDelta: number }> = {};
    for (const row of packageLedger) {
      const sessions = reqInt(row, "session_delta", "package_ledger_entries");
      const t = reqTime(row, "created_at", "package_ledger_entries");
      const type = reqStr(row, "type", "package_ledger_entries");
      if (t < startMs) { pOpening += sessions; continue; }
      if (!inPeriod(t)) continue;
      pDelta += sessions;
      const bucket = (pByType[type] ??= { count: 0, sessionDelta: 0 });
      bucket.count += 1;
      bucket.sessionDelta += sessions;
      if (type === "PURCHASE") pPurchase += sessions;
      if (type === "REDEMPTION") pRedeemed += -sessions;
    }
    storedCheck = { opening, delta, closing: opening + delta };
    packageCheck = { opening: pOpening, delta: pDelta, closing: pOpening + pDelta };
    liabilities = {
      availability: "ready",
      scope: "mixed",
      source: "finance:stored_value_accounts+stored_value_ledger_entries+customer_packages+package_ledger_entries",
      storedValue: {
        accountCount: accounts.length,
        activeAccountCount: accounts.filter((a) => str(a.status) === "ACTIVE").length,
        openingBalanceMinor: opening,
        periodDeltaMinor: delta,
        closingBalanceMinor: opening + delta,
        locationPeriodDeltaMinor: locDelta,
        unassignedPeriodDeltaMinor: unassignedDelta,
        otherLocationPeriodDeltaMinor: otherDelta,
        locationCount: locations.length,
        periodByType: byType,
        periodPaymentValueMinor: paymentValue,
        locationPeriodPaymentValueMinor: locPaymentValue,
      },
      packages: {
        packageCount: packages.length,
        openingSessions: pOpening,
        periodSessionDelta: pDelta,
        closingSessions: pOpening + pDelta,
        periodPurchaseSessions: pPurchase,
        periodRedeemedSessions: pRedeemed,
        periodByType: pByType,
        monetised: false,
      },
    };
  } catch (error) {
    liabilities = unavailable(
      "mixed",
      "finance:stored_value_accounts+stored_value_ledger_entries+customer_packages+package_ledger_entries",
      `預收負債尚不可用（不是 NT$0）：${error instanceof Error ? error.message : "讀取失敗"}`,
    );
  }

  let activities: SmartAnalyticsResult["activities"];
  let activityChecks: Array<{ key: string; ok: boolean; detail: string }> = [];
  try {
    const [activityRows, qualifications, wallet, redemptions] = await Promise.all([
      read("ticket_game_activities", "id,name,game_type,status,participation,bag_price,top_up_amount,draw_mode,starts_on,ends_on,updated_at"),
      read("ticket_draw_qualifications", "id,activity_id,status,won_ticket_name,created_at,drawn_at,cancelled_at", "created_at"),
      read("ticket_wallet_entries", "id,ticket_definition_id,activity_id,status,remaining_uses,remaining_balance,created_at"),
      read("ticket_redemptions", "id,wallet_entry_id,kind,original_total,discount_total,payable_total,uses_consumed,balance_consumed,status,created_at", "created_at"),
    ]);
    const byStatus: Record<string, number> = {};
    for (const a of activityRows) {
      reqStr(a, "id", "ticket_game_activities");
      bump(byStatus, reqStr(a, "status", "ticket_game_activities"));
    }
    const qByStatus: Record<string, number> = {};
    const qByActivity = new Map<string, { total: number; byStatus: Record<string, number> }>();
    let qCreated = 0, qDrawnInPeriod = 0, qCancelledInPeriod = 0;
    for (const q of qualifications) {
      const t = reqTime(q, "created_at", "ticket_draw_qualifications");
      const status = reqStr(q, "status", "ticket_draw_qualifications");
      const activityId = reqStr(q, "activity_id", "ticket_draw_qualifications");
      if (str(q.drawn_at) && inPeriod(Date.parse(str(q.drawn_at)))) qDrawnInPeriod += 1;
      if (str(q.cancelled_at) && inPeriod(Date.parse(str(q.cancelled_at)))) qCancelledInPeriod += 1;
      if (!inPeriod(t)) continue;
      qCreated += 1;
      bump(qByStatus, status);
      const entry = qByActivity.get(activityId) ?? { total: 0, byStatus: {} };
      entry.total += 1;
      bump(entry.byStatus, status);
      qByActivity.set(activityId, entry);
    }
    const walletActivity = new Map<string, string>();
    const issuedByStatus: Record<string, number> = {};
    const issuedByActivity = new Map<string, number>();
    let issued = 0, availableNow = 0, availableUses = 0, availableBalance = 0;
    for (const w of wallet) {
      const id = reqStr(w, "id", "ticket_wallet_entries");
      const status = reqStr(w, "status", "ticket_wallet_entries");
      const t = reqTime(w, "created_at", "ticket_wallet_entries");
      walletActivity.set(id, str(w.activity_id));
      if (status === "available") {
        availableNow += 1;
        availableUses += w.remaining_uses == null ? 0 : reqInt(w, "remaining_uses", "ticket_wallet_entries");
        availableBalance += w.remaining_balance == null ? 0 : reqInt(w, "remaining_balance", "ticket_wallet_entries");
      }
      if (!inPeriod(t)) continue;
      issued += 1;
      bump(issuedByStatus, status);
      if (str(w.activity_id)) bump2(issuedByActivity, str(w.activity_id));
    }
    let redeemed = 0, returned = 0, discount = 0, original = 0, payable = 0, uses = 0, balance = 0;
    const discountByActivity = new Map<string, number>();
    for (const r of redemptions) {
      const t = reqTime(r, "created_at", "ticket_redemptions");
      const status = reqStr(r, "status", "ticket_redemptions");
      if (!inPeriod(t)) continue;
      if (status === "returned") { returned += 1; continue; }
      if (status !== "redeemed") continue;
      redeemed += 1;
      const d = reqInt(r, "discount_total", "ticket_redemptions");
      discount += d;
      original += reqInt(r, "original_total", "ticket_redemptions");
      payable += reqInt(r, "payable_total", "ticket_redemptions");
      uses += reqInt(r, "uses_consumed", "ticket_redemptions");
      balance += reqInt(r, "balance_consumed", "ticket_redemptions");
      const activityId = walletActivity.get(str(r.wallet_entry_id));
      if (activityId) discountByActivity.set(activityId, (discountByActivity.get(activityId) ?? 0) + d);
    }
    const drawn = qByStatus["drawn"] ?? 0;
    activities = {
      availability: "ready",
      scope: "organization",
      source: "finance:ticket_game_activities+ticket_draw_qualifications+ticket_wallet_entries+ticket_redemptions",
      activityCount: activityRows.length,
      activitiesByStatus: byStatus,
      qualifications: {
        createdInPeriod: qCreated,
        byStatus: qByStatus,
        drawnInPeriod: qDrawnInPeriod,
        cancelledInPeriod: qCancelledInPeriod,
        drawRate: qCreated > 0 ? drawn / qCreated : null,
      },
      wallet: {
        issuedInPeriod: issued,
        issuedByStatus,
        availableNow,
        availableRemainingUses: availableUses,
        availableRemainingBalanceMinor: availableBalance,
      },
      redemptions: {
        redeemedInPeriod: redeemed,
        returnedInPeriod: returned,
        discountTotalMinor: discount,
        originalTotalMinor: original,
        payableTotalMinor: payable,
        usesConsumed: uses,
        balanceConsumedMinor: balance,
      },
      byActivity: activityRows.map((a) => {
        const id = str(a.id);
        const q = qByActivity.get(id);
        return {
          activityId: id,
          name: str(a.name),
          gameType: str(a.game_type),
          status: str(a.status),
          startsOn: str(a.starts_on) || null,
          endsOn: str(a.ends_on) || null,
          qualificationsCreatedInPeriod: q?.total ?? 0,
          qualificationsByStatus: q?.byStatus ?? {},
          walletIssuedInPeriod: issuedByActivity.get(id) ?? 0,
          redemptionDiscountMinor: discountByActivity.get(id) ?? 0,
        };
      }),
    };
    activityChecks = [
      {
        key: "qualifications_status_sum",
        ok: Object.values(qByStatus).reduce((s, n) => s + n, 0) === qCreated,
        detail: "期間新增資格數 = 各狀態加總",
      },
      {
        key: "wallet_issued_status_sum",
        ok: Object.values(issuedByStatus).reduce((s, n) => s + n, 0) === issued,
        detail: "期間發券數 = 各狀態加總",
      },
      {
        key: "redemption_original_minus_discount",
        ok: original - discount === payable,
        detail: "核銷原價 − 折扣 = 應付（僅 status=redeemed）",
      },
    ];
  } catch (error) {
    activities = unavailable(
      "organization",
      "finance:ticket_game_activities+ticket_draw_qualifications+ticket_wallet_entries+ticket_redemptions",
      `活動／票券分析尚不可用（不是 0）：${error instanceof Error ? error.message : "讀取失敗"}`,
    );
  }

  let members: SmartAnalyticsResult["members"];
  try {
    const customers = await read(
      "customers", "id,status,membership_tier,is_vip,source,created_at", "created_at",
    );
    const byStatus: Record<string, number> = {};
    const byTier: Record<string, number> = {};
    const bySource: Record<string, number> = {};
    let newInPeriod = 0, vip = 0;
    for (const c of customers) {
      reqStr(c, "id", "customers");
      const t = reqTime(c, "created_at", "customers");
      bump(byStatus, str(c.status));
      bump(byTier, str(c.membership_tier));
      bump(bySource, str(c.source));
      if (c.is_vip === true) vip += 1;
      if (inPeriod(t)) newInPeriod += 1;
    }
    members = {
      availability: "ready",
      scope: "organization",
      source: "finance:customers",
      customerCountAsOfPeriodEnd: customers.length,
      newInPeriod,
      byStatus,
      byMembershipTier: byTier,
      bySource,
      vipCount: vip,
      points: {
        availability: "unavailable",
        scope: "organization",
        message: "點數分析尚不可用：本工作副本無 member_points_* 欄位程式證據，不猜欄位。",
      },
    };
  } catch (error) {
    members = unavailable(
      "organization", "finance:customers",
      `會員分析尚不可用（不是 0）：${error instanceof Error ? error.message : "讀取失敗"}`,
    );
  }

  const checks: Array<{ key: string; ok: boolean; detail: string }> = [];
  if (storedCheck) {
    checks.push({
      key: "stored_value_opening_plus_delta",
      ok: storedCheck.opening + storedCheck.delta === storedCheck.closing,
      detail: "儲值期初 + 期間異動 = 期末餘額（組織）",
    });
  }
  if (packageCheck) {
    checks.push({
      key: "package_opening_plus_delta",
      ok: packageCheck.opening + packageCheck.delta === packageCheck.closing,
      detail: "套票期初堂數 + 期間異動 = 期末堂數（組織）",
    });
  }
  checks.push(...activityChecks);
  const reconciliation: SmartAnalyticsResult["reconciliation"] = checks.length
    ? {
        availability: "ready",
        scope: "mixed",
        source: "derived:liabilities+activities",
        checks,
        allOk: checks.every((c) => c.ok),
      }
    : unavailable("mixed", "derived:liabilities+activities", "對帳尚不可用：負債與活動段皆不可用，無可核對數字。");

  const sections = [appointments, treatments, liabilities, activities, members, reconciliation];
  const readyCount = sections.filter((s) => s.availability === "ready").length;
  return {
    availability: readyCount === sections.length ? "ready" : readyCount === 0 ? "unavailable" : "partial",
    ...(readyCount < sections.length
      ? { message: "部分段落尚不可用，請看各段 message；不可用段落不是 0。" }
      : {}),
    generatedAt: (options.now ?? new Date()).toISOString(),
    period: { startYmd: scope.startYmd, endYmd: scope.endYmd, timezone: "Asia/Taipei" },
    appointments,
    treatments,
    liabilities,
    activities,
    members,
    reconciliation,
    truncation: {
      truncated: truncatedTables.length > 0,
      tables: [...new Set(truncatedTables)],
      maxRowsPerTable: maxRows,
    },
  };
}

function bump2(map: Map<string, number>, key: string) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

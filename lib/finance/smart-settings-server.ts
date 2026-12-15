/**
 * Server-only Finance smart-center settings read/write.
 *
 * finance_* tables live in the Finance Supabase project; the browser client
 * is connected to Booking/auth, so all access goes through the settings
 * route, which validates membership (read OWNER/MANAGER/ACCOUNTANT, write
 * OWNER/MANAGER, non-OWNER location scope, organization-shared rows
 * OWNER-only) and passes validated uuids + the operational staff id here.
 * The Finance client is service_role and bypasses RLS, so route checks are
 * the boundary; RLS select policies are defence in depth. No deletes:
 * settings rows are archived (is_active/archived_at), snapshots and the
 * audit log are append-only. Missing tables throw a 503 unavailable error —
 * callers must not present zeros as real settings.
 *
 * Recurring posting / cost-version succession / month close+reopen run in
 * security-definer RPCs (service_role only) so expense+posting, version
 * chaining and snapshot+close are atomic. Everything else is a scoped
 * insert/update with row_version optimistic locking and idempotency keys.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SYSTEM_EXPENSE_CATEGORIES,
  currentTaipeiPeriodMonth,
  dueRecurringPeriods,
  isFinanceSettingsMissingTableError,
  recurringDueDate,
  settingsBadRequest,
  settingsConflict,
  settingsForbidden,
  settingsUnavailable,
  type CloseMonthInput,
  type PostRecurringInput,
  type ReopenMonthInput,
  type SaveBudgetInput,
  type SaveCategoryInput,
  type SaveCostInput,
  type SaveRecurringInput,
  type SaveSettingsInput,
  type SaveTargetInput,
  type SkipRecurringInput,
} from "./smart-settings";

export type FinanceSettingsScope = {
  organizationDbId: string;
  locationDbId: string;
  organizationId: string;
  locationId: string;
  role: string;
  actorStaffId: string;
};

type DbError = { message: string; code?: string };
type QueryResult = { data: unknown; error: DbError | null };

const LIMITS = {
  categories: 500,
  targets: 1000,
  budgets: 1000,
  recurring: 500,
  postings: 1000,
  costVersions: 1000,
  closes: 240,
  snapshots: 240,
  auditLog: 100,
};

const COLS = {
  settings:
    "id, organization_id, location_id, currency, timezone, card_fee_bps, target_basis, month_close_lock_day, recurring_auto_post, settings, idempotency_key, row_version, created_by_staff_id, updated_by_staff_id, created_at, updated_at",
  categories:
    "id, organization_id, location_id, code, name, system_code, parent_id, sort_order, is_system, is_active, archived_at, idempotency_key, row_version, created_by_staff_id, updated_by_staff_id, created_at, updated_at",
  targets:
    "id, organization_id, location_id, period_month, metric, target_amount_minor, target_count, stretch_amount_minor, note, idempotency_key, row_version, created_by_staff_id, updated_by_staff_id, created_at, updated_at",
  budgets:
    "id, organization_id, location_id, period_month, category_id, system_code, budget_amount_minor, warn_threshold_bps, note, idempotency_key, row_version, created_by_staff_id, updated_by_staff_id, created_at, updated_at",
  recurring:
    "id, organization_id, location_id, name, vendor, note, category_id, system_code, amount_minor, amount_is_estimate, payment_method, frequency, day_of_month, start_period_month, end_period_month, is_active, archived_at, idempotency_key, row_version, created_by_staff_id, updated_by_staff_id, created_at, updated_at",
  postings:
    "id, organization_id, location_id, recurring_expense_id, period_month, status, expense_id, expense_app_id, expense_date, posted_amount_minor, note, posted_by_staff_id, created_at",
  costVersions:
    "id, organization_id, location_id, subject_type, subject_id, subject_app_id, name_snapshot, unit_cost_minor, consumables_minor, labor_minutes, commission_bps, units_per_package, effective_from, effective_to, version, note, idempotency_key, created_by_staff_id, created_at, updated_at",
  closes:
    "id, organization_id, location_id, period_month, status, current_revision, closed_by_staff_id, closed_at, reopened_by_staff_id, reopened_at, reopen_reason, row_version, created_at, updated_at",
  snapshots:
    "id, close_id, organization_id, location_id, period_month, revision, basis_version, net_receipts_minor, gross_receipts_minor, refund_deducted_minor, expense_total_minor, operating_profit_minor, metrics, source_counts, checksum, created_by_staff_id, created_at",
  auditLog:
    "id, organization_id, location_id, table_name, row_id, action, before, after, actor_staff_id, created_at",
} as const;

// ---------------------------------------------------------------------------
// Row mapping helpers (fail closed on malformed rows)
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;
function rowsOf(result: QueryResult, label: string): Row[] {
  if (result.error) throwDbError(label, result.error);
  if (!Array.isArray(result.data)) throw new Error(`${label}: 資料格式不正確`);
  return result.data as Row[];
}
function s(v: unknown): string {
  return typeof v === "string" ? v : "";
}
function sn(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}
function n(v: unknown): number {
  const num = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  if (!Number.isFinite(num)) throw new Error("finance settings: 金額資料格式不正確");
  return num;
}
function nn(v: unknown): number | null {
  return v == null ? null : n(v);
}
function b(v: unknown): boolean {
  return v === true;
}
function scopeOf(row: Row): "organization" | "location" {
  return row.location_id == null ? "organization" : "location";
}

export function mapSettingsRow(row: Row) {
  return {
    id: s(row.id),
    scope: scopeOf(row),
    currency: s(row.currency) || "TWD",
    timezone: s(row.timezone) || "Asia/Taipei",
    cardFeeBps: nn(row.card_fee_bps),
    targetBasis: s(row.target_basis) || "NET_RECEIPTS",
    monthCloseLockDay: nn(row.month_close_lock_day),
    recurringAutoPost: b(row.recurring_auto_post),
    settings: (row.settings && typeof row.settings === "object" ? row.settings : {}) as Record<string, unknown>,
    rowVersion: n(row.row_version),
    updatedByStaffId: sn(row.updated_by_staff_id),
    updatedAt: s(row.updated_at),
  };
}
export function mapCategoryRow(row: Row) {
  return {
    id: s(row.id),
    scope: scopeOf(row),
    code: s(row.code),
    name: s(row.name),
    systemCode: sn(row.system_code),
    parentId: sn(row.parent_id),
    sortOrder: n(row.sort_order),
    isSystem: b(row.is_system),
    isActive: b(row.is_active),
    archivedAt: sn(row.archived_at),
    rowVersion: n(row.row_version),
    updatedAt: s(row.updated_at),
  };
}
export function mapTargetRow(row: Row) {
  return {
    id: s(row.id),
    periodMonth: s(row.period_month),
    metric: s(row.metric),
    targetAmountMinor: nn(row.target_amount_minor),
    targetCount: nn(row.target_count),
    stretchAmountMinor: nn(row.stretch_amount_minor),
    note: sn(row.note),
    rowVersion: n(row.row_version),
    updatedAt: s(row.updated_at),
  };
}
export function mapBudgetRow(row: Row) {
  return {
    id: s(row.id),
    periodMonth: s(row.period_month),
    categoryId: sn(row.category_id),
    systemCode: sn(row.system_code),
    budgetAmountMinor: n(row.budget_amount_minor),
    warnThresholdBps: n(row.warn_threshold_bps),
    note: sn(row.note),
    rowVersion: n(row.row_version),
    updatedAt: s(row.updated_at),
  };
}
export function mapRecurringRow(row: Row) {
  return {
    id: s(row.id),
    name: s(row.name),
    vendor: sn(row.vendor),
    note: sn(row.note),
    categoryId: sn(row.category_id),
    systemCode: s(row.system_code),
    amountMinor: n(row.amount_minor),
    amountIsEstimate: b(row.amount_is_estimate),
    paymentMethod: sn(row.payment_method),
    frequency: s(row.frequency),
    dayOfMonth: n(row.day_of_month),
    startPeriodMonth: s(row.start_period_month),
    endPeriodMonth: sn(row.end_period_month),
    isActive: b(row.is_active),
    archivedAt: sn(row.archived_at),
    rowVersion: n(row.row_version),
    updatedAt: s(row.updated_at),
  };
}
export function mapPostingRow(row: Row) {
  return {
    id: s(row.id),
    recurringExpenseId: s(row.recurring_expense_id),
    periodMonth: s(row.period_month),
    status: s(row.status),
    expenseId: sn(row.expense_id),
    expenseAppId: sn(row.expense_app_id),
    expenseDate: sn(row.expense_date),
    postedAmountMinor: nn(row.posted_amount_minor),
    note: sn(row.note),
    postedByStaffId: s(row.posted_by_staff_id),
    createdAt: s(row.created_at),
  };
}
export function mapCostVersionRow(row: Row) {
  return {
    id: s(row.id),
    scope: scopeOf(row),
    subjectType: s(row.subject_type),
    subjectId: sn(row.subject_id),
    subjectAppId: sn(row.subject_app_id),
    nameSnapshot: s(row.name_snapshot),
    unitCostMinor: n(row.unit_cost_minor),
    consumablesMinor: n(row.consumables_minor),
    laborMinutes: nn(row.labor_minutes),
    commissionBps: nn(row.commission_bps),
    unitsPerPackage: nn(row.units_per_package),
    effectiveFrom: s(row.effective_from),
    effectiveTo: sn(row.effective_to),
    version: n(row.version),
    note: sn(row.note),
    createdAt: s(row.created_at),
  };
}
export function mapCloseRow(row: Row) {
  return {
    id: s(row.id),
    periodMonth: s(row.period_month),
    status: s(row.status),
    currentRevision: n(row.current_revision),
    closedByStaffId: sn(row.closed_by_staff_id),
    closedAt: sn(row.closed_at),
    reopenedByStaffId: sn(row.reopened_by_staff_id),
    reopenedAt: sn(row.reopened_at),
    reopenReason: sn(row.reopen_reason),
    rowVersion: n(row.row_version),
    updatedAt: s(row.updated_at),
  };
}
export function mapSnapshotRow(row: Row) {
  return {
    id: s(row.id),
    closeId: s(row.close_id),
    periodMonth: s(row.period_month),
    revision: n(row.revision),
    basisVersion: s(row.basis_version),
    netReceiptsMinor: n(row.net_receipts_minor),
    grossReceiptsMinor: n(row.gross_receipts_minor),
    refundDeductedMinor: n(row.refund_deducted_minor),
    expenseTotalMinor: n(row.expense_total_minor),
    operatingProfitMinor: nn(row.operating_profit_minor),
    metrics: (row.metrics ?? {}) as Record<string, unknown>,
    sourceCounts: (row.source_counts ?? {}) as Record<string, unknown>,
    checksum: sn(row.checksum),
    createdByStaffId: s(row.created_by_staff_id),
    createdAt: s(row.created_at),
  };
}
export function mapAuditRow(row: Row) {
  return {
    id: s(row.id),
    scope: scopeOf(row),
    tableName: s(row.table_name),
    rowId: sn(row.row_id),
    action: s(row.action),
    actorStaffId: s(row.actor_staff_id),
    createdAt: s(row.created_at),
  };
}

// ---------------------------------------------------------------------------
// DB plumbing
// ---------------------------------------------------------------------------

function throwDbError(label: string, error: DbError): never {
  if (isFinanceSettingsMissingTableError(error)) throw settingsUnavailable();
  if (error.code === "23505") {
    throw settingsConflict(`${label}：已有相同設定（唯一鍵衝突），請重新讀取後再修改`);
  }
  if (error.code === "FS001") throw settingsConflict(error.message, "FINANCE_SETTINGS_MONTH_CLOSED");
  if (error.code === "FS002") throw settingsConflict(error.message);
  if (error.code === "FS003") throw settingsBadRequest(error.message);
  if (error.code === "42501") throw settingsForbidden(error.message);
  throw Object.assign(new Error(`${label}: ${error.message}`), { code: error.code });
}

async function selectRows(
  db: SupabaseClient,
  table: string,
  cols: string,
  build: (q: any) => any,
  label: string,
): Promise<Row[]> {
  const result = (await build(db.from(table).select(cols))) as QueryResult;
  return rowsOf(result, label);
}

/** Organization-shared (location_id null) + this location's rows. */
function orgOrLocation(q: any, scope: FinanceSettingsScope): any {
  return q
    .eq("organization_id", scope.organizationDbId)
    .or(`location_id.eq.${scope.locationDbId},location_id.is.null`);
}
function locationOnly(q: any, scope: FinanceSettingsScope): any {
  return q
    .eq("organization_id", scope.organizationDbId)
    .eq("location_id", scope.locationDbId);
}

async function findOne(
  db: SupabaseClient,
  table: string,
  cols: string,
  build: (q: any) => any,
  label: string,
): Promise<Row | null> {
  const rows = await selectRows(db, table, cols, (q) => build(q).limit(1), label);
  return rows[0] ?? null;
}

async function insertRow(
  db: SupabaseClient,
  table: string,
  cols: string,
  payload: Row,
  label: string,
): Promise<Row> {
  const result = (await db.from(table).insert(payload).select(cols)) as QueryResult;
  const rows = rowsOf(result, label);
  if (!rows[0]) throw new Error(`${label}: empty response`);
  return rows[0];
}

/** Optimistic-locked update; 0 rows back means someone else saved first. */
async function updateRowVersioned(
  db: SupabaseClient,
  table: string,
  cols: string,
  id: string,
  expectedRowVersion: number,
  payload: Row,
  label: string,
): Promise<Row> {
  const result = (await db
    .from(table)
    .update({ ...payload, row_version: expectedRowVersion + 1, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("row_version", expectedRowVersion)
    .select(cols)) as QueryResult;
  const rows = rowsOf(result, label);
  if (!rows[0]) {
    throw settingsConflict(
      `${label}已被其他人修改（rowVersion 不符），請重新讀取後再修改，未覆寫任何資料`,
      "FINANCE_SETTINGS_ROW_VERSION_CONFLICT",
    );
  }
  return rows[0];
}

async function auditBestEffort(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  entry: {
    tableName: string;
    rowId: string | null;
    action: string;
    locationDbId: string | null;
    before?: unknown;
    after?: unknown;
  },
): Promise<void> {
  try {
    const result = (await db.from("finance_audit_log").insert({
      organization_id: scope.organizationDbId,
      location_id: entry.locationDbId,
      table_name: entry.tableName,
      row_id: entry.rowId,
      action: entry.action,
      before: entry.before ?? null,
      after: entry.after ?? null,
      actor_staff_id: scope.actorStaffId,
    })) as QueryResult;
    if (result.error) console.error("[finance-settings-audit]", result.error.code ?? result.error.message);
  } catch (error) {
    console.error("[finance-settings-audit]", error instanceof Error ? error.message : error);
  }
}

function assertOrgScopeWriteAllowed(scope: FinanceSettingsScope, targetScope: string): void {
  if (targetScope === "organization" && scope.role !== "OWNER") {
    throw settingsForbidden("組織共用設定只有 OWNER 能修改（會影響其他門市），未寫入任何資料");
  }
}

/** Closed months reject target/budget edits and recurring postings. */
export async function assertMonthOpen(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  periodMonth: string,
): Promise<void> {
  const close = await findOne(
    db,
    "finance_monthly_closes",
    "id, status",
    (q) => locationOnly(q, scope).eq("period_month", periodMonth),
    "finance_monthly_closes select",
  );
  if (close && s(close.status) === "CLOSED") {
    throw settingsConflict(
      `${periodMonth.slice(0, 7)} 已封存，不能修改該月目標/預算或產生固定費用；需先由 OWNER/MANAGER 重開該月`,
      "FINANCE_SETTINGS_MONTH_CLOSED",
    );
  }
}

async function findByIdempotencyKey(
  db: SupabaseClient,
  table: string,
  cols: string,
  scope: FinanceSettingsScope,
  key: string | null,
  label: string,
): Promise<Row | null> {
  if (!key) return null;
  return findOne(
    db,
    table,
    cols,
    (q) => q.eq("organization_id", scope.organizationDbId).eq("idempotency_key", key),
    label,
  );
}

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

export async function listFinanceSettings(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  options: { periodMonth?: string | null; now?: Date } = {},
) {
  const periodMonth = options.periodMonth ?? null;
  const fetchLimited = async (
    table: string,
    cols: string,
    build: (q: any) => any,
    limit: number,
    label: string,
  ): Promise<{ rows: Row[]; truncated: boolean }> => {
    const rows = await selectRows(db, table, cols, (q) => build(q).limit(limit + 1), label);
    return { rows: rows.slice(0, limit), truncated: rows.length > limit };
  };
  const byPeriod = (q: any) => (periodMonth ? q.eq("period_month", periodMonth) : q);

  // Settings first: a missing table here means the SQL has not run at all.
  const settingsRows = await selectRows(
    db,
    "finance_settings",
    COLS.settings,
    (q) => orgOrLocation(q, scope),
    "finance_settings select",
  );
  const [categories, targets, budgets, recurring, postings, costVersions, closes, snapshots, auditLog] =
    await Promise.all([
      fetchLimited("finance_expense_categories", COLS.categories,
        (q) => orgOrLocation(q, scope).order("sort_order").order("code"), LIMITS.categories, "finance_expense_categories select"),
      fetchLimited("finance_targets", COLS.targets,
        (q) => byPeriod(locationOnly(q, scope)).order("period_month", { ascending: false }).order("metric"), LIMITS.targets, "finance_targets select"),
      fetchLimited("finance_budgets", COLS.budgets,
        (q) => byPeriod(locationOnly(q, scope)).order("period_month", { ascending: false }), LIMITS.budgets, "finance_budgets select"),
      fetchLimited("finance_recurring_expenses", COLS.recurring,
        (q) => locationOnly(q, scope).order("is_active", { ascending: false }).order("name"), LIMITS.recurring, "finance_recurring_expenses select"),
      fetchLimited("finance_recurring_expense_postings", COLS.postings,
        (q) => byPeriod(locationOnly(q, scope)).order("period_month", { ascending: false }).order("created_at", { ascending: false }), LIMITS.postings, "finance_recurring_expense_postings select"),
      fetchLimited("finance_cost_versions", COLS.costVersions,
        (q) => orgOrLocation(q, scope).order("effective_from", { ascending: false }).order("version", { ascending: false }), LIMITS.costVersions, "finance_cost_versions select"),
      fetchLimited("finance_monthly_closes", COLS.closes,
        (q) => byPeriod(locationOnly(q, scope)).order("period_month", { ascending: false }), LIMITS.closes, "finance_monthly_closes select"),
      fetchLimited("finance_monthly_snapshots", COLS.snapshots,
        (q) => byPeriod(locationOnly(q, scope)).order("period_month", { ascending: false }).order("revision", { ascending: false }), LIMITS.snapshots, "finance_monthly_snapshots select"),
      fetchLimited("finance_audit_log", COLS.auditLog,
        (q) => orgOrLocation(q, scope).order("created_at", { ascending: false }), LIMITS.auditLog, "finance_audit_log select"),
    ]);

  const locationSettings = settingsRows.find((r) => r.location_id === scope.locationDbId);
  const orgSettings = settingsRows.find((r) => r.location_id == null);
  const effective = locationSettings
    ? { ...mapSettingsRow(locationSettings), source: "location" as const }
    : orgSettings
      ? { ...mapSettingsRow(orgSettings), source: "organization" as const }
      : {
          id: null,
          scope: "location" as const,
          currency: "TWD",
          timezone: "Asia/Taipei",
          cardFeeBps: null,
          targetBasis: "NET_RECEIPTS",
          monthCloseLockDay: null,
          recurringAutoPost: false,
          settings: {},
          rowVersion: null,
          updatedByStaffId: null,
          updatedAt: null,
          source: "default" as const,
        };

  const recurringMapped = recurring.rows.map(mapRecurringRow);
  const postingsMapped = postings.rows.map(mapPostingRow);
  const through = periodMonth ?? currentTaipeiPeriodMonth(options.now);
  const dueRecurring = recurringMapped.flatMap((item) => {
    const handled = new Set(
      postingsMapped.filter((p) => p.recurringExpenseId === item.id).map((p) => p.periodMonth),
    );
    const due = dueRecurringPeriods(
      {
        frequency: item.frequency as "MONTHLY" | "QUARTERLY" | "YEARLY",
        startPeriodMonth: item.startPeriodMonth,
        endPeriodMonth: item.endPeriodMonth,
        isActive: item.isActive,
      },
      handled,
      through,
    );
    // With a period filter, postings only cover that month, so earlier
    // handled periods are unknown here — only report the requested month.
    return due.periods
      .filter((p) => !periodMonth || p === periodMonth)
      .map((p) => ({
      recurringExpenseId: item.id,
      name: item.name,
      periodMonth: p,
      dueDate: recurringDueDate(p, item.dayOfMonth),
      amountMinor: item.amountMinor,
      amountIsEstimate: item.amountIsEstimate,
      systemCode: item.systemCode,
      categoryId: item.categoryId,
    }));
  });

  return {
    availability: "ready" as const,
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    periodMonth,
    generatedAt: new Date().toISOString(),
    settings: effective,
    organizationSettings: orgSettings ? mapSettingsRow(orgSettings) : null,
    locationSettings: locationSettings ? mapSettingsRow(locationSettings) : null,
    categories: categories.rows.map(mapCategoryRow),
    systemCategories: SYSTEM_EXPENSE_CATEGORIES,
    targets: targets.rows.map(mapTargetRow),
    budgets: budgets.rows.map(mapBudgetRow),
    recurring: recurringMapped,
    postings: postingsMapped,
    dueRecurring,
    costVersions: costVersions.rows.map(mapCostVersionRow),
    monthlyCloses: closes.rows.map(mapCloseRow),
    snapshots: snapshots.rows.map(mapSnapshotRow),
    auditLog: auditLog.rows.map(mapAuditRow),
    truncated: {
      categories: categories.truncated,
      targets: targets.truncated,
      budgets: budgets.truncated,
      recurring: recurring.truncated,
      postings: postings.truncated,
      costVersions: costVersions.truncated,
      monthlyCloses: closes.truncated,
      snapshots: snapshots.truncated,
      auditLog: auditLog.truncated,
    },
  };
}

// ---------------------------------------------------------------------------
// saveSettings / saveCategory (organization-shared rows are OWNER-only)
// ---------------------------------------------------------------------------

export async function saveFinanceSettings(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: SaveSettingsInput,
) {
  assertOrgScopeWriteAllowed(scope, input.scope);
  const locationDbId = input.scope === "organization" ? null : scope.locationDbId;
  const replay = await findByIdempotencyKey(db, "finance_settings", COLS.settings, scope, input.idempotencyKey, "finance_settings select");
  if (replay && (replay.location_id ?? null) === locationDbId) {
    return { settings: mapSettingsRow(replay), replay: true };
  }
  const existing = await findOne(
    db,
    "finance_settings",
    COLS.settings,
    (q) => {
      const base = q.eq("organization_id", scope.organizationDbId);
      return locationDbId ? base.eq("location_id", locationDbId) : base.is("location_id", null);
    },
    "finance_settings select",
  );
  const payload: Row = {
    currency: input.currency,
    timezone: input.timezone,
    card_fee_bps: input.cardFeeBps,
    target_basis: input.targetBasis,
    month_close_lock_day: input.monthCloseLockDay,
    recurring_auto_post: input.recurringAutoPost,
    settings: input.settings,
    idempotency_key: input.idempotencyKey,
    updated_by_staff_id: scope.actorStaffId,
  };
  let row: Row;
  if (existing) {
    if (input.rowVersion == null) {
      throw settingsConflict("財務設定已存在，修改需帶 rowVersion（請重新讀取）", "FINANCE_SETTINGS_ROW_VERSION_CONFLICT");
    }
    row = await updateRowVersioned(db, "finance_settings", COLS.settings, s(existing.id), input.rowVersion, payload, "finance_settings update");
  } else {
    row = await insertRow(db, "finance_settings", COLS.settings, {
      ...payload,
      organization_id: scope.organizationDbId,
      location_id: locationDbId,
      created_by_staff_id: scope.actorStaffId,
    }, "finance_settings insert");
  }
  await auditBestEffort(db, scope, {
    tableName: "finance_settings",
    rowId: s(row.id),
    action: existing ? "UPDATE" : "INSERT",
    locationDbId,
    before: existing ? mapSettingsRow(existing) : null,
    after: mapSettingsRow(row),
  });
  return { settings: mapSettingsRow(row), replay: false };
}

export async function saveFinanceCategory(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: SaveCategoryInput,
) {
  assertOrgScopeWriteAllowed(scope, input.scope);
  const locationDbId = input.scope === "organization" ? null : scope.locationDbId;
  const replay = await findByIdempotencyKey(db, "finance_expense_categories", COLS.categories, scope, input.idempotencyKey, "finance_expense_categories select");
  if (replay && (replay.location_id ?? null) === locationDbId) {
    return { category: mapCategoryRow(replay), replay: true };
  }
  let existing: Row | null = null;
  if (input.id) {
    existing = await findOne(db, "finance_expense_categories", COLS.categories,
      (q) => orgOrLocation(q, scope).eq("id", input.id), "finance_expense_categories select");
    if (!existing) throw settingsBadRequest("找不到這個支出分類（或不屬於目前門市/組織）");
    assertOrgScopeWriteAllowed(scope, scopeOf(existing));
    if ((existing.location_id ?? null) !== locationDbId) {
      throw settingsBadRequest("分類的 scope 不可變更（組織共用/門市專屬需新建）");
    }
    if (b(existing.is_system) && (s(existing.code) !== input.code || sn(existing.system_code) !== input.systemCode)) {
      throw settingsBadRequest("系統分類不可改 code / systemCode，只能改名、排序或停用");
    }
  }
  if (input.parentId) {
    const parent = await findOne(db, "finance_expense_categories", COLS.categories,
      (q) => orgOrLocation(q, scope).eq("id", input.parentId), "finance_expense_categories select");
    if (!parent) throw settingsBadRequest("上層分類不存在（或不屬於目前門市/組織）");
    if (parent.parent_id != null) throw settingsBadRequest("支出分類最多兩層，上層分類本身不可再有上層");
    if (input.scope === "organization" && parent.location_id != null) {
      throw settingsBadRequest("組織共用分類的上層也必須是組織共用分類");
    }
  }
  const payload: Row = {
    code: input.code,
    name: input.name,
    system_code: input.systemCode,
    parent_id: input.parentId,
    sort_order: input.sortOrder,
    is_active: input.isActive,
    archived_at: input.isActive ? null : new Date().toISOString(),
    idempotency_key: input.idempotencyKey,
    updated_by_staff_id: scope.actorStaffId,
  };
  let row: Row;
  if (existing) {
    if (input.rowVersion == null) {
      throw settingsConflict("修改分類需帶 rowVersion（請重新讀取）", "FINANCE_SETTINGS_ROW_VERSION_CONFLICT");
    }
    row = await updateRowVersioned(db, "finance_expense_categories", COLS.categories, s(existing.id), input.rowVersion, payload, "finance_expense_categories update");
  } else {
    row = await insertRow(db, "finance_expense_categories", COLS.categories, {
      ...payload,
      organization_id: scope.organizationDbId,
      location_id: locationDbId,
      is_system: false,
      created_by_staff_id: scope.actorStaffId,
    }, "finance_expense_categories insert");
  }
  await auditBestEffort(db, scope, {
    tableName: "finance_expense_categories",
    rowId: s(row.id),
    action: !input.isActive ? "ARCHIVE" : existing ? "UPDATE" : "INSERT",
    locationDbId,
    before: existing ? mapCategoryRow(existing) : null,
    after: mapCategoryRow(row),
  });
  return { category: mapCategoryRow(row), replay: false };
}

// ---------------------------------------------------------------------------
// saveTarget / saveBudget (natural-key upsert, closed-month lock)
// ---------------------------------------------------------------------------

export async function saveFinanceTarget(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: SaveTargetInput,
) {
  await assertMonthOpen(db, scope, input.periodMonth);
  const replay = await findByIdempotencyKey(db, "finance_targets", COLS.targets, scope, input.idempotencyKey, "finance_targets select");
  if (replay && replay.location_id === scope.locationDbId) {
    return { target: mapTargetRow(replay), replay: true };
  }
  const existing = input.id
    ? await findOne(db, "finance_targets", COLS.targets,
        (q) => locationOnly(q, scope).eq("id", input.id), "finance_targets select")
    : await findOne(db, "finance_targets", COLS.targets,
        (q) => locationOnly(q, scope).eq("period_month", input.periodMonth).eq("metric", input.metric),
        "finance_targets select");
  if (input.id && !existing) throw settingsBadRequest("找不到這個目標（或不屬於目前門市）");
  if (existing && (s(existing.period_month) !== input.periodMonth || s(existing.metric) !== input.metric)) {
    throw settingsBadRequest("目標的月份/metric 不可變更，請改該月對應 metric 的目標");
  }
  const payload: Row = {
    target_amount_minor: input.targetAmountMinor,
    target_count: input.targetCount,
    stretch_amount_minor: input.stretchAmountMinor,
    note: input.note,
    idempotency_key: input.idempotencyKey,
    updated_by_staff_id: scope.actorStaffId,
  };
  let row: Row;
  if (existing) {
    if (input.rowVersion == null) {
      throw settingsConflict("該月此 metric 目標已存在，修改需帶 rowVersion（請重新讀取）", "FINANCE_SETTINGS_ROW_VERSION_CONFLICT");
    }
    row = await updateRowVersioned(db, "finance_targets", COLS.targets, s(existing.id), input.rowVersion, payload, "finance_targets update");
  } else {
    row = await insertRow(db, "finance_targets", COLS.targets, {
      ...payload,
      organization_id: scope.organizationDbId,
      location_id: scope.locationDbId,
      period_month: input.periodMonth,
      metric: input.metric,
      created_by_staff_id: scope.actorStaffId,
    }, "finance_targets insert");
  }
  await auditBestEffort(db, scope, {
    tableName: "finance_targets", rowId: s(row.id),
    action: existing ? "UPDATE" : "INSERT", locationDbId: scope.locationDbId,
    before: existing ? mapTargetRow(existing) : null, after: mapTargetRow(row),
  });
  return { target: mapTargetRow(row), replay: false };
}

async function resolveCategoryForWrite(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  categoryId: string | null,
  label: string,
): Promise<Row | null> {
  if (!categoryId) return null;
  const category = await findOne(db, "finance_expense_categories", COLS.categories,
    (q) => orgOrLocation(q, scope).eq("id", categoryId), "finance_expense_categories select");
  if (!category) throw settingsBadRequest(`${label}分類不存在（或不屬於目前門市/組織）`);
  return category;
}

export async function saveFinanceBudget(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: SaveBudgetInput,
) {
  await assertMonthOpen(db, scope, input.periodMonth);
  const category = await resolveCategoryForWrite(db, scope, input.categoryId, "預算");
  const categorySystemCode = category ? sn(category.system_code) : null;
  if (input.systemCode && categorySystemCode && input.systemCode !== categorySystemCode) {
    throw settingsBadRequest("systemCode 與所選分類的對映不一致，請擇一或改分類對映");
  }
  const systemCode = input.systemCode ?? categorySystemCode;
  const replay = await findByIdempotencyKey(db, "finance_budgets", COLS.budgets, scope, input.idempotencyKey, "finance_budgets select");
  if (replay && replay.location_id === scope.locationDbId) {
    return { budget: mapBudgetRow(replay), replay: true };
  }
  let existing: Row | null;
  if (input.id) {
    existing = await findOne(db, "finance_budgets", COLS.budgets,
      (q) => locationOnly(q, scope).eq("id", input.id), "finance_budgets select");
    if (!existing) throw settingsBadRequest("找不到這個預算（或不屬於目前門市）");
    if (s(existing.period_month) !== input.periodMonth) {
      throw settingsBadRequest("預算月份不可變更，請改該月預算");
    }
  } else {
    existing = await findOne(db, "finance_budgets", COLS.budgets, (q) => {
      const base = locationOnly(q, scope).eq("period_month", input.periodMonth);
      if (input.categoryId) return base.eq("category_id", input.categoryId);
      const noCategory = base.is("category_id", null);
      return systemCode ? noCategory.eq("system_code", systemCode) : noCategory.is("system_code", null);
    }, "finance_budgets select");
  }
  const payload: Row = {
    category_id: input.categoryId,
    system_code: systemCode,
    budget_amount_minor: input.budgetAmountMinor,
    warn_threshold_bps: input.warnThresholdBps,
    note: input.note,
    idempotency_key: input.idempotencyKey,
    updated_by_staff_id: scope.actorStaffId,
  };
  let row: Row;
  if (existing) {
    if (input.rowVersion == null) {
      throw settingsConflict("該月此分類預算已存在，修改需帶 rowVersion（請重新讀取）", "FINANCE_SETTINGS_ROW_VERSION_CONFLICT");
    }
    row = await updateRowVersioned(db, "finance_budgets", COLS.budgets, s(existing.id), input.rowVersion, payload, "finance_budgets update");
  } else {
    row = await insertRow(db, "finance_budgets", COLS.budgets, {
      ...payload,
      organization_id: scope.organizationDbId,
      location_id: scope.locationDbId,
      period_month: input.periodMonth,
      created_by_staff_id: scope.actorStaffId,
    }, "finance_budgets insert");
  }
  await auditBestEffort(db, scope, {
    tableName: "finance_budgets", rowId: s(row.id),
    action: existing ? "UPDATE" : "INSERT", locationDbId: scope.locationDbId,
    before: existing ? mapBudgetRow(existing) : null, after: mapBudgetRow(row),
  });
  return { budget: mapBudgetRow(row), replay: false };
}

// ---------------------------------------------------------------------------
// saveRecurring / postRecurring / skipRecurring
// ---------------------------------------------------------------------------

export async function saveFinanceRecurring(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: SaveRecurringInput,
) {
  const category = await resolveCategoryForWrite(db, scope, input.categoryId, "固定費用");
  const categorySystemCode = category ? sn(category.system_code) : null;
  if (input.systemCode && categorySystemCode && input.systemCode !== categorySystemCode) {
    throw settingsBadRequest("systemCode 與所選分類的對映不一致，請擇一或改分類對映");
  }
  // expenses.category is a fixed enum: an unmapped custom category posts as
  // OTHER and stays linked through the posting row (see audit §3.2/§3.3).
  const systemCode = input.systemCode ?? categorySystemCode ?? "OTHER";
  const replay = await findByIdempotencyKey(db, "finance_recurring_expenses", COLS.recurring, scope, input.idempotencyKey, "finance_recurring_expenses select");
  if (replay && replay.location_id === scope.locationDbId) {
    return { recurring: mapRecurringRow(replay), replay: true };
  }
  let existing: Row | null = null;
  if (input.id) {
    existing = await findOne(db, "finance_recurring_expenses", COLS.recurring,
      (q) => locationOnly(q, scope).eq("id", input.id), "finance_recurring_expenses select");
    if (!existing) throw settingsBadRequest("找不到這筆固定費用（或不屬於目前門市）");
  }
  const payload: Row = {
    name: input.name,
    vendor: input.vendor,
    note: input.note,
    category_id: input.categoryId,
    system_code: systemCode,
    amount_minor: input.amountMinor,
    amount_is_estimate: input.amountIsEstimate,
    payment_method: input.paymentMethod,
    frequency: input.frequency,
    day_of_month: input.dayOfMonth,
    start_period_month: input.startPeriodMonth,
    end_period_month: input.endPeriodMonth,
    is_active: input.isActive,
    archived_at: input.isActive ? null : new Date().toISOString(),
    idempotency_key: input.idempotencyKey,
    updated_by_staff_id: scope.actorStaffId,
  };
  let row: Row;
  if (existing) {
    if (input.rowVersion == null) {
      throw settingsConflict("修改固定費用需帶 rowVersion（請重新讀取）", "FINANCE_SETTINGS_ROW_VERSION_CONFLICT");
    }
    row = await updateRowVersioned(db, "finance_recurring_expenses", COLS.recurring, s(existing.id), input.rowVersion, payload, "finance_recurring_expenses update");
  } else {
    row = await insertRow(db, "finance_recurring_expenses", COLS.recurring, {
      ...payload,
      organization_id: scope.organizationDbId,
      location_id: scope.locationDbId,
      created_by_staff_id: scope.actorStaffId,
    }, "finance_recurring_expenses insert");
  }
  await auditBestEffort(db, scope, {
    tableName: "finance_recurring_expenses", rowId: s(row.id),
    action: !input.isActive ? "ARCHIVE" : existing ? "UPDATE" : "INSERT",
    locationDbId: scope.locationDbId,
    before: existing ? mapRecurringRow(existing) : null, after: mapRecurringRow(row),
  });
  return { recurring: mapRecurringRow(row), replay: false };
}

async function callRpc(db: SupabaseClient, fn: string, args: Row, label: string): Promise<Row> {
  const result = (await db.rpc(fn, args)) as QueryResult;
  if (result.error) throwDbError(label, result.error);
  if (!result.data || typeof result.data !== "object") throw new Error(`${label}: 資料格式不正確`);
  return result.data as Row;
}

export async function postFinanceRecurring(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: PostRecurringInput,
) {
  const data = await callRpc(db, "finance_post_recurring_expense", {
    p_organization_id: scope.organizationDbId,
    p_location_id: scope.locationDbId,
    p_recurring_expense_id: input.recurringExpenseId,
    p_period_month: input.periodMonth,
    p_actor_staff_id: scope.actorStaffId,
    p_amount_minor: input.amountMinor,
    p_expense_date: input.expenseDate,
  }, "finance_post_recurring_expense");
  const posting = (data.posting ?? {}) as Row;
  if (s(posting.status) === "SKIPPED") {
    throw settingsConflict("該期固定費用已標記跳過，不能再入帳", "FINANCE_SETTINGS_RECURRING_SKIPPED");
  }
  return { posting: mapPostingRow(posting), replay: data.replay === true };
}

export async function skipFinanceRecurring(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: SkipRecurringInput,
) {
  const data = await callRpc(db, "finance_skip_recurring_expense", {
    p_organization_id: scope.organizationDbId,
    p_location_id: scope.locationDbId,
    p_recurring_expense_id: input.recurringExpenseId,
    p_period_month: input.periodMonth,
    p_actor_staff_id: scope.actorStaffId,
    p_note: input.note,
  }, "finance_skip_recurring_expense");
  const posting = (data.posting ?? {}) as Row;
  if (s(posting.status) === "POSTED") {
    throw settingsConflict("該期固定費用已入帳，不能再跳過", "FINANCE_SETTINGS_RECURRING_POSTED");
  }
  return { posting: mapPostingRow(posting), replay: data.replay === true };
}

// ---------------------------------------------------------------------------
// saveCost / closeMonth / reopenMonth (RPC: atomic versioning & snapshots)
// ---------------------------------------------------------------------------

export async function saveFinanceCostVersion(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: SaveCostInput,
) {
  assertOrgScopeWriteAllowed(scope, input.scope);
  const data = await callRpc(db, "finance_set_cost_version", {
    p_organization_id: scope.organizationDbId,
    p_location_id: input.scope === "organization" ? null : scope.locationDbId,
    p_subject_type: input.subjectType,
    p_subject_id: input.subjectId,
    p_subject_app_id: input.subjectAppId,
    p_name_snapshot: input.nameSnapshot,
    p_unit_cost_minor: input.unitCostMinor,
    p_consumables_minor: input.consumablesMinor,
    p_labor_minutes: input.laborMinutes,
    p_commission_bps: input.commissionBps,
    p_units_per_package: input.unitsPerPackage,
    p_effective_from: input.effectiveFrom,
    p_note: input.note,
    p_idempotency_key: input.idempotencyKey,
    p_actor_staff_id: scope.actorStaffId,
  }, "finance_set_cost_version");
  return {
    costVersion: mapCostVersionRow((data.costVersion ?? {}) as Row),
    replay: data.replay === true,
  };
}

export async function closeFinanceMonth(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: CloseMonthInput,
) {
  const data = await callRpc(db, "finance_close_month", {
    p_organization_id: scope.organizationDbId,
    p_location_id: scope.locationDbId,
    p_period_month: input.periodMonth,
    p_actor_staff_id: scope.actorStaffId,
    p_basis_version: input.basisVersion,
    p_metrics: input.metrics,
    p_source_counts: input.sourceCounts,
    p_net_receipts_minor: input.netReceiptsMinor,
    p_gross_receipts_minor: input.grossReceiptsMinor,
    p_refund_deducted_minor: input.refundDeductedMinor,
    p_expense_total_minor: input.expenseTotalMinor,
    p_operating_profit_minor: input.operatingProfitMinor,
    p_expected_row_version: input.rowVersion,
  }, "finance_close_month");
  return {
    monthlyClose: mapCloseRow((data.monthlyClose ?? {}) as Row),
    snapshot: mapSnapshotRow((data.snapshot ?? {}) as Row),
    replay: data.replay === true,
  };
}

export async function reopenFinanceMonth(
  db: SupabaseClient,
  scope: FinanceSettingsScope,
  input: ReopenMonthInput,
) {
  const data = await callRpc(db, "finance_reopen_month", {
    p_organization_id: scope.organizationDbId,
    p_location_id: scope.locationDbId,
    p_period_month: input.periodMonth,
    p_actor_staff_id: scope.actorStaffId,
    p_reason: input.reason,
    p_expected_row_version: input.rowVersion,
  }, "finance_reopen_month");
  return { monthlyClose: mapCloseRow((data.monthlyClose ?? {}) as Row) };
}

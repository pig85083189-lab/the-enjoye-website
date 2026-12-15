/**
 * Finance smart-center settings: pure types, validation and date helpers.
 *
 * Contract: POST /api/staff/finance/settings actions
 * list / saveTarget / saveBudget / saveRecurring / postRecurring /
 * skipRecurring / saveCost / saveCategory / saveSettings / closeMonth /
 * reopenMonth. Reads OWNER/MANAGER/ACCOUNTANT, writes OWNER/MANAGER.
 * Tables live in the Finance project (finance_* , see
 * 2026-12-15-Finance-智慧營運管理中心設定封存.sql). When the tables are
 * missing the API reports availability:"unavailable" — never fake zeros.
 * Amounts are integer minor units (TWD 1:1), rates are basis points,
 * months are the 1st of the month (YYYY-MM-01, Asia/Taipei business days).
 */
import {
  EXPENSE_CATEGORY_LABEL,
  EXPENSE_CATEGORY_ORDER,
  isExpenseCategory,
  isExpensePaymentMethod,
  type ExpenseCategory,
  type ExpensePaymentMethod,
} from "./domain";

export const FINANCE_SETTINGS_SQL_FILE =
  "2026-12-15-Finance-智慧營運管理中心設定封存.sql";
export const FINANCE_SETTINGS_UNAVAILABLE_MESSAGE =
  "財務設定尚未啟用：Finance 資料庫還沒有 finance_* 設定表，" +
  `請先在 Finance 專案執行 ${FINANCE_SETTINGS_SQL_FILE}。目前不顯示目標/預算/固定費用金額（不是 NT$0）。`;

export const FINANCE_SETTINGS_READERS = new Set(["OWNER", "MANAGER", "ACCOUNTANT"]);
export const FINANCE_SETTINGS_WRITERS = new Set(["OWNER", "MANAGER"]);

export const FINANCE_SETTINGS_ACTIONS = [
  "list",
  "saveTarget",
  "saveBudget",
  "saveRecurring",
  "postRecurring",
  "skipRecurring",
  "saveCost",
  "saveCategory",
  "saveSettings",
  "closeMonth",
  "reopenMonth",
] as const;
export type FinanceSettingsAction = (typeof FINANCE_SETTINGS_ACTIONS)[number];

export function isFinanceSettingsAction(value: unknown): value is FinanceSettingsAction {
  return typeof value === "string" && (FINANCE_SETTINGS_ACTIONS as readonly string[]).includes(value);
}

/** PostgREST / Postgres codes meaning the finance_* tables do not exist yet. */
export function isFinanceSettingsMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = String((error as { code?: unknown }).code ?? "");
  if (code === "PGRST205" || code === "42P01" || code === "PGRST202") return true;
  const message = String((error as { message?: unknown }).message ?? "");
  return /finance_(settings|targets|budgets|expense_categories|recurring|cost_versions|monthly|audit)/.test(message) &&
    /(does not exist|not find|schema cache)/i.test(message);
}

export class FinanceSettingsError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = "FINANCE_SETTINGS_BAD_REQUEST", status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export const settingsBadRequest = (m: string) => new FinanceSettingsError(m);
export const settingsConflict = (m: string, code = "FINANCE_SETTINGS_CONFLICT") =>
  new FinanceSettingsError(m, code, 409);
export const settingsForbidden = (m: string) =>
  new FinanceSettingsError(m, "FINANCE_SETTINGS_FORBIDDEN", 403);
export const settingsUnavailable = (m = FINANCE_SETTINGS_UNAVAILABLE_MESSAGE) =>
  new FinanceSettingsError(m, "FINANCE_SETTINGS_TABLES_MISSING", 503);

// ---------------------------------------------------------------------------
// Shared scalar validation
// ---------------------------------------------------------------------------

function rec(raw: unknown, label: string): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw settingsBadRequest(`${label}內容不正確`);
  }
  return raw as Record<string, unknown>;
}
function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
function optStr(value: unknown, max: number, label: string): string | null {
  if (value == null) return null;
  const v = str(value);
  if (v.length > max) throw settingsBadRequest(`${label}太長（${max} 字以內）`);
  return v || null;
}
function reqStr(value: unknown, max: number, label: string): string {
  const v = optStr(value, max, label);
  if (!v) throw settingsBadRequest(`${label}必填`);
  return v;
}
const MAX_MINOR = 9_000_000_000_000_000;
function intMinor(value: unknown, label: string, min: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > MAX_MINOR) {
    throw settingsBadRequest(`${label}必須是${min > 0 ? "大於 0" : "不小於 0"}的整數（最小單位）`);
  }
  return value;
}
function optIntMinor(value: unknown, label: string, min = 0): number | null {
  return value == null ? null : intMinor(value, label, min);
}
function bps(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10000) {
    throw settingsBadRequest(`${label}必須是 0–10000 的整數（basis points，10000 = 100%）`);
  }
  return value;
}
function optBps(value: unknown, label: string): number | null {
  return value == null ? null : bps(value, label);
}
function boolOr(value: unknown, fallback: boolean, label: string): boolean {
  if (value == null) return fallback;
  if (typeof value !== "boolean") throw settingsBadRequest(`${label}必須是 true/false`);
  return value;
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
function optUuid(value: unknown, label: string): string | null {
  if (value == null || value === "") return null;
  const v = str(value).toLowerCase();
  if (!isUuid(v)) throw settingsBadRequest(`${label}格式不正確`);
  return v;
}

/** Idempotency keys are client-generated; replaying one returns the row. */
export function parseIdempotencyKey(value: unknown): string | null {
  if (value == null || value === "") return null;
  const v = str(value);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$/.test(v)) {
    throw settingsBadRequest("idempotencyKey 格式不正確（8–100 字英數與 . _ : -）");
  }
  return v;
}
export function parseRowVersion(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw settingsBadRequest("rowVersion 必須是正整數");
  }
  return value;
}

export function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function reqYmd(value: unknown, label: string): string {
  const v = str(value);
  if (!isValidYmd(v)) throw settingsBadRequest(`${label}不正確（需 YYYY-MM-DD）`);
  return v;
}
function optYmd(value: unknown, label: string): string | null {
  return value == null || value === "" ? null : reqYmd(value, label);
}

/** Accept YYYY-MM or YYYY-MM-01; always return YYYY-MM-01. */
export function parsePeriodMonth(value: unknown, label = "月份"): string {
  const v = str(value);
  const m = /^(\d{4})-(\d{2})(?:-01)?$/.exec(v);
  if (!m) throw settingsBadRequest(`${label}不正確（需 YYYY-MM）`);
  const month = Number(m[2]);
  if (month < 1 || month > 12) throw settingsBadRequest(`${label}不正確（需 YYYY-MM）`);
  return `${m[1]}-${m[2]}-01`;
}
export function periodMonthOfYmd(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}
/** Current Asia/Taipei business month as YYYY-MM-01. */
export function currentTaipeiPeriodMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
  }).format(now); // YYYY-MM
  return `${parts}-01`;
}
export function addMonths(periodMonth: string, delta: number): string {
  const [y, m] = periodMonth.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${String(nm).padStart(2, "0")}-01`;
}
export function monthsBetween(fromPeriod: string, toPeriod: string): number {
  const [fy, fm] = fromPeriod.split("-").map(Number);
  const [ty, tm] = toPeriod.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}
export function daysInMonth(periodMonth: string): number {
  const [y, m] = periodMonth.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
/** Recurring due date: day_of_month clamped to the month's last day. */
export function recurringDueDate(periodMonth: string, dayOfMonth: number): string {
  const day = Math.min(dayOfMonth, daysInMonth(periodMonth));
  return `${periodMonth.slice(0, 7)}-${String(day).padStart(2, "0")}`;
}

export type RecurringFrequency = "MONTHLY" | "QUARTERLY" | "YEARLY";
export function recurringPeriodAligned(
  frequency: RecurringFrequency,
  startPeriodMonth: string,
  periodMonth: string,
): boolean {
  const diff = monthsBetween(startPeriodMonth, periodMonth);
  if (diff < 0) return false;
  if (frequency === "MONTHLY") return true;
  if (frequency === "QUARTERLY") return diff % 3 === 0;
  return diff % 12 === 0;
}

/** Due (not yet posted/skipped) periods up to throughPeriod, oldest first. */
export function dueRecurringPeriods(
  item: {
    frequency: RecurringFrequency;
    startPeriodMonth: string;
    endPeriodMonth: string | null;
    isActive: boolean;
  },
  handledPeriods: ReadonlySet<string>,
  throughPeriod: string,
  cap = 24,
): { periods: string[]; truncated: boolean } {
  if (!item.isActive) return { periods: [], truncated: false };
  const periods: string[] = [];
  let truncated = false;
  for (
    let p = item.startPeriodMonth;
    monthsBetween(p, throughPeriod) >= 0;
    p = addMonths(p, 1)
  ) {
    if (item.endPeriodMonth && monthsBetween(item.endPeriodMonth, p) > 0) break;
    if (!recurringPeriodAligned(item.frequency, item.startPeriodMonth, p)) continue;
    if (handledPeriods.has(p)) continue;
    if (periods.length >= cap) {
      truncated = true;
      break;
    }
    periods.push(p);
  }
  return { periods, truncated };
}

// ---------------------------------------------------------------------------
// Payload parsers (one per write action)
// ---------------------------------------------------------------------------

export type SettingsScope = "location" | "organization";
function parseScope(r: Record<string, unknown>): SettingsScope {
  const v = str(r.scope ?? r.locationScope).toLowerCase();
  if (!v || v === "location") return "location";
  if (v === "organization" || v === "org") return "organization";
  throw settingsBadRequest("scope 限 location / organization");
}

export type SaveSettingsInput = {
  scope: SettingsScope;
  currency: string;
  timezone: string;
  cardFeeBps: number | null;
  targetBasis: "NET_RECEIPTS" | "GROSS_RECEIPTS";
  monthCloseLockDay: number | null;
  recurringAutoPost: boolean;
  settings: Record<string, unknown>;
  rowVersion: number | null;
  idempotencyKey: string | null;
};
export function parseSaveSettingsInput(raw: unknown): SaveSettingsInput {
  const r = rec(raw, "財務設定");
  const currency = (str(r.currency) || "TWD").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw settingsBadRequest("currency 需為三碼幣別");
  const timezone = str(r.timezone) || "Asia/Taipei";
  if (timezone.length > 64) throw settingsBadRequest("timezone 太長");
  const targetBasis = (str(r.targetBasis) || "NET_RECEIPTS").toUpperCase();
  if (targetBasis !== "NET_RECEIPTS" && targetBasis !== "GROSS_RECEIPTS") {
    throw settingsBadRequest("targetBasis 限 NET_RECEIPTS / GROSS_RECEIPTS");
  }
  let monthCloseLockDay: number | null = null;
  if (r.monthCloseLockDay != null) {
    if (
      typeof r.monthCloseLockDay !== "number" ||
      !Number.isInteger(r.monthCloseLockDay) ||
      r.monthCloseLockDay < 1 ||
      r.monthCloseLockDay > 28
    ) {
      throw settingsBadRequest("monthCloseLockDay 需為 1–28 或空值");
    }
    monthCloseLockDay = r.monthCloseLockDay;
  }
  const settings =
    r.settings == null ? {} : rec(r.settings, "settings");
  if (JSON.stringify(settings).length > 10000) throw settingsBadRequest("settings 太大");
  return {
    scope: parseScope(r),
    currency,
    timezone,
    cardFeeBps: optBps(r.cardFeeBps, "刷卡手續費率"),
    targetBasis,
    monthCloseLockDay,
    recurringAutoPost: boolOr(r.recurringAutoPost, false, "recurringAutoPost"),
    settings,
    rowVersion: parseRowVersion(r.rowVersion),
    idempotencyKey: parseIdempotencyKey(r.idempotencyKey),
  };
}

export const TARGET_METRICS = [
  "NET_RECEIPTS",
  "GROSS_RECEIPTS",
  "SERVICE_REVENUE",
  "PRODUCT_REVENUE",
  "PACKAGE_SALE",
  "STORED_VALUE_TOPUP",
  "EXPENSE_TOTAL",
  "OPERATING_PROFIT",
  "TRANSACTION_COUNT",
  "NEW_CUSTOMER_COUNT",
] as const;
export type TargetMetric = (typeof TARGET_METRICS)[number];
export const COUNT_TARGET_METRICS = new Set<string>([
  "TRANSACTION_COUNT",
  "NEW_CUSTOMER_COUNT",
]);

export type SaveTargetInput = {
  id: string | null;
  periodMonth: string;
  metric: TargetMetric;
  targetAmountMinor: number | null;
  targetCount: number | null;
  stretchAmountMinor: number | null;
  note: string | null;
  rowVersion: number | null;
  idempotencyKey: string | null;
};
export function parseSaveTargetInput(raw: unknown): SaveTargetInput {
  const r = rec(raw, "目標");
  const metric = str(r.metric).toUpperCase();
  if (!(TARGET_METRICS as readonly string[]).includes(metric)) {
    throw settingsBadRequest(`metric 不正確（限 ${TARGET_METRICS.join(" / ")}）`);
  }
  const isCount = COUNT_TARGET_METRICS.has(metric);
  // Accept targetAmountMinor for amount metrics; count metrics use targetCount
  // (a bare amount field is read as the count for convenience).
  const targetCount = isCount
    ? intMinor(r.targetCount ?? r.targetAmountMinor, "目標件數", 0)
    : null;
  const targetAmountMinor = isCount ? null : intMinor(r.targetAmountMinor, "目標金額", 0);
  const stretchAmountMinor = isCount
    ? null
    : optIntMinor(r.stretchAmountMinor, "挑戰目標金額");
  if (
    stretchAmountMinor != null &&
    targetAmountMinor != null &&
    stretchAmountMinor < targetAmountMinor
  ) {
    throw settingsBadRequest("挑戰目標不可小於目標金額");
  }
  return {
    id: optUuid(r.id, "目標 id"),
    periodMonth: parsePeriodMonth(r.periodMonth),
    metric: metric as TargetMetric,
    targetAmountMinor,
    targetCount,
    stretchAmountMinor,
    note: optStr(r.note, 500, "備註"),
    rowVersion: parseRowVersion(r.rowVersion),
    idempotencyKey: parseIdempotencyKey(r.idempotencyKey),
  };
}

export type SaveBudgetInput = {
  id: string | null;
  periodMonth: string;
  categoryId: string | null;
  systemCode: ExpenseCategory | null;
  budgetAmountMinor: number;
  warnThresholdBps: number;
  note: string | null;
  rowVersion: number | null;
  idempotencyKey: string | null;
};
export function parseSaveBudgetInput(raw: unknown): SaveBudgetInput {
  const r = rec(raw, "預算");
  const systemRaw = str(r.systemCode).toUpperCase();
  if (systemRaw && !isExpenseCategory(systemRaw)) {
    throw settingsBadRequest("systemCode 不正確（需為既有支出分類代碼）");
  }
  return {
    id: optUuid(r.id, "預算 id"),
    periodMonth: parsePeriodMonth(r.periodMonth),
    categoryId: optUuid(r.categoryId, "分類 id"),
    systemCode: systemRaw ? (systemRaw as ExpenseCategory) : null,
    budgetAmountMinor: intMinor(r.budgetAmountMinor, "預算金額", 0),
    warnThresholdBps: r.warnThresholdBps == null ? 8000 : bps(r.warnThresholdBps, "預算提醒門檻"),
    note: optStr(r.note, 500, "備註"),
    rowVersion: parseRowVersion(r.rowVersion),
    idempotencyKey: parseIdempotencyKey(r.idempotencyKey),
  };
}

export type SaveCategoryInput = {
  id: string | null;
  scope: SettingsScope;
  code: string;
  name: string;
  systemCode: ExpenseCategory | null;
  parentId: string | null;
  sortOrder: number;
  isActive: boolean;
  rowVersion: number | null;
  idempotencyKey: string | null;
};
export function parseSaveCategoryInput(raw: unknown): SaveCategoryInput {
  const r = rec(raw, "支出分類");
  const code = str(r.code).toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,40}$/.test(code)) {
    throw settingsBadRequest("分類 code 需為大寫英數底線（2–41 字，英文字母開頭）");
  }
  const systemRaw = str(r.systemCode).toUpperCase();
  if (systemRaw && !isExpenseCategory(systemRaw)) {
    throw settingsBadRequest("systemCode 不正確（需為既有支出分類代碼）");
  }
  const sortOrder = r.sortOrder == null ? 0 : r.sortOrder;
  if (typeof sortOrder !== "number" || !Number.isInteger(sortOrder) || Math.abs(sortOrder) > 100000) {
    throw settingsBadRequest("sortOrder 必須是整數");
  }
  const id = optUuid(r.id, "分類 id");
  const parentId = optUuid(r.parentId, "上層分類 id");
  if (id && parentId === id) throw settingsBadRequest("分類不可把自己設為上層");
  return {
    id,
    scope: parseScope(r),
    code,
    name: reqStr(r.name, 100, "分類名稱"),
    systemCode: systemRaw ? (systemRaw as ExpenseCategory) : null,
    parentId,
    sortOrder,
    isActive: boolOr(r.isActive, true, "isActive"),
    rowVersion: parseRowVersion(r.rowVersion),
    idempotencyKey: parseIdempotencyKey(r.idempotencyKey),
  };
}

/** The 11 built-in expense categories (static reference, not persisted rows). */
export const SYSTEM_EXPENSE_CATEGORIES = EXPENSE_CATEGORY_ORDER.map((code, i) => ({
  code,
  name: EXPENSE_CATEGORY_LABEL[code],
  systemCode: code as ExpenseCategory,
  sortOrder: i,
  isSystem: true as const,
}));

export type SaveRecurringInput = {
  id: string | null;
  name: string;
  vendor: string | null;
  note: string | null;
  categoryId: string | null;
  systemCode: ExpenseCategory | null;
  amountMinor: number;
  amountIsEstimate: boolean;
  paymentMethod: ExpensePaymentMethod | null;
  frequency: RecurringFrequency;
  dayOfMonth: number;
  startPeriodMonth: string;
  endPeriodMonth: string | null;
  isActive: boolean;
  rowVersion: number | null;
  idempotencyKey: string | null;
};
export function parseSaveRecurringInput(raw: unknown): SaveRecurringInput {
  const r = rec(raw, "固定費用");
  const systemRaw = str(r.systemCode).toUpperCase();
  if (systemRaw && !isExpenseCategory(systemRaw)) {
    throw settingsBadRequest("systemCode 不正確（需為既有支出分類代碼）");
  }
  const paymentRaw = r.paymentMethod == null ? "" : str(r.paymentMethod).toUpperCase();
  if (paymentRaw && !isExpensePaymentMethod(paymentRaw)) {
    throw settingsBadRequest("付款方式不正確（限 CASH / TRANSFER / CARD / OTHER）");
  }
  const frequency = str(r.frequency || "MONTHLY").toUpperCase();
  if (frequency !== "MONTHLY" && frequency !== "QUARTERLY" && frequency !== "YEARLY") {
    throw settingsBadRequest("frequency 限 MONTHLY / QUARTERLY / YEARLY");
  }
  const dayOfMonth = r.dayOfMonth;
  if (
    typeof dayOfMonth !== "number" ||
    !Number.isInteger(dayOfMonth) ||
    dayOfMonth < 1 ||
    dayOfMonth > 31
  ) {
    throw settingsBadRequest("dayOfMonth 需為 1–31（該月無此日時以月底計）");
  }
  const startPeriodMonth = parsePeriodMonth(r.startPeriodMonth, "開始月份");
  const endPeriodMonth =
    r.endPeriodMonth == null || r.endPeriodMonth === ""
      ? null
      : parsePeriodMonth(r.endPeriodMonth, "結束月份");
  if (endPeriodMonth && monthsBetween(startPeriodMonth, endPeriodMonth) < 0) {
    throw settingsBadRequest("結束月份不可早於開始月份");
  }
  return {
    id: optUuid(r.id, "固定費用 id"),
    name: reqStr(r.name, 200, "固定費用名稱"),
    vendor: optStr(r.vendor, 200, "廠商"),
    note: optStr(r.note, 1000, "備註"),
    categoryId: optUuid(r.categoryId, "分類 id"),
    systemCode: systemRaw ? (systemRaw as ExpenseCategory) : null,
    amountMinor: intMinor(r.amountMinor, "固定費用金額", 1),
    amountIsEstimate: boolOr(r.amountIsEstimate, false, "amountIsEstimate"),
    paymentMethod: paymentRaw ? (paymentRaw as ExpensePaymentMethod) : null,
    frequency: frequency as RecurringFrequency,
    dayOfMonth,
    startPeriodMonth,
    endPeriodMonth,
    isActive: boolOr(r.isActive, true, "isActive"),
    rowVersion: parseRowVersion(r.rowVersion),
    idempotencyKey: parseIdempotencyKey(r.idempotencyKey),
  };
}

export type PostRecurringInput = {
  recurringExpenseId: string;
  periodMonth: string;
  amountMinor: number | null;
  expenseDate: string | null;
  idempotencyKey: string | null;
};
export function parsePostRecurringInput(raw: unknown): PostRecurringInput {
  const r = rec(raw, "固定費用入帳");
  const id = optUuid(r.recurringExpenseId ?? r.recurringId ?? r.id, "固定費用 id");
  if (!id) throw settingsBadRequest("固定費用 id 必填");
  const periodMonth = parsePeriodMonth(r.periodMonth);
  const expenseDate = optYmd(r.expenseDate, "支出日期");
  if (expenseDate && periodMonthOfYmd(expenseDate) !== periodMonth) {
    throw settingsBadRequest("支出日期必須落在入帳月份內");
  }
  return {
    recurringExpenseId: id,
    periodMonth,
    amountMinor: optIntMinor(r.amountMinor, "入帳金額", 1),
    expenseDate,
    idempotencyKey: parseIdempotencyKey(r.idempotencyKey),
  };
}
export type SkipRecurringInput = {
  recurringExpenseId: string;
  periodMonth: string;
  note: string | null;
};
export function parseSkipRecurringInput(raw: unknown): SkipRecurringInput {
  const r = rec(raw, "固定費用跳過");
  const id = optUuid(r.recurringExpenseId ?? r.recurringId ?? r.id, "固定費用 id");
  if (!id) throw settingsBadRequest("固定費用 id 必填");
  return {
    recurringExpenseId: id,
    periodMonth: parsePeriodMonth(r.periodMonth),
    note: optStr(r.note ?? r.reason, 500, "跳過原因"),
  };
}

export const COST_SUBJECT_TYPES = ["PRODUCT", "SERVICE", "PACKAGE", "CUSTOM"] as const;
export type CostSubjectType = (typeof COST_SUBJECT_TYPES)[number];
export type SaveCostInput = {
  scope: SettingsScope;
  subjectType: CostSubjectType;
  subjectId: string | null;
  subjectAppId: string | null;
  nameSnapshot: string;
  unitCostMinor: number;
  consumablesMinor: number;
  laborMinutes: number | null;
  commissionBps: number | null;
  unitsPerPackage: number | null;
  effectiveFrom: string;
  note: string | null;
  idempotencyKey: string | null;
};
export function parseSaveCostInput(raw: unknown): SaveCostInput {
  const r = rec(raw, "成本版本");
  const subjectType = str(r.subjectType).toUpperCase();
  if (!(COST_SUBJECT_TYPES as readonly string[]).includes(subjectType)) {
    throw settingsBadRequest("subjectType 限 PRODUCT / SERVICE / PACKAGE / CUSTOM");
  }
  const subjectId = optUuid(r.subjectId, "subjectId");
  const subjectAppId = optStr(r.subjectAppId, 200, "subjectAppId");
  if (!subjectId && !subjectAppId) {
    throw settingsBadRequest("subjectId 與 subjectAppId 至少填一個");
  }
  let laborMinutes: number | null = null;
  if (r.laborMinutes != null) {
    if (typeof r.laborMinutes !== "number" || !Number.isInteger(r.laborMinutes) || r.laborMinutes < 0 || r.laborMinutes > 100000) {
      throw settingsBadRequest("laborMinutes 必須是不小於 0 的整數");
    }
    laborMinutes = r.laborMinutes;
  }
  let unitsPerPackage: number | null = null;
  if (r.unitsPerPackage != null) {
    if (typeof r.unitsPerPackage !== "number" || !Number.isInteger(r.unitsPerPackage) || r.unitsPerPackage < 1) {
      throw settingsBadRequest("unitsPerPackage 必須是大於 0 的整數");
    }
    unitsPerPackage = r.unitsPerPackage;
  }
  if (subjectType === "PACKAGE" && unitsPerPackage == null) {
    throw settingsBadRequest("套票成本必須填 unitsPerPackage（一套幾堂）");
  }
  return {
    scope: parseScope(r),
    subjectType: subjectType as CostSubjectType,
    subjectId,
    subjectAppId,
    nameSnapshot: reqStr(r.nameSnapshot ?? r.name, 200, "項目名稱"),
    unitCostMinor: intMinor(r.unitCostMinor, "單位成本", 0),
    consumablesMinor: r.consumablesMinor == null ? 0 : intMinor(r.consumablesMinor, "耗材成本", 0),
    laborMinutes,
    commissionBps: optBps(r.commissionBps, "抽成率"),
    unitsPerPackage,
    effectiveFrom: reqYmd(r.effectiveFrom, "成本生效日"),
    note: optStr(r.note, 500, "備註"),
    idempotencyKey: parseIdempotencyKey(r.idempotencyKey),
  };
}

export type CloseMonthInput = {
  periodMonth: string;
  basisVersion: string;
  metrics: Record<string, unknown>;
  sourceCounts: Record<string, unknown>;
  netReceiptsMinor: number;
  grossReceiptsMinor: number;
  refundDeductedMinor: number;
  expenseTotalMinor: number;
  operatingProfitMinor: number | null;
  rowVersion: number | null;
};
/**
 * Snapshot metrics are supplied by the caller (computed from the analytics
 * read model with the same basis as the finance pages). The server validates
 * shape and refuses truncated sources; it does not recompute the metrics.
 */
export function parseCloseMonthInput(raw: unknown): CloseMonthInput {
  const r = rec(raw, "月封存");
  const snap = r.snapshot && typeof r.snapshot === "object" ? (r.snapshot as Record<string, unknown>) : r;
  const metrics = rec(snap.metrics, "快照 metrics");
  const sourceCounts = rec(snap.sourceCounts, "快照 sourceCounts");
  if (sourceCounts.truncated !== false) {
    throw settingsBadRequest(
      "封存資料不完整：sourceCounts.truncated 必須明確為 false（資料截斷時不可封存）",
    );
  }
  if (JSON.stringify(metrics).length > 200000) throw settingsBadRequest("快照 metrics 太大");
  const signed = (value: unknown, label: string): number => {
    if (typeof value !== "number" || !Number.isInteger(value) || Math.abs(value) > MAX_MINOR) {
      throw settingsBadRequest(`${label}必須是整數（最小單位）`);
    }
    return value;
  };
  return {
    periodMonth: parsePeriodMonth(r.periodMonth ?? snap.periodMonth),
    basisVersion: reqStr(snap.basisVersion ?? "finance-basis-v1", 64, "basisVersion"),
    metrics,
    sourceCounts,
    netReceiptsMinor: signed(snap.netReceiptsMinor, "淨實收"),
    grossReceiptsMinor: intMinor(snap.grossReceiptsMinor, "毛實收", 0),
    refundDeductedMinor: intMinor(snap.refundDeductedMinor, "退款扣減", 0),
    expenseTotalMinor: intMinor(snap.expenseTotalMinor, "支出總額", 0),
    operatingProfitMinor:
      snap.operatingProfitMinor == null ? null : signed(snap.operatingProfitMinor, "營業利潤"),
    rowVersion: parseRowVersion(r.rowVersion),
  };
}

export type ReopenMonthInput = {
  periodMonth: string;
  reason: string;
  rowVersion: number | null;
};
export function parseReopenMonthInput(raw: unknown): ReopenMonthInput {
  const r = rec(raw, "月封存重開");
  return {
    periodMonth: parsePeriodMonth(r.periodMonth),
    reason: reqStr(r.reason, 500, "重開原因"),
    rowVersion: parseRowVersion(r.rowVersion),
  };
}

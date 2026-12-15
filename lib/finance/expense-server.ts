/**
 * Server-only Finance expense read/write.
 *
 * public.expenses lives in the Finance Supabase project
 * (bfzquejrtgqzzarhkiya), while the browser client is connected to
 * Booking/auth (knccefcxncglgpmvgqlp), so browser select/insert can
 * never reach it. The route validates staff membership (role +
 * organization + location, plus the write pilot for creates) and
 * passes already-validated uuids and the operational staff id here;
 * nothing in this module trusts frontend-supplied identity fields.
 *
 * The Finance server client is service_role and bypasses RLS, so the
 * route's checks are the permission boundary: reads stay
 * OWNER/MANAGER/ACCOUNTANT, creates stay OWNER/MANAGER, other
 * locations stay blocked. Create-only: no update/delete.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isExpenseCategory,
  isExpensePaymentMethod,
  type Expense,
  type ExpenseCategory,
  type ExpensePaymentMethod,
} from "./domain";

export const FINANCE_EXPENSE_SERVER_LIMIT = 20000;
const PAGE_SIZE = 1000;

const EXPENSE_COLUMNS =
  "id, organization_id, location_id, app_id, expense_date, category, name, " +
  "amount_minor, payment_method, vendor, note, receipt_url, " +
  "created_by_staff_id, created_at, updated_at";

export type FinanceExpenseCreateInput = {
  expenseDate: string;
  category: ExpenseCategory;
  name: string;
  amountMinor: number;
  paymentMethod: ExpensePaymentMethod | null;
  vendor: string | null;
  note: string | null;
  appId: string | null;
};

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** expenses_app_id_format: app_id ~ '^exp-[a-z0-9]+-[a-z0-9]+$' */
export function isFinanceExpenseAppId(value: string): boolean {
  return /^exp-[a-z0-9]+-[a-z0-9]+$/.test(value);
}

export function newFinanceExpenseAppId(now = Date.now()): string {
  const rand = Math.random().toString(36).slice(2, 10) || "0";
  return `exp-${now.toString(36)}-${rand}`;
}

function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Validate a create payload from the request body; throws with a plain reason. */
export function parseFinanceExpenseCreateInput(raw: unknown): FinanceExpenseCreateInput {
  if (!raw || typeof raw !== "object") throw new Error("支出內容不正確");
  const r = raw as Record<string, unknown>;
  const expenseDate = str(r.expenseDate).trim();
  const category = str(r.category).trim().toUpperCase();
  const name = str(r.name).trim();
  const amountMinor = typeof r.amountMinor === "number" ? r.amountMinor : NaN;
  const paymentRaw = r.paymentMethod == null ? "" : str(r.paymentMethod).trim().toUpperCase();
  const vendor = str(r.vendor).trim();
  const note = str(r.note).trim();
  const appId = str(r.appId).trim().toLowerCase();
  if (!isValidYmd(expenseDate)) throw new Error("支出日期不正確（需 YYYY-MM-DD）");
  if (!isExpenseCategory(category)) throw new Error("支出分類不正確");
  if (!name || name.length > 200) throw new Error("支出名稱必填（200 字以內）");
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    throw new Error("支出金額必須是大於 0 的整數（最小單位）");
  }
  if (paymentRaw && !isExpensePaymentMethod(paymentRaw)) {
    throw new Error("付款方式不正確（限 CASH / TRANSFER / CARD / OTHER）");
  }
  if (vendor.length > 200 || note.length > 1000) throw new Error("廠商或備註太長");
  if (appId && !isFinanceExpenseAppId(appId)) {
    throw new Error("支出識別碼格式不正確（需 exp-<英數>-<英數>）");
  }
  return {
    expenseDate,
    category,
    name,
    amountMinor,
    paymentMethod: paymentRaw ? (paymentRaw as ExpensePaymentMethod) : null,
    vendor: vendor || null,
    note: note || null,
    appId: appId || null,
  };
}

/** Validate one expenses row; malformed rows fail closed (throw). */
export function parseFinanceExpenseRow(
  row: unknown,
  ids: { organizationId: string; locationId: string },
): Expense {
  if (!row || typeof row !== "object") throw new Error("expenses: 支出資料格式不正確");
  const r = row as Record<string, unknown>;
  const category = str(r.category);
  const payment = r.payment_method == null ? null : str(r.payment_method);
  const amountMinor =
    typeof r.amount_minor === "number" ? Math.trunc(r.amount_minor) : NaN;
  if (
    !str(r.id) ||
    !str(r.app_id) ||
    !isValidYmd(str(r.expense_date)) ||
    !isExpenseCategory(category) ||
    !str(r.name).trim() ||
    !Number.isInteger(amountMinor) ||
    amountMinor <= 0 ||
    (payment !== null && !isExpensePaymentMethod(payment)) ||
    !str(r.created_by_staff_id) ||
    !str(r.created_at)
  ) {
    throw new Error("expenses: 支出資料格式不正確");
  }
  return {
    // Match the existing client mapping: Expense.id is the app_id.
    id: str(r.app_id),
    appId: str(r.app_id),
    organizationId: ids.organizationId,
    locationId: ids.locationId,
    expenseDate: str(r.expense_date),
    category,
    name: str(r.name),
    amountMinor,
    paymentMethod: payment,
    vendor: str(r.vendor),
    note: str(r.note),
    receiptUrl: r.receipt_url == null ? null : str(r.receipt_url) || null,
    createdByStaffId: str(r.created_by_staff_id),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at) || str(r.created_at),
  };
}

type QueryResult = {
  data: unknown;
  error: { message: string; code?: string } | null;
};

function throwQueryError(action: string, error: { message: string; code?: string }): never {
  throw Object.assign(new Error(`${action}: ${error.message}`), { code: error.code });
}

export async function listFinanceExpenses(
  db: SupabaseClient,
  scope: {
    organizationDbId: string;
    locationDbId: string;
    organizationId: string;
    locationId: string;
  },
): Promise<{ expenses: Expense[]; truncated: boolean }> {
  const expenses: Expense[] = [];
  let truncated = false;
  for (let offset = 0; offset < FINANCE_EXPENSE_SERVER_LIMIT; offset += PAGE_SIZE) {
    const result = (await db
      .from("expenses")
      .select(EXPENSE_COLUMNS)
      .eq("organization_id", scope.organizationDbId)
      .eq("location_id", scope.locationDbId)
      .order("expense_date", { ascending: false })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1)) as QueryResult;
    if (result.error) throwQueryError("expenses select", result.error);
    const rows = Array.isArray(result.data) ? result.data : null;
    if (!rows) throw new Error("expenses: 支出資料格式不正確");
    for (const row of rows) expenses.push(parseFinanceExpenseRow(row, scope));
    if (rows.length < PAGE_SIZE) break;
    if (offset + PAGE_SIZE >= FINANCE_EXPENSE_SERVER_LIMIT) truncated = true;
  }
  return { expenses, truncated };
}

async function findFinanceExpenseByAppId(
  db: SupabaseClient,
  scope: {
    organizationDbId: string;
    locationDbId: string;
    organizationId: string;
    locationId: string;
  },
  appId: string,
): Promise<Expense | null> {
  const result = (await db
    .from("expenses")
    .select(EXPENSE_COLUMNS)
    .eq("organization_id", scope.organizationDbId)
    .eq("location_id", scope.locationDbId)
    .eq("app_id", appId)
    .limit(1)) as QueryResult;
  if (result.error) throwQueryError("expenses select", result.error);
  const rows = Array.isArray(result.data) ? result.data : [];
  return rows[0] ? parseFinanceExpenseRow(rows[0], scope) : null;
}

export async function createFinanceExpense(
  db: SupabaseClient,
  scope: {
    organizationDbId: string;
    locationDbId: string;
    organizationId: string;
    locationId: string;
    createdByStaffId: string;
  },
  input: FinanceExpenseCreateInput,
): Promise<Expense> {
  const appId = input.appId ?? newFinanceExpenseAppId();
  // Idempotent replay: a retried submit with the same app_id returns the
  // existing row in this organization/location instead of double-booking.
  const existing = await findFinanceExpenseByAppId(db, scope, appId);
  if (existing) return existing;
  const payload = {
    organization_id: scope.organizationDbId,
    location_id: scope.locationDbId,
    app_id: appId,
    expense_date: input.expenseDate,
    category: input.category,
    name: input.name,
    amount_minor: input.amountMinor,
    payment_method: input.paymentMethod,
    vendor: input.vendor,
    note: input.note,
    created_by_staff_id: scope.createdByStaffId,
  };
  const result = (await db
    .from("expenses")
    .insert(payload)
    .select(EXPENSE_COLUMNS)) as QueryResult;
  if (result.error) {
    if (result.error.code === "23505") {
      const replay = await findFinanceExpenseByAppId(db, scope, appId);
      if (replay) return replay;
    }
    throwQueryError("expenses insert", result.error);
  }
  const rows = Array.isArray(result.data) ? result.data : result.data ? [result.data] : [];
  if (!rows[0]) throw new Error("expenses insert: empty response");
  return parseFinanceExpenseRow(rows[0], scope);
}

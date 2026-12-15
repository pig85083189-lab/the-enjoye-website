/**
 * Phase Finance V1A authenticated Finance remote READ.
 *
 * Client / test import only. Server Components must use
 * finance-remote-read-flag.ts so the adapter graph stays out of RSC.
 *
 * Income = canonical public.transactions via commerce_list_transactions.
 * Expense = public.expenses via the server route (Finance project).
 * Stored value collected = Finance ledger top-ups + ticket purchases
 * via the server route, merged as synthetic transactions.
 * No localStorage fallback. No Expense WRITE. No Stored Value WRITE.
 * No service role.
 */

import type { Transaction } from "@/lib/commerce/domain";
import {
  AuthenticatedCommerceStore,
  type CommerceSupabaseClient,
} from "@/lib/persistence/authenticated-commerce-store";
import { AuthenticatedCustomerReadStore } from "@/lib/persistence/authenticated-customer-read-store";
import {
  loadAuthenticatedIdentityCatalog,
  type IdentitySupabaseClient,
} from "@/lib/persistence/authenticated-identity-catalog";
import { AuthenticatedExpenseReadStore, isExpenseSchemaUnavailableError } from "./authenticated-expense-store";
import type { Expense, ExpenseRemoteAvailability, FinanceCustomerHint } from "./domain";
import {
  classifyFinanceRefundError,
  parseFinanceRefundEvents,
  type FinanceRefundAvailability,
  type FinanceRefundEvent,
} from "./refund";
import { isFinanceRemoteReadPilotEnabled } from "./finance-remote-read-flag";
import {
  buildStoredValueTransactions,
  parseFinanceStoredValuePayload,
  type FinanceStoredValueAvailability,
  type FinanceStoredValueEntry,
  type FinanceStoredValueUnassigned,
} from "./stored-value";

export {
  FINANCE_REMOTE_READ_PILOT_ENV,
  isFinanceRemoteReadPilotEnabled,
} from "./finance-remote-read-flag";

export const FINANCE_REMOTE_READ_PILOT_OFF_MESSAGE =
  "Finance remote read pilot is off";

export type FinanceLoadTruncation = {
  expenses: boolean;
  refunds: boolean;
  storedValue: boolean;
  /** commerce_list_transactions has no server cap; warn on very large loads. */
  transactionCount: number;
};

export type FinanceRemoteSnapshot = {
  transactions: Transaction[];
  expenses: Expense[];
  expenseAvailability: ExpenseRemoteAvailability;
  expenseMessage: string;
  refunds: FinanceRefundEvent[];
  refundAvailability: FinanceRefundAvailability;
  refundMessage: string;
  storedValueAvailability: FinanceStoredValueAvailability;
  storedValueMessage: string;
  storedValueUnassigned: FinanceStoredValueUnassigned[];
  truncation: FinanceLoadTruncation;
  customers: FinanceCustomerHint[];
};

export const FINANCE_REFUND_PAGE_SIZE = 1000;
export const FINANCE_REFUND_LOAD_LIMIT = 20000;

export async function readExpenseLedger(input: {
  store: Pick<AuthenticatedExpenseReadStore, "listExpenses">;
  organizationDbId: string;
  locationDbId: string;
  organizationAppId: string;
  locationAppId: string;
}): Promise<{
  expenses: Expense[];
  availability: ExpenseRemoteAvailability;
  truncated: boolean;
}> {
  try {
    const store = input.store as typeof input.store & {
      listExpensesWithMeta?: (arg: {
        organizationDbId: string;
        locationDbId: string;
        organizationAppId: string;
        locationAppId: string;
      }) => Promise<{ expenses: Expense[]; truncated: boolean }>;
    };
    if (typeof store.listExpensesWithMeta === "function") {
      const meta = await store.listExpensesWithMeta({
        organizationDbId: input.organizationDbId,
        locationDbId: input.locationDbId,
        organizationAppId: input.organizationAppId,
        locationAppId: input.locationAppId,
      });
      return { expenses: meta.expenses, availability: "ready", truncated: meta.truncated };
    }
    const expenses = await input.store.listExpenses({
      organizationDbId: input.organizationDbId,
      locationDbId: input.locationDbId,
      organizationAppId: input.organizationAppId,
      locationAppId: input.locationAppId,
    });
    return { expenses, availability: "ready", truncated: false };
  } catch (error) {
    if (isExpenseSchemaUnavailableError(error)) {
      return { expenses: [], availability: "unavailable", truncated: false };
    }
    throw error;
  }
}

/**
 * Expenses live in the Finance Supabase project; the browser client
 * passed to listRemoteFinanceSnapshot is connected to Booking/auth, so
 * public.expenses must not be read from the browser. The server route
 * validates role / organization / location and reads Finance with its
 * dedicated client. Failures keep their true cause (missing env, wrong
 * project, 42501) instead of a generic "not enabled" label.
 */
export async function readExpenseLedgerViaServer(input: {
  organizationId: string;
  locationId: string;
  fetchFn?: typeof fetch;
}): Promise<{
  expenses: Expense[];
  availability: ExpenseRemoteAvailability;
  message: string;
  truncated: boolean;
}> {
  const fetchFn = input.fetchFn ?? (typeof fetch !== "undefined" ? fetch : null);
  if (!fetchFn) {
    return {
      expenses: [],
      availability: "unavailable",
      message: "支出資料讀取失敗：目前環境無法呼叫支出讀取服務。目前不顯示支出金額（不是 NT$0）。",
      truncated: false,
    };
  }
  try {
    const response = await fetchFn("/api/staff/finance/expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        action: "list",
        organizationId: input.organizationId,
        locationId: input.locationId,
      }),
    });
    const payload = (await response.json().catch(() => null)) as
      | { expenses?: unknown; truncated?: unknown; error?: unknown; code?: unknown }
      | null;
    if (!response.ok) {
      const message =
        payload && typeof payload.error === "string" && payload.error
          ? payload.error
          : `支出資料讀取失敗（HTTP ${response.status}）。目前不顯示支出金額（不是 NT$0）。`;
      return { expenses: [], availability: "unavailable", message, truncated: false };
    }
    const rows = Array.isArray(payload?.expenses) ? (payload.expenses as Expense[]) : null;
    if (!rows) {
      return {
        expenses: [],
        availability: "unavailable",
        message: "支出資料讀取失敗：支出資料格式不正確。目前不顯示支出金額（不是 NT$0）。",
        truncated: false,
      };
    }
    return {
      expenses: rows,
      availability: "ready",
      message: "",
      truncated: Boolean(payload?.truncated),
    };
  } catch {
    return {
      expenses: [],
      availability: "unavailable",
      message: "支出資料讀取失敗：無法連線支出讀取服務。目前不顯示支出金額（不是 NT$0）。",
      truncated: false,
    };
  }
}

/**
 * Refunds are a separate segment: if the refund read fails, income still
 * loads but net collected must be labelled unavailable rather than
 * silently treating refunds as NT$0.
 *
 * Refunds live in the Finance Supabase project; the browser client passed
 * to listRemoteFinanceSnapshot is connected to Booking/auth, so the RPC
 * must not be called from the browser. The server route validates role /
 * organization / location and reads Finance with its dedicated client.
 */
export async function readRefundLedger(input: {
  organizationId: string;
  locationId: string;
  fetchFn?: typeof fetch;
}): Promise<{
  refunds: FinanceRefundEvent[];
  availability: FinanceRefundAvailability;
  message: string;
  truncated: boolean;
}> {
  const fetchFn = input.fetchFn ?? (typeof fetch !== "undefined" ? fetch : null);
  if (!fetchFn) {
    return {
      refunds: [],
      availability: "unavailable",
      message:
        "退款資料讀取失敗：目前環境無法呼叫退款讀取服務。目前金額是未扣退款的收款，不是淨實收。",
      truncated: false,
    };
  }
  try {
    const response = await fetchFn("/api/staff/finance/refunds", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        organizationId: input.organizationId,
        locationId: input.locationId,
      }),
    });
    const payload = (await response.json().catch(() => null)) as
      | { events?: unknown; total?: unknown; truncated?: unknown; error?: unknown; code?: unknown }
      | null;
    if (!response.ok) {
      const message =
        payload && typeof payload.error === "string" && payload.error
          ? payload.error
          : `退款資料讀取失敗（HTTP ${response.status}）。目前金額是未扣退款的收款，不是淨實收。`;
      return { refunds: [], availability: "unavailable", message, truncated: false };
    }
    const page = parseFinanceRefundEvents(payload);
    return {
      refunds: page.events,
      availability: "ready",
      message: "",
      truncated: Boolean(payload?.truncated) || page.total > page.events.length,
    };
  } catch (error) {
    const classified = classifyFinanceRefundError(error);
    return {
      refunds: [],
      availability: "unavailable",
      message:
        classified.kind === "other"
          ? `退款資料讀取失敗：無法連線退款讀取服務。目前金額是未扣退款的收款，不是淨實收。`
          : classified.message,
      truncated: false,
    };
  }
}

/**
 * Stored value is a separate segment: general top-ups and stored-value
 * ticket purchases collect money in Finance without a Booking
 * transaction. If the read fails, checkout income still loads but
 * collected must be labelled incomplete rather than silently treating
 * stored-value receipts as NT$0. The server route validates role /
 * organization / location and reads Finance with its dedicated client.
 */
export async function readStoredValueLedger(input: {
  organizationId: string;
  locationId: string;
  fetchFn?: typeof fetch;
}): Promise<{
  entries: FinanceStoredValueEntry[];
  unassigned: FinanceStoredValueUnassigned[];
  availability: FinanceStoredValueAvailability;
  message: string;
  truncated: boolean;
}> {
  const fetchFn = input.fetchFn ?? (typeof fetch !== "undefined" ? fetch : null);
  if (!fetchFn) {
    return {
      entries: [],
      unassigned: [],
      availability: "unavailable",
      message:
        "儲值入帳讀取失敗：目前環境無法呼叫儲值讀取服務。一般儲值與儲值票購買未計入目前金額，實收可能少計（不是 NT$0）。",
      truncated: false,
    };
  }
  try {
    const response = await fetchFn("/api/staff/finance/stored-value", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        organizationId: input.organizationId,
        locationId: input.locationId,
      }),
    });
    const payload = (await response.json().catch(() => null)) as
      | { error?: unknown; code?: unknown }
      | null;
    if (!response.ok) {
      const message =
        payload && typeof payload.error === "string" && payload.error
          ? payload.error
          : `儲值入帳讀取失敗（HTTP ${response.status}）。一般儲值與儲值票購買未計入目前金額，實收可能少計（不是 NT$0）。`;
      return { entries: [], unassigned: [], availability: "unavailable", message, truncated: false };
    }
    const parsed = parseFinanceStoredValuePayload(payload);
    return {
      entries: parsed.entries,
      unassigned: parsed.unassigned,
      availability: "ready",
      message: "",
      truncated: parsed.truncated,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    return {
      entries: [],
      unassigned: [],
      availability: "unavailable",
      message:
        `儲值入帳讀取失敗：無法連線儲值讀取服務${detail ? `（${detail}）` : ""}。` +
        "一般儲值與儲值票購買未計入目前金額，實收可能少計（不是 NT$0）。",
      truncated: false,
    };
  }
}

function requirePilot(env: NodeJS.Dict<string>): void {
  if (!isFinanceRemoteReadPilotEnabled(env)) {
    throw new Error(FINANCE_REMOTE_READ_PILOT_OFF_MESSAGE);
  }
}

export async function listRemoteFinanceSnapshot(
  organizationId: string,
  locationId: string,
  client: IdentitySupabaseClient & Partial<CommerceSupabaseClient>,
  env: NodeJS.Dict<string> = typeof process !== "undefined" ? process.env : {},
): Promise<FinanceRemoteSnapshot> {
  requirePilot(env);
  const identity = await loadAuthenticatedIdentityCatalog(client);
  const organizationDbId = identity.mapper.resolveOrganizationDbId(organizationId);
  identity.mapper.resolveLocationDbId(organizationId, locationId);

  const customerStore = new AuthenticatedCustomerReadStore(client);
  const [expenseLedger, refundLedger, storedValueLedger, dbCustomers] = await Promise.all([
    readExpenseLedgerViaServer({ organizationId, locationId }),
    readRefundLedger({ organizationId, locationId }),
    readStoredValueLedger({ organizationId, locationId }),
    customerStore.listCustomers(organizationDbId),
  ]);
  const expenses = expenseLedger.expenses;
  const expenseAvailability = expenseLedger.availability;
  const expenseMessage = expenseLedger.message;
  const customers: FinanceCustomerHint[] = dbCustomers.map((row) => ({
    id: row.app_id,
    name: row.full_name,
    phone: row.phone ?? "",
  }));
  // Stored-value customers live in Finance; surface their names for the
  // synthetic income rows without inventing phone numbers.
  const knownCustomerIds = new Set(customers.map((row) => row.id));
  for (const entry of storedValueLedger.entries) {
    if (entry.customerId && entry.customerName && !knownCustomerIds.has(entry.customerId)) {
      knownCustomerIds.add(entry.customerId);
      customers.push({ id: entry.customerId, name: entry.customerName, phone: "" });
    }
  }
  const storedValueFields = {
    storedValueAvailability: storedValueLedger.availability,
    storedValueMessage: storedValueLedger.message,
    storedValueUnassigned: storedValueLedger.unassigned,
  };
  const storedValueTransactions = buildStoredValueTransactions(
    storedValueLedger.entries,
    organizationId,
    locationId,
  );

  const refundFields = {
    refunds: refundLedger.refunds,
    refundAvailability: refundLedger.availability,
    refundMessage: refundLedger.message,
  };
  if (typeof client.rpc !== "function") {
    return {
      transactions: storedValueTransactions,
      expenses,
      expenseAvailability,
      expenseMessage,
      ...refundFields,
      ...storedValueFields,
      truncation: {
        expenses: expenseLedger.truncated,
        refunds: refundLedger.truncated,
        storedValue: storedValueLedger.truncated,
        transactionCount: storedValueTransactions.length,
      },
      customers,
    };
  }
  const commerce = new AuthenticatedCommerceStore(client as CommerceSupabaseClient);
  const listed = await commerce.listTransactions();
  const checkoutTransactions = listed.filter(
    (row) => row.organizationId === organizationId && row.locationId === locationId,
  );
  // Synthetic stored-value receipts join the same transaction basis so
  // overview / income / monthly report agree; ledger TOP_UP rows that
  // carry a transaction_id were already excluded on the server.
  const transactions = [...checkoutTransactions, ...storedValueTransactions];
  return {
    transactions,
    expenses,
    expenseAvailability,
    expenseMessage,
    ...refundFields,
    ...storedValueFields,
    truncation: {
      expenses: expenseLedger.truncated,
      refunds: refundLedger.truncated,
      storedValue: storedValueLedger.truncated,
      transactionCount: transactions.length,
    },
    customers,
  };
}

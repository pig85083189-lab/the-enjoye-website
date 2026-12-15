/**
 * Phase Finance V1A authenticated Finance remote READ.
 *
 * Client / test import only. Server Components must use
 * finance-remote-read-flag.ts so the adapter graph stays out of RSC.
 *
 * Income = canonical public.transactions via commerce_list_transactions.
 * Expense = public.expenses SELECT.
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

export {
  FINANCE_REMOTE_READ_PILOT_ENV,
  isFinanceRemoteReadPilotEnabled,
} from "./finance-remote-read-flag";

export const FINANCE_REMOTE_READ_PILOT_OFF_MESSAGE =
  "Finance remote read pilot is off";

export type FinanceLoadTruncation = {
  expenses: boolean;
  refunds: boolean;
  /** commerce_list_transactions has no server cap; warn on very large loads. */
  transactionCount: number;
};

export type FinanceRemoteSnapshot = {
  transactions: Transaction[];
  expenses: Expense[];
  expenseAvailability: ExpenseRemoteAvailability;
  refunds: FinanceRefundEvent[];
  refundAvailability: FinanceRefundAvailability;
  refundMessage: string;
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
  const locationDbId = identity.mapper.resolveLocationDbId(organizationId, locationId);

  const expenseStore = new AuthenticatedExpenseReadStore(client);
  const customerStore = new AuthenticatedCustomerReadStore(client);
  const [expenseLedger, refundLedger, dbCustomers] = await Promise.all([
    readExpenseLedger({
      store: expenseStore,
      organizationDbId,
      locationDbId,
      organizationAppId: organizationId,
      locationAppId: locationId,
    }),
    readRefundLedger({ organizationId, locationId }),
    customerStore.listCustomers(organizationDbId),
  ]);
  const expenses = expenseLedger.expenses;
  const expenseAvailability = expenseLedger.availability;
  const customers: FinanceCustomerHint[] = dbCustomers.map((row) => ({
    id: row.app_id,
    name: row.full_name,
    phone: row.phone ?? "",
  }));

  const refundFields = {
    refunds: refundLedger.refunds,
    refundAvailability: refundLedger.availability,
    refundMessage: refundLedger.message,
  };
  if (typeof client.rpc !== "function") {
    return {
      transactions: [],
      expenses,
      expenseAvailability,
      ...refundFields,
      truncation: {
        expenses: expenseLedger.truncated,
        refunds: refundLedger.truncated,
        transactionCount: 0,
      },
      customers,
    };
  }
  const commerce = new AuthenticatedCommerceStore(client as CommerceSupabaseClient);
  const listed = await commerce.listTransactions();
  const transactions = listed.filter(
    (row) => row.organizationId === organizationId && row.locationId === locationId,
  );
  return {
    transactions,
    expenses,
    expenseAvailability,
    ...refundFields,
    truncation: {
      expenses: expenseLedger.truncated,
      refunds: refundLedger.truncated,
      transactionCount: transactions.length,
    },
    customers,
  };
}

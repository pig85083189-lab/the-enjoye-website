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
 * Refunds are a separate segment: if the refund SQL has not been applied,
 * income still loads but net collected must be labelled unavailable rather
 * than silently treating refunds as NT$0.
 */
export async function readRefundLedger(input: {
  client: Partial<CommerceSupabaseClient>;
  organizationDbId: string;
  locationDbId: string;
}): Promise<{
  refunds: FinanceRefundEvent[];
  availability: FinanceRefundAvailability;
  message: string;
  truncated: boolean;
}> {
  if (typeof input.client.rpc !== "function") {
    return {
      refunds: [],
      availability: "unavailable",
      message:
        "退款資料讀取失敗：目前的登入連線不支援呼叫退款函式。目前金額是未扣退款的收款，不是淨實收。",
      truncated: false,
    };
  }
  // Public project ref of the Supabase project this browser client is
  // actually connected to (hostname only, never a key). PGRST202 after the
  // Finance SQL + schema reload means the function is missing from THIS
  // project's API cache, so the screen must name the project to compare
  // against the SQL Editor project (Finance bfzquejrtgqzzarhkiya).
  const connectedRef = (() => {
    const url = (input.client as { supabaseUrl?: unknown }).supabaseUrl;
    if (typeof url !== "string") return "";
    const match = url.match(/^https:\/\/([a-z0-9]+)\.supabase\.co/i);
    return match ? match[1] : "";
  })();
  try {
    const refunds: FinanceRefundEvent[] = [];
    let truncated = false;
    for (let offset = 0; offset < FINANCE_REFUND_LOAD_LIMIT; offset += FINANCE_REFUND_PAGE_SIZE) {
      let result = await input.client.rpc("finance_refund_events", {
        p_organization_id: input.organizationDbId,
        p_location_id: input.locationDbId,
        p_limit: FINANCE_REFUND_PAGE_SIZE,
        p_offset: offset,
      });
      if (
        result.error &&
        (result.error as { code?: string }).code === "PGRST202" &&
        offset === 0
      ) {
        // Older two-argument overload (p_limit/p_offset have defaults in
        // the current SQL): retry without paging args before giving up.
        const fallback = await input.client.rpc("finance_refund_events", {
          p_organization_id: input.organizationDbId,
          p_location_id: input.locationDbId,
        });
        if (!fallback.error) {
          const page = parseFinanceRefundEvents(fallback.data);
          refunds.push(...page.events);
          return {
            refunds,
            availability: "ready",
            message: "",
            truncated: page.total > page.events.length,
          };
        }
        result = fallback;
      }
      if (result.error) {
        // Keep code/details/hint: PostgREST puts the exact signature or
        // missing-object reason there, and the screen must show the real
        // cause instead of always blaming unapplied SQL.
        const rpcError = result.error as {
          code?: string;
          details?: string;
          hint?: string;
        };
        throw Object.assign(new Error(result.error.message), {
          code: rpcError.code,
          details: rpcError.details,
          hint: rpcError.hint,
        });
      }
      const page = parseFinanceRefundEvents(result.data);
      refunds.push(...page.events);
      if (refunds.length >= page.total) break;
      if (page.events.length === 0) break;
      if (offset + FINANCE_REFUND_PAGE_SIZE >= FINANCE_REFUND_LOAD_LIMIT) truncated = true;
    }
    return { refunds, availability: "ready", message: "", truncated };
  } catch (error) {
    const classified = classifyFinanceRefundError(error);
    return {
      refunds: [],
      availability: "unavailable",
      message:
        classified.kind === "schema-cache" && connectedRef
          ? `${classified.message} 程式目前連線的 Supabase 專案是 ${connectedRef}，退款 SQL 必須跑在同一個專案（Finance 是 bfzquejrtgqzzarhkiya）；若兩邊不同，代表 SQL 跑錯專案或程式連錯專案。`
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
    readRefundLedger({ client, organizationDbId, locationDbId }),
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

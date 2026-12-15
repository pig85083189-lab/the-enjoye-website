"use client";

import { useEffect, useState } from "react";
import { createBrowserClientOrNull } from "@/lib/supabase/client";
import type { Transaction } from "@/lib/commerce/domain";
import type { Expense, ExpenseRemoteAvailability, FinanceCustomerHint } from "@/lib/finance/domain";
import type { FinanceLoadTruncation } from "@/lib/finance/finance-remote-read-pilot";
import type { FinanceRefundAvailability, FinanceRefundEvent } from "@/lib/finance/refund";
import type {
  FinanceStoredValueAvailability,
  FinanceStoredValueUnassigned,
} from "@/lib/finance/stored-value";
import {
  FINANCE_REMOTE_READ_PILOT_ENV,
  listRemoteFinanceSnapshot,
} from "@/lib/finance/finance-remote-read-pilot";
import type { IdentitySupabaseClient } from "@/lib/persistence/authenticated-identity-catalog";
import type { CommerceSupabaseClient } from "@/lib/persistence/authenticated-commerce-store";

function financeReadEnv(): NodeJS.Dict<string> {
  return {
    ...process.env,
    [FINANCE_REMOTE_READ_PILOT_ENV]: "1",
  };
}

export type FinanceRemoteState =
  | { status: "off" }
  | { status: "loading" }
  | {
      status: "data";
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
    }
  | { status: "empty" }
  | { status: "error"; message: string };

export function useFinanceRemote(input: {
  organizationId: string;
  locationId: string;
  enabled: boolean;
  refreshEpoch?: number;
}): FinanceRemoteState {
  const [result, setResult] = useState<{
    key: string;
    state: Exclude<FinanceRemoteState, { status: "off" } | { status: "loading" }>;
  } | null>(null);

  useEffect(() => {
    if (!input.enabled) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const client = createBrowserClientOrNull() as
          | (IdentitySupabaseClient & Partial<CommerceSupabaseClient>)
          | null;
        if (!client) throw new Error("目前無法讀取財務資料");
        const snapshot = await listRemoteFinanceSnapshot(
          input.organizationId,
          input.locationId,
          client,
          financeReadEnv(),
        );
        if (cancelled) return;
        const empty =
          snapshot.transactions.length === 0 &&
          snapshot.expenseAvailability === "ready" &&
          snapshot.expenses.length === 0 &&
          snapshot.refundAvailability === "ready" &&
          snapshot.refunds.length === 0 &&
          snapshot.storedValueAvailability === "ready" &&
          snapshot.storedValueUnassigned.length === 0;
        setResult({
          key: `${input.organizationId}:${input.locationId}`,
          state: empty
            ? { status: "empty" }
            : {
                status: "data",
                transactions: snapshot.transactions,
                expenses: snapshot.expenses,
                expenseAvailability: snapshot.expenseAvailability,
                expenseMessage: snapshot.expenseMessage,
                refunds: snapshot.refunds,
                refundAvailability: snapshot.refundAvailability,
                refundMessage: snapshot.refundMessage,
                storedValueAvailability: snapshot.storedValueAvailability,
                storedValueMessage: snapshot.storedValueMessage,
                storedValueUnassigned: snapshot.storedValueUnassigned,
                truncation: snapshot.truncation,
                customers: snapshot.customers,
              },
        });
      } catch (error: unknown) {
        if (cancelled) return;
        setResult({
          key: `${input.organizationId}:${input.locationId}`,
          state: {
            status: "error",
            message: error instanceof Error ? error.message : "目前無法讀取財務資料",
          },
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [input.enabled, input.organizationId, input.locationId, input.refreshEpoch]);

  if (!input.enabled) return { status: "off" };
  if (!result || result.key !== `${input.organizationId}:${input.locationId}`) {
    return { status: "loading" };
  }
  return result.state;
}

export function financeRemoteRows(state: FinanceRemoteState): {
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
} {
  if (state.status === "data") {
    return {
      transactions: state.transactions,
      expenses: state.expenses,
      expenseAvailability: state.expenseAvailability,
      expenseMessage: state.expenseMessage,
      refunds: state.refunds,
      refundAvailability: state.refundAvailability,
      refundMessage: state.refundMessage,
      storedValueAvailability: state.storedValueAvailability,
      storedValueMessage: state.storedValueMessage,
      storedValueUnassigned: state.storedValueUnassigned,
      truncation: state.truncation,
      customers: state.customers,
    };
  }
  return {
    transactions: [],
    expenses: [],
    expenseAvailability: state.status === "empty" ? "ready" : "unavailable",
    expenseMessage: "",
    refunds: [],
    refundAvailability: state.status === "empty" ? "ready" : "unavailable",
    refundMessage: "",
    storedValueAvailability: state.status === "empty" ? "ready" : "unavailable",
    storedValueMessage: "",
    storedValueUnassigned: [],
    truncation: { expenses: false, refunds: false, storedValue: false, transactionCount: 0 },
    customers: [],
  };
}

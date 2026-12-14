"use client";

/**
 * @deprecated The transactions workspace no longer uses this hook. It called
 * the no-view branch of /api/staff/transactions, which full-pulls the whole
 * history (getProductionTransactionHistory, 250 rows x up to 80 pages) in one
 * response. The workspace now reads the merged, paged receipt search through
 * usePagedReceiptTransactions (use-paged-receipt-transactions.ts). This hook
 * is kept only because the legacy full-pull API branch is still exercised by
 * the route isolation test; do not add new callers.
 */
import { useEffect, useState } from "react";
import type { Transaction } from "@/lib/commerce/domain";

export type CommerceRemoteTransactionState =
  | { status: "off" }
  | { status: "loading" }
  | {
      status: "data";
      transactions: Transaction[];
      customers: Array<{ id: string; name: string; phone: string }>;
      locations?: Array<{ id: string; name: string }>;
    }
  | { status: "empty" }
  | { status: "error"; message: string };

export function transactionsFromRemoteCommerceState(
  state: CommerceRemoteTransactionState,
): Transaction[] {
  return state.status === "data" ? state.transactions : [];
}

/** Ready only after remote list resolved. Loading/error must not look like empty. */
export function isCommerceRemoteTransactionListReady(
  state: CommerceRemoteTransactionState,
): boolean {
  return state.status === "data" || state.status === "empty";
}

export function useCommerceRemoteTransactions(input: {
  organizationId: string;
  enabled: boolean;
  customerId?: string;
  refreshKey?: number;
}): CommerceRemoteTransactionState {
  const [result, setResult] = useState<{
    key: string;
    state: Exclude<CommerceRemoteTransactionState, { status: "off" } | { status: "loading" }>;
  } | null>(null);

  useEffect(() => {
    if (!input.enabled) return undefined;
    const controller = new AbortController();
    void (async () => {
      try {
        const params = new URLSearchParams({organizationId:input.organizationId});
        if (input.customerId) params.set("customerId", input.customerId);
        const response = await fetch(`/api/staff/transactions?${params}`, {signal:controller.signal,cache:"no-store"});
        const rows = await response.json();
        if (!response.ok || !Array.isArray(rows.transactions)) {
          throw new Error(`${rows.error ?? "目前無法讀取正式交易紀錄"}${rows.code ? `（${rows.code}）` : ""}`);
        }
        if (controller.signal.aborted) return;
        setResult({
          key: input.organizationId + ':' + (input.customerId ?? '') + ':' + (input.refreshKey ?? 0),
          state: rows.transactions.length === 0 ? {status:"empty"} : {
            status:"data",transactions:rows.transactions,customers:rows.customers,locations:rows.locations,
          },
        });
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        setResult({
          key:input.organizationId + ':' + (input.customerId ?? '') + ':' + (input.refreshKey ?? 0),
          state:{status:"error",message:error instanceof Error ? error.message : "目前無法讀取交易紀錄"},
        });
      }
    })();
    return () => controller.abort();
  }, [input.enabled, input.organizationId, input.customerId, input.refreshKey]);

  if (!input.enabled) return { status: "off" };
  if (!result || result.key !== input.organizationId + ':' + (input.customerId ?? '') + ':' + (input.refreshKey ?? 0)) return { status: "loading" };
  return result.state;
}
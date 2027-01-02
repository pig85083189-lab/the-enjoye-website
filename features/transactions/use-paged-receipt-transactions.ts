"use client";

import { useEffect, useState } from "react";
import type { Transaction } from "@/lib/commerce/domain";
import { receiptsToWorkspaceTransactions } from "@/lib/commerce/receipt-workspace";
import type {
  TransactionTodayPaymentBreakdown,
  TransactionWorkspaceSummary,
} from "@/lib/commerce/transactions-workspace-derived";

export interface PagedReceiptFilters {
  member?: string;
  receipt?: string;
  status?: string;
  from?: string;
  to?: string;
  method?: string;
  location?: string;
}

export interface PagedReceiptWorkspaceData {
  transactions: Transaction[];
  customers: Array<{ id: string; organizationId: string; name: string; phone: string }>;
  locations: Array<{ id: string; name: string }>;
  more: boolean;
  nextCursor: string | null;
  summary: TransactionWorkspaceSummary | null;
  breakdown: TransactionTodayPaymentBreakdown | null;
}

export type PagedReceiptWorkspaceState =
  | { status: "off" }
  | { status: "loading" }
  | ({ status: "data" } & PagedReceiptWorkspaceData)
  | { status: "error"; message: string };

type ApiReceipt = {
  id: string;
  source?: "booking" | "finance" | "wallet" | "package";
  event?: "wallet" | "package";
  eventType?: string;
  delta?: number | null;
  transaction_number?: string | null;
  completed_at: string;
  status?: string | null;
  total_minor?: number | null;
  subtotal_minor?: number | null;
  discount_total_minor?: number | null;
  location_id?: string | null;
  managementKey?: string | null;
  originalReceipt?: string | null;
  member?: { full_name?: string | null; app_id?: string | null } | null;
  lines?: Array<{
    type?: string | null;
    name_snapshot: string;
    quantity: number;
    line_total_minor: number;
  }> | null;
  payments?: Array<{ method: string; amount_minor: number; note?: string | null }> | null;
};

type ApiResult = {
  receipts: ApiReceipt[];
  more: boolean;
  nextCursor?: string | null;
  locations: Array<{ id: string; app_id: string | null; name: string }>;
  summary?: { summary: TransactionWorkspaceSummary; breakdown: TransactionTodayPaymentBreakdown } | null;
  refunds?: unknown[];
  refundUnavailable?: boolean;
};

function buildParams(
  organizationId: string,
  filters: PagedReceiptFilters,
  page: number,
  cursor?: string,
  withSummary = false,
): URLSearchParams {
  const params = new URLSearchParams({ organizationId, view: "receipts", source: "all", page: String(page) });
  if (filters.member) params.set("member", filters.member);
  if (filters.receipt) params.set("receipt", filters.receipt);
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.method && filters.method !== "all") params.set("method", filters.method);
  if (filters.location) params.set("location", filters.location);
  if (cursor) params.set("cursor", cursor);
  if (withSummary) params.set("summary", "workspace");
  return params;
}

function mapResult(
  organizationId: string,
  result: ApiResult,
): Omit<PagedReceiptWorkspaceData, "summary" | "breakdown"> {
  const locationAppIdByDbId = new Map<string, string>();
  const locations = result.locations.map((row) => {
    if (row.app_id) locationAppIdByDbId.set(row.id, row.app_id);
    return { id: row.app_id ?? row.id, name: row.name };
  });
  const mapped = receiptsToWorkspaceTransactions(organizationId, result.receipts, locationAppIdByDbId);
  return {
    transactions: mapped.transactions,
    customers: mapped.customers,
    locations,
    more: result.more,
    nextCursor: result.nextCursor ?? null,
  };
}

/**
 * Paged workspace read. The old hook fetched the whole history in one
 * response (GET /api/staff/transactions, no view=receipts); this hook reads
 * the merged, paged receipt search (view=receipts, source=all, 20 a page)
 * with the workspace filters applied server-side. The summary is requested
 * only on the first page: it is date-scoped, not page-scoped.
 */
export function usePagedReceiptTransactions(input: {
  organizationId: string;
  enabled: boolean;
  filters: PagedReceiptFilters;
  page: number;
  cursor?: string;
}): PagedReceiptWorkspaceState {
  const [result, setResult] = useState<{
    key: string;
    state: Exclude<PagedReceiptWorkspaceState, { status: "off" } | { status: "loading" }>;
  } | null>(null);

  const filtersKey = JSON.stringify(input.filters);
  const page = input.page;
  const cursor = input.cursor ?? "";

  useEffect(() => {
    if (!input.enabled) return undefined;
    const controller = new AbortController();
    const filters: PagedReceiptFilters = JSON.parse(filtersKey) as PagedReceiptFilters;
    const key = `${input.organizationId}|${filtersKey}|${page}|${cursor}`;
    void (async () => {
      try {
        const params = buildParams(input.organizationId, filters, page, cursor || undefined, page === 1);
        const response = await fetch(`/api/staff/transactions?${params}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const payload = (await response.json()) as ApiResult & { error?: string };
        if (!response.ok || !Array.isArray(payload.receipts)) {
          throw new Error(payload.error ?? "目前無法讀取正式交易紀錄");
        }
        if (controller.signal.aborted) return;
        // An empty page still carries the summary: the summary is
        // date-scoped (today / this month), not page-scoped, so it must be
        // shown even when the current page has no rows.
        const mapped = mapResult(input.organizationId, payload);
        setResult({
          key,
          state: {
            status: "data",
            ...mapped,
            summary: payload.summary?.summary ?? null,
            breakdown: payload.summary?.breakdown ?? null,
          },
        });
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        setResult({
          key,
          state: {
            status: "error",
            message: error instanceof Error ? error.message : "目前無法讀取交易紀錄",
          },
        });
      }
    })();
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input.enabled, input.organizationId, filtersKey, page, cursor]);

  if (!input.enabled) return { status: "off" };
  const key = `${input.organizationId}|${filtersKey}|${page}|${cursor}`;
  if (!result || result.key !== key) return { status: "loading" };
  return result.state;
}

/**
 * Fetch one receipt's detail (lines, payments, refund status) and map it to
 * a workspace Transaction, for the quick view and for ?id= deep links. For a
 * Finance receipt the detail is addressed by uuid; for a Booking receipt by
 * app id; the API resolves the app id server-side. Returns null when the
 * receipt cannot be read in the staff member's branches.
 */
export async function fetchPagedReceiptDetail(
  organizationId: string,
  source: "booking" | "finance",
  detail: string,
): Promise<{ transaction: Transaction; bookingCustomerAppId?: string } | null> {
  const params = new URLSearchParams({
    organizationId,
    view: "receipts",
    source,
    detail,
    detailSource: source,
    page: "1",
  });
  const response = await fetch(`/api/staff/transactions?${params}`, { cache: "no-store" });
  if (!response.ok) return null;
  const payload = (await response.json()) as ApiResult;
  const row = payload.receipts[0];
  if (!row) return null;
  const { transactions } = receiptsToWorkspaceTransactions(organizationId, [row], new Map());
  const transaction = transactions[0];
  if (!transaction) return null;
  return {
    transaction,
    bookingCustomerAppId: source === "booking" ? row.member?.app_id ?? undefined : undefined,
  };
}

/**
 * Resolve a workspace deep link (?id=<managementKey>) to one Transaction.
 * managementKey is "finance:<uuid>" for Finance receipts and the app id for
 * Booking receipts; a bare uuid is tried as Finance first, then Booking.
 */
export async function fetchReceiptByManagementKey(
  organizationId: string,
  managementKey: string,
): Promise<{ transaction: Transaction; bookingCustomerAppId?: string } | null> {
  if (managementKey.startsWith("finance:")) {
    return fetchPagedReceiptDetail(organizationId, "finance", managementKey.slice("finance:".length));
  }
  const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (uuidPattern.test(managementKey)) {
    return (
      (await fetchPagedReceiptDetail(organizationId, "finance", managementKey)) ??
      (await fetchPagedReceiptDetail(organizationId, "booking", managementKey))
    );
  }
  return fetchPagedReceiptDetail(organizationId, "booking", managementKey);
}

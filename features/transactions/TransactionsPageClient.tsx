"use client";

import Link from "next/link";
import {
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { useSearchParams } from "next/navigation";
import { ChevronRight, ReceiptText, Search } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TransactionQuickView } from "@/features/transactions/TransactionQuickView";
import {
  fetchPagedReceiptDetail,
  fetchReceiptByManagementKey,
  usePagedReceiptTransactions,
  type PagedReceiptFilters,
} from "@/features/transactions/use-paged-receipt-transactions";
import type { Transaction } from "@/lib/commerce/domain";
import { listAppointments } from "@/lib/appointments/store";
import {
  getCommerceRevision,
  subscribeCommerce,
} from "@/lib/commerce/checkout-store";
import { formatTwd } from "@/lib/commerce/money";
import { listTransactions } from "@/lib/commerce/transaction-store";
import { listCustomerPackages } from "@/lib/packages/store";
import {
  TRANSACTIONS_WORKSPACE_GAP_PX,
  TRANSACTION_DATE_FILTER_OPTIONS,
  TRANSACTION_PAYMENT_FILTER_OPTIONS,
  TRANSACTION_STATUS_FILTER_OPTIONS,
  buildTransactionWorkspaceRows,
  countTodayPaymentBreakdown,
  countTransactionSummary,
  filterTransactionRows,
  formatTransactionTimestamp,
  isTransactionRowKeyboardActivation,
  mapTransactionQuickView,
  resolveSelectedTransactionRow,
  shouldRenderTransactionQuickView,
  shouldResetTransactionSelection,
  type TransactionDateFilter,
  type TransactionListStatusFilter,
  type TransactionPaymentFilter,
  type TransactionWorkspaceRow,
} from "@/lib/commerce/transactions-workspace-derived";
import {
  canActorVoidTransaction,
  voidTransaction,
} from "@/lib/commerce/void-transaction";
import { getServicesForOrganization } from "@/data/mock-services";
import { localCustomerRepository } from "@/lib/repositories/local-customer-repository";
import { useCrmJson, useIsClient } from "@/lib/repositories/use-crm-store";
import { getMembership, listLocations } from "@/lib/tenant/organization-store";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { PLATFORM_NAME } from "@/lib/tenant/constants";
import { cn } from "@/lib/utils";
import type { Customer } from "@/types";

const STATUS_PILL: Record<TransactionWorkspaceRow["status"]["kind"], string> = {
  COMPLETED: "bg-[#E7F0EA] text-[#5C7F66]",
  VOIDED: "bg-[#F7E8E8] text-[#B15B5B]",
};

const SUMMARY_VALUE: Record<"default" | "primary" | "warning" | "success", string> = {
  default: "text-text",
  primary: "text-[#C56B70]",
  warning: "text-[#C08A3E]",
  success: "text-[#5C7F66]",
};

/** Asia/Taipei calendar day, for the server-side date window. */
function taipeiYmd(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function dateFilterRange(
  date: TransactionDateFilter,
  now: Date,
): { from?: string; to?: string } {
  const today = taipeiYmd(now);
  const dayMs = 86400000;
  const at = (offsetDays: number) => taipeiYmd(new Date(now.getTime() + offsetDays * dayMs));
  if (date === "today") return { from: today, to: today };
  if (date === "yesterday") return { from: at(-1), to: at(-1) };
  if (date === "7d") return { from: at(-6), to: today };
  if (date === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  return {};
}

/**
 * The workspace has one search box for member name, phone, and receipt
 * number; the receipts API has separate member and receipt filters. A query
 * containing a letter (e.g. TX-20261210-0001) is a receipt number; anything
 * else (a name, or digits-only phone) is a member search. The client-side
 * query filter is skipped in paged mode because the server already applied
 * it — the page rows have no phone number to match against.
 */
function queryToServerParams(query: string): { member?: string; receipt?: string } {
  const trimmed = query.trim();
  if (!trimmed) return {};
  return /[A-Za-z]/.test(trimmed) ? { receipt: trimmed } : { member: trimmed };
}

function ListSkeleton() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 4 }).map((_, index) => (
        <div key={index} className="h-[80px] animate-pulse rounded-2xl bg-primary-light/40" />
      ))}
    </div>
  );
}

function selectFromPointer(event: SyntheticEvent<HTMLElement>) {
  event.preventDefault();
}

function TransactionsInner({
  commerceRemoteReadPilot = false,
}: {
  commerceRemoteReadPilot?: boolean;
}) {
  const searchParams = useSearchParams();
  const inboundId = searchParams.get("id");
  const { organization, currentLocation, membership } = useOrganization();
  const isClient = useIsClient();
  const commerceRev = useSyncExternalStore(
    subscribeCommerce,
    getCommerceRevision,
    () => "",
  );

  const staffId = membership?.userId ?? "";
  // Production reads merged Booking + Finance receipts
  // (commerceRemoteReadPilot). Voiding there goes through
  // POST /api/staff/transactions/void, OWNER/MANAGER only; the old
  // !commerceRemoteReadPilot gate hid the button from everyone in
  // Production. Local prototype mode keeps the local-store check.
  const voidRole = membership?.role?.trim().toUpperCase();
  const canVoidRole = voidRole === "OWNER" || voidRole === "MANAGER";
  const canVoid = commerceRemoteReadPilot
    ? canVoidRole
    : Boolean(staffId) && canActorVoidTransaction(organization.id, staffId);

  const [filters, setFilters] = useState<{
    status: TransactionListStatusFilter;
    date: TransactionDateFilter;
    payment: TransactionPaymentFilter;
    query: string;
  }>({
    status: "all",
    date: inboundId || commerceRemoteReadPilot ? "all" : "today",
    payment: "all",
    query: "",
  });
  const [branch, setBranch] = useState("");
  const statusFilter = filters.status;
  const dateFilter = filters.date;
  const paymentFilter = filters.payment;
  const query = filters.query;
  const [selectedTransactionId, setSelectedTransactionId] = useState<string | null>(
    inboundId,
  );
  const [now] = useState(() => new Date());
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidError, setVoidError] = useState("");
  // Receipts voided in this session: applied over the paged rows so the
  // list and detail flip to 已作廢 immediately, before the next refetch.
  const [voidedOverrides, setVoidedOverrides] = useState<
    Record<string, { reason: string; at: string }>
  >({});

  // Paged receipt search (STEP 2). The old hook pulled the whole history in
  // one response; this one reads the merged, paged receipt search
  // (view=receipts, source=all, 20 a page) with the workspace filters
  // applied server-side.
  const [page, setPage] = useState(1);
  const [cursors, setCursors] = useState<string[]>([""]);
  const [enriched, setEnriched] = useState<Record<string, Transaction>>({});
  const [deepLinked, setDeepLinked] = useState<Transaction | null>(null);
  const deepLinkAttempted = useRef<string | null>(null);

  const serverFilters: PagedReceiptFilters = useMemo(() => {
    const range = dateFilterRange(filters.date, now);
    return {
      ...queryToServerParams(filters.query),
      status: filters.status,
      from: range.from,
      to: range.to,
      method: filters.payment,
      location: branch || undefined,
    };
  }, [filters, branch, now]);

  const pagedState = usePagedReceiptTransactions({
    organizationId: organization.id,
    enabled: commerceRemoteReadPilot,
    filters: serverFilters,
    page,
    cursor: cursors[page - 1] ?? "",
  });
  const customers = useCrmJson(
    () =>
      commerceRemoteReadPilot
        ? ([] as Customer[])
        : localCustomerRepository.list({ organizationId: organization.id }),
    [] as Customer[],
  );
  const catalog = useMemo(
    () => (commerceRemoteReadPilot ? [] : getServicesForOrganization(organization.id)),
    [commerceRemoteReadPilot, organization.id],
  );
  const locations = useMemo(
    () => commerceRemoteReadPilot && pagedState.status === "data"
      ? pagedState.locations
      : listLocations(organization.id).map(row=>({id:row.id,name:row.name})),
    [commerceRemoteReadPilot,organization.id,pagedState],
  );

  const transactions = useMemo(() => {
    void commerceRev;
    if (!isClient) return [];
    if (commerceRemoteReadPilot) {
      if (pagedState.status !== "data") return [];
      const merged = pagedState.transactions.map((row) => enriched[row.id] ?? row);
      const withDeepLink =
        deepLinked && !merged.some((row) => row.id === deepLinked.id)
          ? [deepLinked, ...merged]
          : merged;
      return withDeepLink.map((row) => {
        const override = voidedOverrides[row.id];
        return override && row.status !== "VOIDED"
          ? {
              ...row,
              status: "VOIDED" as const,
              voidedAt: override.at,
              voidReason: override.reason,
            }
          : row;
      });
    }
    return listTransactions(organization.id);
  }, [
    commerceRemoteReadPilot,
    commerceRev,
    deepLinked,
    enriched,
    isClient,
    organization.id,
    pagedState,
    voidedOverrides,
  ]);

  const remoteCustomers = useMemo(
    () =>
      pagedState.status === "data" ? pagedState.customers : [],
    [pagedState],
  );

  const appointments = useMemo(() => {
    void commerceRev;
    if (!isClient || commerceRemoteReadPilot) return [];
    return listAppointments({ organizationId: organization.id }).map((row) => ({
      id: row.id,
      staffId: row.staffId,
      staffName: row.staffName,
      locationId: row.locationId,
    }));
  }, [commerceRemoteReadPilot, commerceRev, isClient, organization.id]);

  const staff = useMemo(() => {
    const ids = new Set(transactions.map((row) => row.createdByStaffId));
    return [...ids].flatMap((id) => {
      const member = getMembership(organization.id, id);
      return member ? [{ id, displayName: member.displayName }] : [];
    });
  }, [organization.id, transactions]);

  const packageCatalog = useMemo(() => {
    void commerceRev;
    return commerceRemoteReadPilot
      ? []
      : listCustomerPackages(organization.id).map((pkg) => ({
          id: pkg.id,
          nameSnapshot: pkg.nameSnapshot,
        }));
  }, [commerceRemoteReadPilot, organization.id, commerceRev]);

  const rows = useMemo(
    () =>
      buildTransactionWorkspaceRows({
        organizationId: organization.id,
        transactions,
        customers: commerceRemoteReadPilot
          ? remoteCustomers.map((row) => ({
              id: row.id,
              organizationId: organization.id,
              name: row.name,
              phone: row.phone,
            }))
          : customers,
        locations,
        staff,
        appointments,
        catalog,
        packageCatalog,
      }),
    [
      appointments,
      catalog,
      commerceRemoteReadPilot,
      customers,
      locations,
      organization.id,
      packageCatalog,
      remoteCustomers,
      staff,
      transactions,
    ],
  );

  const branchRows = useMemo(() => branch ? rows.filter(row=>row.locationId===branch) : rows,[branch,rows]);

  const visible = useMemo(
    () =>
      filterTransactionRows(branchRows, {
        status: statusFilter,
        // In paged mode the server already applied the search box (member /
        // receipt); re-applying it here would drop phone matches, because
        // page rows carry no phone number.
        query: commerceRemoteReadPilot ? "" : query,
        date: dateFilter,
        payment: paymentFilter,
        now,
      }),
    [branchRows, commerceRemoteReadPilot, dateFilter, now, paymentFilter, query, statusFilter],
  );

  // In paged mode the header totals come from the server summary (bounded
  // today / this-month windows), not from the current page. A null server
  // summary means the totals are unavailable and the UI shows "—" instead
  // of a wrong total.
  const serverSummary = commerceRemoteReadPilot && pagedState.status === "data"
    ? pagedState.summary
    : null;
  const serverBreakdown = commerceRemoteReadPilot && pagedState.status === "data"
    ? pagedState.breakdown
    : null;
  const summary = useMemo(
    () => (commerceRemoteReadPilot ? serverSummary : countTransactionSummary(branchRows, now)),
    [branchRows, commerceRemoteReadPilot, now, serverSummary],
  );
  const breakdown = useMemo(
    () => (commerceRemoteReadPilot ? serverBreakdown : countTodayPaymentBreakdown(branchRows, now)),
    [branchRows, commerceRemoteReadPilot, now, serverBreakdown],
  );
  const summaryReady = Boolean(summary);

  // Detail on demand: list rows carry lines and payments, but a row selected
  // from a deep link (or a row whose lines were not returned) is enriched
  // with its receipt detail so the quick view shows the full lines,
  // payments, and the Booking customer profile link.
  useEffect(() => {
    if (!commerceRemoteReadPilot || !selectedTransactionId) return;
    const row = rows.find((candidate) => candidate.transactionId === selectedTransactionId);
    if (!row || row.transaction.ledgerOnly || row.transaction.items.length > 0) return;
    if (enriched[selectedTransactionId]) return;
    let cancelled = false;
    const isFinance = row.transaction.id.startsWith("finance:");
    const source = isFinance ? ("finance" as const) : ("booking" as const);
    const detail = isFinance
      ? row.transaction.id.slice("finance:".length)
      : row.transaction.id;
    void fetchPagedReceiptDetail(organization.id, source, detail).then((detailResult) => {
      if (cancelled || !detailResult) return;
      if (detailResult.bookingCustomerAppId) {
        detailResult.transaction.bookingCustomerAppId = detailResult.bookingCustomerAppId;
      }
      setEnriched((previous) => ({ ...previous, [selectedTransactionId]: detailResult.transaction }));
    });
    return () => {
      cancelled = true;
    };
  }, [commerceRemoteReadPilot, enriched, organization.id, rows, selectedTransactionId]);

  // Deep link (?id=<managementKey>): the linked receipt may live on a later
  // page, so fetch it directly once the first page has loaded and prepend
  // it to the list. This is the transaction-continuation path (including
  // resuming a verified oil bag payment from a receipt link).
  useEffect(() => {
    if (!commerceRemoteReadPilot || !inboundId) return;
    if (deepLinkAttempted.current === inboundId) return;
    if (rows.some((candidate) => candidate.transactionId === inboundId)) return;
    if (pagedState.status !== "data") return;
    deepLinkAttempted.current = inboundId;
    let cancelled = false;
    void fetchReceiptByManagementKey(organization.id, inboundId).then((detailResult) => {
      if (cancelled || !detailResult) return;
      setDeepLinked(detailResult.transaction);
    });
    return () => {
      cancelled = true;
    };
  }, [commerceRemoteReadPilot, deepLinkAttempted, inboundId, organization.id, pagedState, rows]);

  const selectedFromAll = resolveSelectedTransactionRow(rows, selectedTransactionId);
  const selectedStillVisible = !shouldResetTransactionSelection({
    selectedTransactionId,
    visibleRows: visible,
  });
  const selectedRow =
    selectedFromAll && (selectedStillVisible || selectedTransactionId === inboundId)
      ? selectedFromAll
      : selectedStillVisible
        ? resolveSelectedTransactionRow(visible, selectedTransactionId)
        : null;
  const showQuickView = shouldRenderTransactionQuickView(selectedRow);
  const quickViewModel = selectedRow
    ? mapTransactionQuickView(selectedRow, catalog)
    : null;

  function selectTransaction(id: string) {
    setSelectedTransactionId(id);
    setVoidError("");
  }

  function closeQuickView() {
    setSelectedTransactionId(null);
    setVoidError("");
  }

  function applyFilters(next: {
    status?: TransactionListStatusFilter;
    date?: TransactionDateFilter;
    payment?: TransactionPaymentFilter;
    query?: string;
  }) {
    const merged = {
      status: next.status ?? filters.status,
      date: next.date ?? filters.date,
      payment: next.payment ?? filters.payment,
      query: next.query ?? filters.query,
    };
    setFilters(merged);
    // A filter change restarts the paged search from page 1.
    setPage(1);
    setCursors([""]);
    const nextVisible = filterTransactionRows(branchRows, {
      status: merged.status,
      query: commerceRemoteReadPilot ? "" : merged.query,
      date: merged.date,
      payment: merged.payment,
      now,
    });
    if (
      shouldResetTransactionSelection({
        selectedTransactionId,
        visibleRows: nextVisible,
      })
    ) {
      setSelectedTransactionId(null);
    }
  }

  function goPage(nextPage: number) {
    if (nextPage < 1 || nextPage === page) return;
    if (nextPage > page) {
      const cursor = pagedState.status === "data" ? pagedState.nextCursor : null;
      if (!cursor) return;
      setCursors((previous) => [...previous.slice(0, page), cursor]);
    }
    setPage(nextPage);
    setSelectedTransactionId(null);
  }

  function handleRowKeyDown(event: KeyboardEvent<HTMLElement>, id: string) {
    if (!isTransactionRowKeyboardActivation(event.key)) return;
    event.preventDefault();
    selectTransaction(id);
  }

  function confirmVoid(reason: string) {
    if (!selectedRow || voidBusy) return;
    const transactionId = selectedRow.transactionId;
    setVoidBusy(true);
    setVoidError("");
    if (!commerceRemoteReadPilot) {
      try {
        voidTransaction(organization.id, transactionId, {
          actorStaffId: staffId,
          reason,
        });
      } catch (err) {
        setVoidError(err instanceof Error ? err.message : "作廢失敗");
      } finally {
        setVoidBusy(false);
      }
      return;
    }
    void (async () => {
      try {
        const response = await fetch("/api/staff/transactions/void", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            organizationId: organization.id,
            transactionId,
            reason,
          }),
        });
        const payload = (await response.json().catch(() => null)) as
          | { ok?: boolean; error?: string }
          | null;
        if (!response.ok || !payload?.ok) {
          throw new Error(payload?.error ?? "作廢失敗，請重新載入後再試");
        }
        setVoidedOverrides((previous) => ({
          ...previous,
          [transactionId]: { reason, at: new Date().toISOString() },
        }));
      } catch (err) {
        setVoidError(err instanceof Error ? err.message : "作廢失敗");
      } finally {
        setVoidBusy(false);
      }
    })();
  }

  const loaded = isClient && (!commerceRemoteReadPilot || pagedState.status === "data");
  const canRefund = membership?.role === "OWNER" || membership?.role === "MANAGER";
  const selectedLedgerOnly = Boolean(selectedRow?.transaction.ledgerOnly);
  const canVoidSelected = canVoid && !selectedLedgerOnly;
  const voidUnavailableReason = selectedLedgerOnly
    ? "這是儲值／套票帳務紀錄，不能直接作廢，請作廢原交易。"
    : !canVoid
      ? "只有店主／店長可以作廢，請請主管登入後操作。"
      : undefined;
  const hasActiveFilter =
    statusFilter !== "all" || dateFilter !== "all" || paymentFilter !== "all" ||
    query.trim() !== "" || branch !== "";
  const emptyAll = isClient && rows.length === 0 && (!commerceRemoteReadPilot || !hasActiveFilter);
  const emptyFiltered =
    isClient &&
    ((rows.length === 0 && commerceRemoteReadPilot && hasActiveFilter) ||
      (rows.length > 0 && visible.length === 0));
  const contextLabel = [organization.name, currentLocation?.name]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      data-transactions-workspace
      data-has-quickview={showQuickView ? "true" : "false"}
      className="min-w-0"
    >
      <header className="mb-3 flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-0.5">
          <p className="text-[11px] tracking-[0.18em] text-secondary-text">
            {PLATFORM_NAME}
          </p>
          <h1 className="text-xl font-semibold tracking-tight text-text sm:text-2xl">
            交易紀錄
          </h1>
          <p className="text-sm text-secondary-text">查看所有收款與交易明細</p>
          {contextLabel ? (
            <p className="text-[12px] text-secondary-text/80">{contextLabel}</p>
          ) : null}
        </div>
      </header>

      <section className="mb-2.5 grid grid-cols-2 gap-2 min-[1200px]:grid-cols-4 min-[1200px]:gap-3">
        <SummaryCard
          label="今日實收"
          value={loaded && summaryReady ? formatTwd(summary!.todayExternalInflowMinor) : "—"}
          accent="success"
          emphasis="amount"
        />
        <SummaryCard
          label="今日交易"
          value={loaded && summaryReady ? `${summary!.todayTransactionCount} 筆` : "—"}
          emphasis="count"
        />
        <SummaryCard
          label="本月實收"
          value={loaded && summaryReady ? formatTwd(summary!.monthExternalInflowMinor) : "—"}
          hint="外部付款"
          accent="primary"
          emphasis="amount"
        />
        <SummaryCard
          label="已作廢"
          value={loaded && summaryReady ? `${summary!.voidedCount} 筆` : "—"}
          emphasis="count"
        />
      </section>

      <section
        data-transactions-breakdown
        className="mb-3 flex min-h-[80px] flex-col justify-center gap-1.5 rounded-2xl border border-border bg-surface px-3.5 py-2 min-[1200px]:h-[92px] min-[1200px]:max-h-[100px] min-[1200px]:py-2"
      >
        <BreakdownRow
          title="今日收款方式"
          items={(breakdown?.external ?? []).map((row) => ({
            key: String(row.method),
            label: row.label,
            amountMinor: isClient ? row.amountMinor : 0,
            count: isClient ? row.count : 0,
          }))}
        />
        <BreakdownRow
          title="今日權益抵用"
          items={[
            {
              key: "PACKAGE_REDEMPTION",
              label: isClient && summary
                ? `套票 ${summary.todayPackageSessions} 堂`
                : "套票",
              amountMinor: isClient && summary ? summary.todayPackageRedeemedMinor : 0,
              count: isClient && summary ? summary.todayPackageSessions : 0,
              unit: "堂",
            },
            {
              key: "STORED_VALUE",
              label:"儲值金抵用",
              amountMinor:breakdown?.nonCash.find(row=>row.method==="STORED_VALUE")?.amountMinor ?? 0,
              count:breakdown?.nonCash.find(row=>row.method==="STORED_VALUE")?.count ?? 0,
              unit: "筆",
            },
          ]}
        />
      </section>

      <div
        data-transactions-workspace-split
        data-transactions-gap={showQuickView ? TRANSACTIONS_WORKSPACE_GAP_PX : 0}
        className={cn("flex items-start", showQuickView && "min-[1200px]:gap-4")}
      >
        <div className="min-w-0 flex-1">
          <div
            data-transactions-toolbar
            className="mb-2.5 rounded-2xl border border-border bg-surface px-3 py-2"
          >
            <div className="flex flex-col gap-1.5 min-[720px]:flex-row min-[720px]:items-center min-[720px]:justify-between">
              <div className="flex min-w-0 flex-wrap gap-1">
                {TRANSACTION_STATUS_FILTER_OPTIONS.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    data-transactions-filter={entry.id}
                    onClick={() => applyFilters({ status: entry.id })}
                    className={cn(
                      "h-7 min-h-7 shrink-0 rounded-full px-2.5 text-[12px] font-medium transition-colors",
                      statusFilter === entry.id
                        ? "bg-primary text-white"
                        : "bg-[#F6F1EE] text-text hover:bg-primary-light",
                    )}
                  >
                    {entry.label}
                  </button>
                ))}
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5 min-[980px]:max-w-xl min-[980px]:flex-row min-[980px]:items-center">
                <div className="relative min-w-0 flex-1">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary-text"
                    aria-hidden
                  />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => applyFilters({ query: event.target.value })}
                    placeholder="搜尋客戶姓名、電話或交易編號"
                    className="h-9 min-h-9 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-[13px] text-text outline-none ring-primary/30 placeholder:text-secondary-text focus:ring-2"
                    aria-label="搜尋客戶姓名、電話或交易編號"
                  />
                </div>
                <div className="flex min-w-0 flex-wrap gap-1">
                  {TRANSACTION_DATE_FILTER_OPTIONS.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      data-transactions-date={entry.id}
                      onClick={() => applyFilters({ date: entry.id })}
                      className={cn(
                        "h-7 min-h-7 rounded-full px-2 text-[11px] font-medium transition-colors",
                        dateFilter === entry.id
                          ? "bg-primary text-white"
                          : "bg-[#F6F1EE] text-text hover:bg-primary-light",
                      )}
                    >
                      {entry.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="mt-1.5 flex min-w-0 flex-wrap gap-1">
              {locations.length>1 && (
                <select aria-label="分店" value={branch}
                  className="h-7 rounded-full border border-border bg-surface px-2 text-[11px]"
                  onChange={event=>{setBranch(event.target.value);setPage(1);setCursors([""]);setSelectedTransactionId(null);}}>
                  <option value="">全部分店</option>
                  {locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}
                </select>
              )}
              {TRANSACTION_PAYMENT_FILTER_OPTIONS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  data-transactions-payment={entry.id}
                  onClick={() => applyFilters({ payment: entry.id })}
                  className={cn(
                    "h-7 min-h-7 rounded-full px-2 text-[11px] font-medium transition-colors",
                    paymentFilter === entry.id
                      ? "bg-primary text-white"
                      : "bg-[#F6F1EE] text-text hover:bg-primary-light",
                  )}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          </div>

          {commerceRemoteReadPilot && pagedState.status==="error" ? (
            <Card padding="lg" className="text-center">
              <p role="alert">{pagedState.message}</p>
              <Button className="mt-3" onClick={()=>window.location.reload()}>重新載入</Button>
            </Card>
          ) : !loaded ? (
            <ListSkeleton />
          ) : emptyAll ? (
            <Card padding="lg" className="text-center">
              <ReceiptText className="mx-auto h-10 w-10 text-primary/50" aria-hidden />
              <p className="mt-3 text-[15px] font-medium text-text">尚無交易紀錄</p>
              <p className="mt-1 text-sm text-secondary-text">
                完成結帳後，交易會自動出現在這裡。
                <br />
                你可以前往「結帳」查看目前待收款項目。
              </p>
              <Link href="/staff/checkout" className="mt-4 inline-flex">
                <Button className="h-10 min-h-10 rounded-full px-4 text-[13px]">
                  前往結帳
                </Button>
              </Link>
            </Card>
          ) : emptyFiltered ? (
            <Card padding="lg" className="text-center">
              <p className="text-[15px] font-medium text-text">找不到符合的交易</p>
              <p className="mt-1 text-sm text-secondary-text">
                試試調整搜尋、狀態、日期或付款方式
              </p>
            </Card>
          ) : (
            <>
              <div
                data-transactions-list
                className="hidden overflow-hidden rounded-2xl border border-border bg-surface min-[1200px]:block"
              >
                <div className="grid grid-cols-[64px_minmax(140px,1.1fr)_minmax(120px,1fr)_minmax(120px,1.1fr)_72px_88px_72px_64px_24px] bg-[#FAF7F5]/80 px-4 py-2 text-[11px] text-secondary-text">
                  <span>時間</span>
                  <span>客戶</span>
                  <span>內容</span>
                  <span>付款 / 抵用</span>
                  <span>經手人</span>
                  <span>服務金額</span>
                  <span>實收</span>
                  <span>狀態</span>
                  <span className="sr-only">開啟</span>
                </div>
                {visible.map((row) => (
                  <DesktopRow
                    key={row.transactionId}
                    row={row}
                    selected={selectedTransactionId === row.transactionId}
                    onSelect={selectTransaction}
                    onPointerDown={selectFromPointer}
                    onKeyDown={handleRowKeyDown}
                  />
                ))}
              </div>

              <div className="space-y-2.5 min-[1200px]:hidden">
                {visible.map((row) => (
                  <MobileCard
                    key={row.transactionId}
                    row={row}
                    selected={selectedTransactionId === row.transactionId}
                    onSelect={selectTransaction}
                    onPointerDown={selectFromPointer}
                    onKeyDown={handleRowKeyDown}
                  />
                ))}
              </div>
            </>
          )}
          {commerceRemoteReadPilot && loaded && !emptyAll && !emptyFiltered && (
            <nav className="mt-3 flex flex-wrap gap-2" aria-label="交易分頁">
              {page > 1 && (
                <button
                  type="button"
                  className="h-9 min-h-9 rounded-xl border border-border bg-surface px-4 text-[13px] text-text"
                  onClick={() => goPage(page - 1)}
                >
                  上一頁
                </button>
              )}
              {pagedState.status === "data" && pagedState.more && (
                <button
                  type="button"
                  className="h-9 min-h-9 rounded-xl border border-border bg-surface px-4 text-[13px] text-text"
                  onClick={() => goPage(page + 1)}
                >
                  下一頁
                </button>
              )}
            </nav>
          )}
        </div>

        {showQuickView && selectedRow && quickViewModel ? (
          <div className="hidden min-[1200px]:block">
            <TransactionQuickView
              key={selectedRow.transactionId}
              model={quickViewModel}
              profileId={commerceRemoteReadPilot ? selectedRow.transaction.bookingCustomerAppId ?? null : undefined}
              ledgerOnly={selectedRow.transaction.ledgerOnly}
              refundReceipt={canRefund && selectedRow.transaction.financePackageRefund && selectedRow.status.kind==="COMPLETED" ? selectedRow.transactionNumber : undefined}
              canVoid={canVoidSelected}
              voidUnavailableReason={voidUnavailableReason}
              voidBusy={voidBusy}
              voidError={voidError}
              onClose={closeQuickView}
              onConfirmVoid={confirmVoid}
            />
          </div>
        ) : null}
      </div>

      {showQuickView && selectedRow && quickViewModel ? (
        <div className="min-[1200px]:hidden">
          <TransactionQuickView
            key={selectedRow.transactionId}
            model={quickViewModel}
              profileId={commerceRemoteReadPilot ? selectedRow.transaction.bookingCustomerAppId ?? null : undefined}
              ledgerOnly={selectedRow.transaction.ledgerOnly}
              refundReceipt={canRefund && selectedRow.transaction.financePackageRefund && selectedRow.status.kind==="COMPLETED" ? selectedRow.transactionNumber : undefined}
            canVoid={canVoidSelected}
            voidUnavailableReason={voidUnavailableReason}
            voidBusy={voidBusy}
            voidError={voidError}
            onClose={closeQuickView}
            onConfirmVoid={confirmVoid}
          />
        </div>
      ) : null}
    </div>
  );
}

export function TransactionsPageClient({
  commerceRemoteReadPilot = false,
}: {
  commerceRemoteReadPilot?: boolean;
}) {
  return (
    <Suspense fallback={<p className="text-sm text-secondary-text">載入交易…</p>}>
      <TransactionsInner commerceRemoteReadPilot={commerceRemoteReadPilot} />
    </Suspense>
  );
}

function SummaryCard({
  label,
  value,
  hint,
  accent = "default",
  emphasis = "amount",
}: {
  label: string;
  value: number | string;
  hint?: string;
  accent?: "default" | "primary" | "warning" | "success";
  emphasis?: "amount" | "count";
}) {
  return (
    <div
      data-transactions-summary
      data-emphasis={emphasis}
      className="flex h-[72px] min-h-[72px] max-h-[76px] min-w-0 flex-col justify-center rounded-2xl border border-border bg-surface px-3.5 py-2 shadow-[0_1px_1px_rgba(48,43,43,0.025)]"
    >
      <p
        className={cn(
          "leading-none tracking-tight tabular-nums",
          emphasis === "amount"
            ? "text-[22px] font-semibold sm:text-[26px]"
            : "text-[16px] font-medium sm:text-[18px] text-secondary-text",
          emphasis === "amount" ? SUMMARY_VALUE[accent] : "text-secondary-text",
        )}
      >
        {value}
      </p>
      <p className="mt-1.5 text-[10px] leading-tight text-secondary-text">
        {label}
        {hint ? (
          <span className="ml-1 font-normal text-secondary-text/65">· {hint}</span>
        ) : null}
      </p>
    </div>
  );
}

function BreakdownRow({
  title,
  items,
}: {
  title: string;
  items: Array<{
    key: string;
    label: string;
    amountMinor: number;
    count: number;
    unit?: string;
  }>;
}) {
  return (
    <div className="flex min-w-0 items-baseline gap-3">
      <p className="w-[72px] shrink-0 text-[11px] font-medium text-secondary-text min-[1200px]:w-[84px]">
          {title}
        </p>
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5 min-[1200px]:gap-x-4">
        {items.map((item) => {
          const active = item.amountMinor > 0;
          return (
            <p
              key={item.key}
              className={cn(
                "whitespace-nowrap text-[12px] tabular-nums",
                active ? "text-text" : "text-secondary-text/55",
              )}
            >
              <span className={active ? "font-medium" : ""}>{item.label}</span>
              <span className={cn("ml-1.5", active && "font-semibold")}>
                {formatTwd(item.amountMinor)}
              </span>
              <span className="ml-1 text-[11px] text-secondary-text/80">
                {item.unit === "堂" ? `${item.count} 堂` : `${item.count} 筆`}
              </span>
            </p>
          );
        })}
      </div>
    </div>
  );
}

interface RowProps {
  row: TransactionWorkspaceRow;
  selected: boolean;
  onSelect: (id: string) => void;
  onPointerDown: (event: SyntheticEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>, id: string) => void;
}

function DesktopRow({
  row,
  selected,
  onSelect,
  onPointerDown,
  onKeyDown,
}: RowProps) {
  const time = formatTransactionTimestamp(row.completedAt);
  const handlerName = row.beauticianName || row.cashierName;

  return (
    <div
      data-transactions-row
      data-transaction-id={row.transactionId}
      aria-pressed={selected}
      className={cn(
        "relative grid min-h-[74px] cursor-pointer grid-cols-[64px_minmax(140px,1.1fr)_minmax(120px,1fr)_minmax(120px,1.1fr)_72px_88px_72px_64px_24px] items-center border-b border-[#EFE8E4]/80 px-4 last:border-b-0",
        "hover:bg-[#F7F2F0]",
        selected && "bg-[#FBF4F3]",
      )}
      onPointerDown={onPointerDown}
      onMouseDown={onPointerDown}
      onClick={() => onSelect(row.transactionId)}
    >
      {selected ? (
        <span
          data-transactions-row-accent
          className="pointer-events-none absolute inset-y-0 left-0 z-20 w-[3px] bg-[#C56B70]"
          aria-hidden
        />
      ) : null}
      <button
        type="button"
        data-transactions-row-focus
        aria-label={`${row.customerName}，開啟交易詳情`}
        aria-pressed={selected}
        className="absolute inset-0 z-10 cursor-pointer rounded-none bg-transparent"
        onPointerDown={onPointerDown}
        onMouseDown={onPointerDown}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(row.transactionId);
        }}
        onKeyDown={(event) => onKeyDown(event, row.transactionId)}
      />
      <div className="pointer-events-none relative z-0 pr-2">
        <p className="text-[12px] tabular-nums text-secondary-text">
          {time.timeLabel || "—"}
        </p>
        <p className="text-[11px] text-secondary-text/75">
          {time.dateLabel.slice(5) || ""}
        </p>
      </div>
      <div className="pointer-events-none relative z-0 flex min-w-0 items-center gap-2.5 pr-2">
        <Avatar initials={row.customerInitials} size="sm" className="gap-0" />
        <div className="min-w-0">
          <p className="truncate text-[14px] font-semibold text-text">
            {row.customerName}
          </p>
          {row.customerPhone ? (
            <p className="truncate text-[12px] text-secondary-text">{row.customerPhone}</p>
          ) : null}
        </div>
      </div>
      <div className="pointer-events-none relative z-0 min-w-0 pr-2">
        <p className="truncate text-[14px] font-medium text-text">{row.lineSummary}</p>
        <p className="truncate text-[11px] text-secondary-text">{row.transactionNumber}</p>
      </div>
      <div className="pointer-events-none relative z-0 pr-2">
        <span className="inline-flex max-w-full truncate text-[12px] text-secondary-text">
          {row.paymentBadge}
        </span>
      </div>
      <div className="pointer-events-none relative z-0 truncate pr-2 text-[12px] text-secondary-text">
        {handlerName || ""}
      </div>
      <div className="pointer-events-none relative z-0 pr-2">
        <p className="text-[14px] font-semibold tabular-nums text-text">
          {formatTwd(row.serviceValueMinor)}
        </p>
      </div>
      <div className="pointer-events-none relative z-0 pr-2">
        <p className="text-[14px] font-semibold tabular-nums text-text">
          {formatTwd(row.collectedMinor)}
        </p>
      </div>
      <div className="pointer-events-none relative z-0 pr-1">
        <span
          className={cn(
            "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
            STATUS_PILL[row.status.kind],
          )}
        >
          {row.status.title}
        </span>
      </div>
      <div className="pointer-events-none relative z-0 flex justify-end text-secondary-text">
        <ChevronRight className="h-4 w-4" aria-hidden />
      </div>
    </div>
  );
}

function MobileCard({
  row,
  selected,
  onSelect,
  onPointerDown,
  onKeyDown,
}: RowProps) {
  const time = formatTransactionTimestamp(row.completedAt);
  const handlerName = row.beauticianName || row.cashierName;

  return (
    <div
      data-transactions-row
      data-transaction-id={row.transactionId}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${row.customerName}，開啟交易詳情`}
      className={cn(
        "cursor-pointer rounded-2xl border border-border bg-surface px-3.5 py-3 outline-none transition-colors",
        "hover:border-primary/30 focus-visible:bg-primary-light/30",
        selected && "border-primary/40 bg-[#FBF4F3]",
      )}
      onPointerDown={onPointerDown}
      onMouseDown={onPointerDown}
      onClick={() => onSelect(row.transactionId)}
      onKeyDown={(event) => onKeyDown(event, row.transactionId)}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 truncate text-[14px] font-semibold text-text">
          {row.customerName}
        </p>
        <p className="shrink-0 text-right text-[13px] tabular-nums text-text">
          <span className="block font-semibold">{formatTwd(row.serviceValueMinor)}</span>
          <span className="block text-[12px] text-secondary-text">
            實收 {formatTwd(row.collectedMinor)}
          </span>
        </p>
      </div>
      <p className="mt-0.5 truncate text-[13px] text-text">{row.lineSummary}</p>
      <p className="mt-1 truncate text-[12px] text-[#6E6666]">
        {[time.dateLabel, time.timeLabel, row.paymentBadge, handlerName].filter(Boolean).join(" · ")}
      </p>
      <p className="mt-1 truncate text-[11px] text-secondary-text">{row.transactionNumber}</p>
      <div className="mt-1.5 flex items-center justify-between">
        <span
          className={cn(
            "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
            STATUS_PILL[row.status.kind],
          )}
        >
          {row.status.title}
        </span>
        <ChevronRight className="h-4 w-4 text-secondary-text" aria-hidden />
      </div>
    </div>
  );
}
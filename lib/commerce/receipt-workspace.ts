/**
 * Paged receipt search -> transaction workspace mapping (STEP 2).
 *
 * The old workspace overview used to pull the whole transaction history
 * (getProductionTransactionHistory, up to 250 x 80 rows) and filter it in the
 * browser. The workspace now reads the merged, paged receipt search
 * (GET /api/staff/transactions?view=receipts&source=all, 20 rows a page).
 * This module is the only place that converts a receipt-search row into the
 * Transaction domain object the workspace rows are built from.
 *
 * It is intentionally pure: no fetch, no store, no Supabase client, so it can
 * be unit-tested in isolation. It never invents money: receipt rows carry
 * their own totals, lines and payments; event rows (wallet / package ledger
 * movements) carry only their own delta and are marked ledgerOnly, exactly
 * like the wallet TOP_UP rows the old history produced.
 *
 * Known limits (kept, not papered over):
 * - List rows have no staff id, so the quick view cannot show the cashier in
 *   paged mode until a detail fetch enriches the row.
 * - List rows have no customer db id (the receipts API strips it), so the
 *   workspace synthesises one customer entry per receipt from the member
 *   name; phone search is served server-side by the member filter.
 * - financeRefundStage is not part of the receipt search, so a refunded
 *   Finance receipt is not re-labelled in the workspace list; refund detail
 *   stays in the receipt detail view (staff_transaction_refunds).
 */
import type {
  PaymentMethod,
  Transaction,
  TransactionItemSnapshot,
  TransactionPaymentSnapshot,
  TransactionStatus,
} from "@/lib/commerce/domain";

export type ReceiptWorkspaceSource = "booking" | "finance" | "wallet" | "package";

export type ReceiptWorkspaceEvent = "wallet" | "package";

export interface ReceiptWorkspaceRowInput {
  id: string;
  source?: ReceiptWorkspaceSource;
  event?: ReceiptWorkspaceEvent;
  eventType?: string;
  delta?: number | null;
  transaction_number?: string | null;
  completed_at: string;
  status?: string | null;
  total_minor?: number | null;
  subtotal_minor?: number | null;
  discount_total_minor?: number | null;
  location_id?: string | null;
  /** Canonical workspace id from the receipts API (finance:<uuid> or a Booking app id). */
  managementKey?: string | null;
  originalReceipt?: string | null;
  member?: { full_name?: string | null } | null;
  lines?: Array<{
    type?: string | null;
    name_snapshot: string;
    quantity: number;
    line_total_minor: number;
  }> | null;
  payments?: Array<{ method: string; amount_minor: number; note?: string | null }> | null;
}

export interface ReceiptWorkspaceCustomer {
  id: string;
  organizationId: string;
  name: string;
  phone: string;
}

export interface ReceiptWorkspaceMapped {
  transaction: Transaction;
  customer: ReceiptWorkspaceCustomer;
}

const PAYMENT_METHODS: ReadonlySet<string> = new Set([
  "CASH",
  "CARD",
  "TRANSFER",
  "OTHER",
  "STORED_VALUE",
]);

const ITEM_TYPES: ReadonlySet<string> = new Set([
  "SERVICE",
  "PRODUCT",
  "CUSTOM",
  "PACKAGE_PURCHASE",
  "STORED_VALUE_TOP_UP",
]);

function asStatus(value: string | null | undefined): TransactionStatus {
  return value === "VOIDED" ? "VOIDED" : "COMPLETED";
}

function asPaymentMethod(value: string): PaymentMethod | null {
  return PAYMENT_METHODS.has(value) ? (value as PaymentMethod) : null;
}

function eventLabel(row: ReceiptWorkspaceRowInput): string {
  if (row.event === "package") {
    return (row.eventType === "REDEMPTION" ? "套票扣堂" : "套票堂數沖銷") +
      ` · ${row.delta ?? 0} 堂`;
  }
  const label =
    row.eventType === "PAYMENT"
      ? "儲值金扣款"
      : row.eventType === "REVERSAL"
        ? "儲值金沖銷"
        : "儲值金入帳";
  return label;
}

function mapLines(row: ReceiptWorkspaceRowInput): TransactionItemSnapshot[] {
  if (!row.lines?.length) return [];
  return row.lines.map((line, index) => {
    const quantity = Number.isFinite(line.quantity) && line.quantity > 0 ? line.quantity : 1;
    const lineTotal = Number.isFinite(line.line_total_minor) ? line.line_total_minor : 0;
    return {
      id: `${row.id}:line:${index}`,
      type: line.type && ITEM_TYPES.has(line.type) ? (line.type as TransactionItemSnapshot["type"]) : "CUSTOM",
      nameSnapshot: line.name_snapshot,
      unitPrice: Math.round(lineTotal / quantity),
      quantity,
      lineSubtotal: lineTotal,
      discountAmount: 0,
      lineTotal,
    };
  });
}

function mapPayments(row: ReceiptWorkspaceRowInput): TransactionPaymentSnapshot[] {
  if (!row.payments?.length) return [];
  return row.payments.flatMap((payment, index) => {
    const method = asPaymentMethod(payment.method);
    if (!method) return [];
    return [
      {
        id: `${row.id}:payment:${index}`,
        method,
        amount: Number.isFinite(payment.amount_minor) ? payment.amount_minor : 0,
        note: payment.note?.trim() ? payment.note.trim() : undefined,
        paidAt: row.completed_at,
      },
    ];
  });
}

/**
 * Convert one receipt-search row (receipt or ledger event) into a workspace
 * Transaction plus the synthesised customer entry the workspace rows need
 * to display the member name. The caller resolves location names from the
 * receipts API locations list; locationId here is the location app id when
 * the caller supplies the db-id -> app-id lookup, otherwise the db id.
 */
export function receiptToWorkspaceTransaction(
  organizationId: string,
  row: ReceiptWorkspaceRowInput,
  locationAppIdByDbId: ReadonlyMap<string, string>,
): ReceiptWorkspaceMapped {
  const source: ReceiptWorkspaceSource = row.source ?? "finance";
  const isEvent = Boolean(row.event);
  const memberName = row.member?.full_name?.trim() || "會員";
  const customerId = `member:${source}:${row.id}`;
  const locationId = (row.location_id && locationAppIdByDbId.get(row.location_id)) ??
    row.location_id ??
    "";

  if (isEvent) {
    const delta = Number.isFinite(row.delta) ? (row.delta as number) : 0;
    const isPackage = row.event === "package";
    const item: TransactionItemSnapshot = isPackage
      ? {
          id: `${row.id}:event`,
          type: "CUSTOM",
          nameSnapshot: eventLabel(row),
          unitPrice: 0,
          quantity: 1,
          lineSubtotal: 0,
          discountAmount: 0,
          lineTotal: 0,
          sessionCountSnapshot: delta,
        }
      : {
          id: `${row.id}:event`,
          type: "STORED_VALUE_TOP_UP",
          nameSnapshot: eventLabel(row),
          unitPrice: delta,
          quantity: 1,
          lineSubtotal: delta,
          discountAmount: 0,
          lineTotal: delta,
        };
    return {
      transaction: {
        id: `${row.event}:${row.id}`,
        organizationId,
        locationId,
        customerId,
        transactionNumber: row.originalReceipt ?? row.id,
        status: asStatus(row.status),
        items: [item],
        discounts: [],
        payments: [],
        ledgerOnly: true,
        subtotal: delta,
        discountTotal: 0,
        total: delta,
        currency: "TWD",
        createdByStaffId: "",
        completedAt: row.completed_at,
      },
      customer: { id: customerId, organizationId, name: memberName, phone: "" },
    };
  }

  const total = Number.isFinite(row.total_minor) ? (row.total_minor as number) : 0;
  const subtotal = Number.isFinite(row.subtotal_minor)
    ? (row.subtotal_minor as number)
    : total;
  const items = mapLines(row);
  const payments = mapPayments(row);
  const transaction: Transaction = {
    id:
      row.managementKey ??
      (source === "finance" ? `finance:${row.id}` : row.id),
    organizationId,
    locationId,
    customerId,
    transactionNumber: row.transaction_number ?? row.id,
    status: asStatus(row.status),
    items,
    discounts: [],
    payments,
    financePackageRefund:
      source === "finance" && items.some((item) => item.type === "PACKAGE_PURCHASE"),
    subtotal,
    discountTotal: Number.isFinite(row.discount_total_minor)
      ? (row.discount_total_minor as number)
      : 0,
    total,
    currency: "TWD",
    createdByStaffId: "",
    completedAt: row.completed_at,
  };
  return {
    transaction,
    customer: { id: customerId, organizationId, name: memberName, phone: "" },
  };
}

/**
 * Map a whole receipts page. Rows that are finance wallet mirrors of a
 * Booking receipt are already deduplicated server-side by
 * readCombinedReceiptSearch; this function does not drop rows.
 */
export function receiptsToWorkspaceTransactions(
  organizationId: string,
  rows: readonly ReceiptWorkspaceRowInput[],
  locationAppIdByDbId: ReadonlyMap<string, string>,
): { transactions: Transaction[]; customers: ReceiptWorkspaceCustomer[] } {
  const transactions: Transaction[] = [];
  const customers: ReceiptWorkspaceCustomer[] = [];
  for (const row of rows) {
    const mapped = receiptToWorkspaceTransaction(organizationId, row, locationAppIdByDbId);
    transactions.push(mapped.transaction);
    customers.push(mapped.customer);
  }
  return { transactions, customers };
}

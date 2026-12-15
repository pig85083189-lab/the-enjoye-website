/**
 * Finance stored-value collected segment (read model).
 *
 * Two Finance sources collect real money without a Booking
 * commerce_list_transactions row, so the finance pages used to miss them:
 *
 * 1. General top-up: public.stored_value_ledger_entries TOP_UP with
 *    reason MANUAL_RECEIPT:<method> and no transaction_id. A TOP_UP that
 *    carries a transaction_id is already represented by that transaction
 *    and is never counted again here. REVERSAL rows net against the
 *    TOP_UP they reverse (full reversal drops the entry, partial
 *    reversal reduces it) so reversed money is not shown as collected.
 * 2. Stored-value ticket purchase: public.ticket_stored_value_purchases
 *    (pending_draw / active). top_up_amount is prepaid stored value,
 *    bag_price is the bag product; returned purchases collected nothing
 *    net and are excluded.
 *
 * Entries are turned into synthetic COMPLETED transactions so overview /
 * income / monthly report share one basis with checkout transactions:
 * collected counts once, the top-up part lands in the stored-value
 * (prepaid) bucket and the bag part in product. Stored-value redemption
 * stays excluded from collected, as before.
 *
 * Location attribution is decided on the server (see
 * stored-value-server.ts): rows with a location belong to that location;
 * rows without one (all ticket purchases, legacy ledger rows) are only
 * attributed when the organization has exactly one location, otherwise
 * they are reported as unassigned and never guessed into a store.
 * If this segment cannot be read it fails closed: callers must show the
 * reason and must not present collected as complete.
 */
import type { PaymentMethod, Transaction } from "@/lib/commerce/domain";

export type FinanceStoredValueAvailability = "ready" | "unavailable";

export const FINANCE_STORED_VALUE_UNAVAILABLE_MESSAGE =
  "儲值入帳資料讀取失敗：一般儲值與儲值票購買未計入目前金額，實收可能少計（不是 NT$0）。";

export type FinanceStoredValueSource = "ledger_top_up" | "ticket_purchase";

/** One collected stored-value event, already attributed to the requested location. */
export type FinanceStoredValueEntry = {
  id: string;
  source: FinanceStoredValueSource;
  /** When the money was collected (ISO instant). */
  completedAt: string;
  customerId: string;
  customerName: string;
  createdByStaffId: string;
  /** Prepaid stored-value part (minor units, > 0). */
  topUpMinor: number;
  /** Bag product part for ticket purchases (minor units, >= 0). */
  bagMinor: number;
  paymentMethod: PaymentMethod;
  /** Display name for the bag item, when known. */
  bagName: string;
};

/**
 * Collected money that could not be safely attributed to the requested
 * location (or classified), so it is excluded from totals and surfaced
 * as a prompt instead of being guessed into a store.
 */
export type FinanceStoredValueUnassigned = {
  completedAt: string;
  amountMinor: number;
  source: FinanceStoredValueSource;
  reason: "no_location_multi_store" | "unknown_location" | "unknown_reason";
};

export const FINANCE_STORED_VALUE_UNASSIGNED_LABEL: Record<
  FinanceStoredValueUnassigned["reason"],
  string
> = {
  no_location_multi_store: "無門市紀錄且組織有多間門市，未歸屬",
  unknown_location: "門市對不到組織門市，未歸屬",
  unknown_reason: "儲值入帳原因不明，未分類",
};

/**
 * Stored-value writers record CREDIT_CARD / BANK_TRANSFER, while
 * transactions use CARD / TRANSFER. Map both spellings; anything else
 * is unknown and must not be guessed.
 */
export function mapStoredValuePaymentMethod(raw: unknown): PaymentMethod | null {
  if (typeof raw !== "string") return null;
  switch (raw.trim().toUpperCase()) {
    case "CASH":
      return "CASH";
    case "CREDIT_CARD":
    case "CARD":
      return "CARD";
    case "BANK_TRANSFER":
    case "TRANSFER":
      return "TRANSFER";
    case "OTHER":
      return "OTHER";
    default:
      return null;
  }
}

/** MANUAL_RECEIPT:<method> reason written by the general top-up RPC. */
export function manualReceiptMethod(reason: unknown): PaymentMethod | null {
  if (typeof reason !== "string") return null;
  const match = /^MANUAL_RECEIPT:(.+)$/.exec(reason.trim());
  return match ? mapStoredValuePaymentMethod(match[1]) : null;
}

function asInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  return null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Parse the server payload; malformed rows fail closed (throw). */
export function parseFinanceStoredValuePayload(payload: unknown): {
  entries: FinanceStoredValueEntry[];
  unassigned: FinanceStoredValueUnassigned[];
  truncated: boolean;
} {
  if (!payload || typeof payload !== "object") {
    throw new Error("儲值入帳資料格式不正確");
  }
  const body = payload as Record<string, unknown>;
  const rows = Array.isArray(body.entries) ? body.entries : null;
  const unassignedRows = Array.isArray(body.unassigned) ? body.unassigned : null;
  if (!rows || !unassignedRows) throw new Error("儲值入帳資料格式不正確");
  const entries: FinanceStoredValueEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") throw new Error("儲值入帳資料格式不正確");
    const r = row as Record<string, unknown>;
    const source = asString(r.source);
    const completedAt = asString(r.completedAt);
    const topUpMinor = asInt(r.topUpMinor);
    const bagMinor = asInt(r.bagMinor) ?? 0;
    const paymentMethod = mapStoredValuePaymentMethod(r.paymentMethod);
    if (
      !asString(r.id) ||
      (source !== "ledger_top_up" && source !== "ticket_purchase") ||
      !completedAt ||
      Number.isNaN(Date.parse(completedAt)) ||
      topUpMinor == null ||
      topUpMinor <= 0 ||
      bagMinor < 0 ||
      !paymentMethod
    ) {
      throw new Error("儲值入帳資料格式不正確");
    }
    entries.push({
      id: asString(r.id),
      source,
      completedAt,
      customerId: asString(r.customerId),
      customerName: asString(r.customerName),
      createdByStaffId: asString(r.createdByStaffId),
      topUpMinor,
      bagMinor,
      paymentMethod,
      bagName: asString(r.bagName),
    });
  }
  const unassigned: FinanceStoredValueUnassigned[] = [];
  for (const row of unassignedRows) {
    if (!row || typeof row !== "object") throw new Error("儲值入帳資料格式不正確");
    const r = row as Record<string, unknown>;
    const source = asString(r.source);
    const reason = asString(r.reason);
    const completedAt = asString(r.completedAt);
    const amountMinor = asInt(r.amountMinor);
    if (
      (source !== "ledger_top_up" && source !== "ticket_purchase") ||
      !(reason in FINANCE_STORED_VALUE_UNASSIGNED_LABEL) ||
      !completedAt ||
      Number.isNaN(Date.parse(completedAt)) ||
      amountMinor == null ||
      amountMinor <= 0
    ) {
      throw new Error("儲值入帳資料格式不正確");
    }
    unassigned.push({
      completedAt,
      amountMinor,
      source,
      reason: reason as FinanceStoredValueUnassigned["reason"],
    });
  }
  return { entries, unassigned, truncated: Boolean(body.truncated) };
}

export function isFinanceStoredValueSyntheticId(transactionId: string): boolean {
  return transactionId.startsWith("finance-sv:");
}

/**
 * Synthetic COMPLETED transactions for the attributed entries. The
 * payment is the external tender actually collected, so derived
 * collected / card totals include it exactly once; item types split
 * prepaid top-up from the bag product.
 */
export function buildStoredValueTransactions(
  entries: FinanceStoredValueEntry[],
  organizationId: string,
  locationId: string,
): Transaction[] {
  return entries.map((entry) => {
    const total = entry.topUpMinor + entry.bagMinor;
    const items: Transaction["items"] = [
      {
        id: `${entry.id}:top-up`,
        type: "STORED_VALUE_TOP_UP",
        nameSnapshot:
          entry.source === "ticket_purchase" ? "儲值票儲值（預收）" : "儲值金入帳",
        unitPrice: entry.topUpMinor,
        quantity: 1,
        lineSubtotal: entry.topUpMinor,
        discountAmount: 0,
        lineTotal: entry.topUpMinor,
      },
    ];
    if (entry.bagMinor > 0) {
      items.push({
        id: `${entry.id}:bag`,
        type: "PRODUCT",
        nameSnapshot: entry.bagName.trim() || "儲值福袋",
        unitPrice: entry.bagMinor,
        quantity: 1,
        lineSubtotal: entry.bagMinor,
        discountAmount: 0,
        lineTotal: entry.bagMinor,
      });
    }
    return {
      id: `finance-sv:${entry.source}:${entry.id}`,
      organizationId,
      locationId,
      customerId: entry.customerId || `finance-sv-customer:${entry.id}`,
      transactionNumber:
        entry.source === "ticket_purchase"
          ? `儲值票 ${entry.id.slice(0, 8)}`
          : `儲值入帳 ${entry.id.slice(0, 8)}`,
      status: "COMPLETED",
      items,
      discounts: [],
      payments: [
        {
          id: `${entry.id}:payment`,
          method: entry.paymentMethod,
          amount: total,
          paidAt: entry.completedAt,
        },
      ],
      subtotal: total,
      discountTotal: 0,
      total,
      currency: "TWD",
      createdByStaffId: entry.createdByStaffId,
      completedAt: entry.completedAt,
      ledgerOnly: true,
    };
  });
}

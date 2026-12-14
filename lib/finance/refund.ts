/**
 * Finance refund events (read model).
 *
 * Basis (no double deduction):
 * - Gross collected counts COMPLETED transactions only; VOIDED originals are
 *   already excluded from every period, so a refund/void of a VOIDED original
 *   is shown for visibility but deducts 0 again.
 * - A completed refund whose original is still COMPLETED (e.g. partial oil
 *   refund) deducts in the refund period (Asia/Taipei), labelled with the
 *   original transaction date, so cross-period refunds reduce the period the
 *   money went out.
 * - Stored-value returned to the wallet is not cash and never deducts from
 *   collected cash; it is reported separately.
 * Events come from public.finance_refund_events (Finance Supabase). Until
 * that SQL is applied the read fails closed: callers must show the reason
 * and must not present gross collected as net.
 */
import { isYmdInRange, taipeiYmdFromInstant, type FinanceDateRange } from "./period";

export type FinanceRefundSource = "oil" | "course" | "package" | "top_up" | "void";

export const FINANCE_REFUND_SOURCE_LABEL: Record<FinanceRefundSource, string> = {
  oil: "精油福袋退款",
  course: "課程福袋退款",
  package: "套票退款",
  top_up: "儲值福袋退款",
  void: "交易作廢",
};

export type FinanceRefundEvent = {
  id: string;
  source: FinanceRefundSource;
  /** When the refund/void completed (ISO instant). */
  refundedAt: string;
  refundYmd: string;
  originalTransactionId: string;
  originalTransactionNumber: string;
  originalCompletedAt: string;
  originalStatus: "COMPLETED" | "VOIDED";
  /** Cash-equivalent refund amount (external tenders), minor units. */
  amountMinor: number;
  /** Amount deducted from collected cash in the refund period. */
  deductedMinor: number;
  /** Returned to stored-value wallet; not cash, never deducted. */
  storedValueReturnedMinor: number;
};

export type FinanceRefundAvailability = "ready" | "unavailable";

export const FINANCE_REFUND_UNAVAILABLE_MESSAGE =
  "退款資料尚未啟用：需先在 Finance 資料庫執行退款串接 SQL。目前金額是未扣退款的收款，不是淨實收。";

export function isFinanceRefundUnavailableError(error: unknown): boolean {
  const code =
    typeof error === "object" && error && "code" in error
      ? String((error as { code?: string }).code ?? "")
      : "";
  if (code === "PGRST202" || code === "42883" || code === "42P01") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /finance_refund_events/i.test(message) &&
    /(does not exist|schema cache|could not find|not found)/i.test(message);
}

function asInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  return null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const SOURCES: FinanceRefundSource[] = ["oil", "course", "package", "top_up", "void"];

/** Parse one RPC row; returns null for malformed rows (caller fails closed). */
export function financeRefundEventFromRow(row: unknown): FinanceRefundEvent | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const source = asString(r.source) as FinanceRefundSource;
  const refundedAt = asString(r.refundedAt);
  const amountMinor = asInt(r.amountMinor);
  const deductedMinor = asInt(r.deductedMinor);
  const storedValueReturnedMinor = asInt(r.storedValueReturnedMinor) ?? 0;
  const originalStatus = asString(r.originalStatus);
  if (!SOURCES.includes(source)) return null;
  if (!refundedAt || Number.isNaN(Date.parse(refundedAt))) return null;
  if (amountMinor == null || deductedMinor == null) return null;
  if (originalStatus !== "COMPLETED" && originalStatus !== "VOIDED") return null;
  // Defence in depth: a VOIDED original is already excluded from gross
  // collected, so it must never deduct a second time, whatever the RPC says.
  const safeDeducted =
    originalStatus === "VOIDED" ? 0 : Math.max(0, Math.min(deductedMinor, amountMinor));
  return {
    id: asString(r.id) || `${source}:${asString(r.originalTransactionId)}:${refundedAt}`,
    source,
    refundedAt,
    refundYmd: taipeiYmdFromInstant(refundedAt),
    originalTransactionId: asString(r.originalTransactionId),
    originalTransactionNumber: asString(r.originalTransactionNumber),
    originalCompletedAt: asString(r.originalCompletedAt),
    originalStatus,
    amountMinor: Math.max(0, amountMinor),
    deductedMinor: safeDeducted,
    storedValueReturnedMinor: Math.max(0, storedValueReturnedMinor),
  };
}

export function parseFinanceRefundEvents(payload: unknown): {
  events: FinanceRefundEvent[];
  total: number;
} {
  if (!payload || typeof payload !== "object") {
    throw new Error("退款資料格式不正確");
  }
  const body = payload as Record<string, unknown>;
  const rows = Array.isArray(body.events) ? body.events : null;
  if (!rows) throw new Error("退款資料格式不正確");
  const events: FinanceRefundEvent[] = [];
  for (const row of rows) {
    const event = financeRefundEventFromRow(row);
    if (!event) throw new Error("退款資料格式不正確");
    events.push(event);
  }
  const total = asInt(body.total) ?? events.length;
  return { events, total };
}

export function filterRefundsInRange(
  refunds: FinanceRefundEvent[],
  range: FinanceDateRange,
): FinanceRefundEvent[] {
  return refunds
    .filter((row) => isYmdInRange(row.refundYmd, range))
    .sort((a, b) => b.refundedAt.localeCompare(a.refundedAt));
}

export function sumRefundDeductedMinor(refunds: FinanceRefundEvent[]): number {
  return refunds.reduce((sum, row) => sum + row.deductedMinor, 0);
}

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
 * Events are read on the server from the Finance Supabase project (the
 * browser client is connected to Booking/auth and cannot see them).
 * If that read fails it fails closed: callers must show the reason and
 * must not present gross collected as net.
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
  "退款資料讀取失敗。目前金額是未扣退款的收款，不是淨實收。";

/**
 * Why the refund read failed. These must stay distinguishable on screen:
 * after the Finance SQL has been applied, "SQL not run yet" is the wrong
 * diagnosis for a stale PostgREST schema cache, a missing internal
 * table/function, or a role/organization/location mismatch.
 */
export type FinanceRefundErrorKind =
  | "schema-cache"
  | "missing-relation"
  | "missing-function"
  | "forbidden"
  | "invalid-id"
  | "other";

function refundErrorField(error: unknown, field: string): string {
  if (typeof error === "object" && error && field in error) {
    const value = (error as Record<string, unknown>)[field];
    return typeof value === "string" ? value : "";
  }
  return "";
}

export function classifyFinanceRefundError(error: unknown): {
  kind: FinanceRefundErrorKind;
  message: string;
} {
  const code = refundErrorField(error, "code");
  const detail = error instanceof Error ? error.message : String(error ?? "");
  const hint = refundErrorField(error, "hint") || refundErrorField(error, "details");
  const suffix = `目前金額是未扣退款的收款，不是淨實收。${code ? `（錯誤代碼 ${code}）` : ""}${detail ? ` ${detail}` : ""}${hint ? ` ${hint}` : ""}`;

  if (
    code === "PGRST202" ||
    (/finance_refund_events/i.test(detail) &&
      /(schema cache|could not find)/i.test(detail))
  ) {
    return {
      kind: "schema-cache",
      message: `退款資料尚未啟用：Finance 資料庫的退款函式不在 API 快取裡。若退款串接 SQL 已執行，需在 Finance 重新載入 PostgREST schema cache（notify pgrst, 'reload schema'），或函式簽名與程式不一致；不要重複執行整支 SQL。${suffix}`,
    };
  }
  if (code === "42P01") {
    return {
      kind: "missing-relation",
      message: `退款資料讀取失敗：退款函式內部參照的資料表不存在，這不是退款串接 SQL 未執行，需確認 Finance 缺哪一張表。${suffix}`,
    };
  }
  if (code === "42883") {
    return {
      kind: "missing-function",
      message: `退款資料讀取失敗：退款函式內部呼叫的函式不存在或簽名不一致，這不是退款串接 SQL 未執行。${suffix}`,
    };
  }
  if (code === "42501") {
    return {
      kind: "forbidden",
      message: `退款資料讀取失敗：Finance 端權限不足（42501）。可能是登入角色/組織/門市不符合（限 OWNER / MANAGER / ACCOUNTANT），或伺服器 Finance 金鑰不是 service_role、退款 RPC 尚未放行 service_role。${suffix}`,
    };
  }
  if (code === "22P02") {
    return {
      kind: "invalid-id",
      message: `退款資料讀取失敗：組織或門市識別碼格式不正確（預期資料庫 uuid，不是 app_id）。${suffix}`,
    };
  }
  return {
    kind: "other",
    message: `退款資料讀取失敗。${suffix}`,
  };
}

export function isFinanceRefundUnavailableError(error: unknown): boolean {
  return classifyFinanceRefundError(error).kind !== "other";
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

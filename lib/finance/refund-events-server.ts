/**
 * Server-only Finance refund read model.
 *
 * The browser Supabase client is the Booking/auth project, while
 * finance_refund_events lives in the Finance project, so the read runs
 * here with the dedicated Finance server client after the route has
 * validated staff membership, role (OWNER/MANAGER/ACCOUNTANT),
 * organization and location.
 *
 * It calls the security-definer RPC instead of reading refund tables
 * directly: direct table reads failed in Production with 42501
 * (permission denied for table course_bag_retail_refund_intents)
 * because per-table grants do not cover every refund table for the
 * server key's role. Inside the RPC the owner reads the tables, so no
 * per-table grant is needed. The RPC guard must allow the service_role
 * server caller (see the Finance SQL that accompanies this change);
 * the route's own validation is what scopes the call, and the RPC
 * parameters are the already-validated organization/location uuids.
 *
 * Semantics stay in SQL (no double deduction): VOIDED originals deduct
 * 0, partial oil refunds deduct in the refund period capped at
 * external tenders, stored-value returns never deduct cash, and only
 * the requested location's transactions are returned.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const FINANCE_REFUND_SERVER_LIMIT = 20000;
/** finance_refund_events caps p_limit at 1000 per call. */
const RPC_PAGE_SIZE = 1000;

export type FinanceRefundRawEvent = {
  id: string;
  source: "oil" | "course" | "package" | "top_up" | "void";
  refundedAt: string;
  originalTransactionId: string;
  originalTransactionNumber: string;
  originalCompletedAt: string;
  originalStatus: string;
  amountMinor: number;
  deductedMinor: number;
  storedValueReturnedMinor: number;
};

const SOURCES = new Set(["oil", "course", "package", "top_up", "void"]);

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function intOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  return null;
}

/** Validate one RPC event; malformed rows fail closed (throw). */
export function parseFinanceRefundRpcEvent(row: unknown): FinanceRefundRawEvent {
  if (!row || typeof row !== "object") throw new Error("finance_refund_events: 退款資料格式不正確");
  const r = row as Record<string, unknown>;
  const source = str(r.source);
  const refundedAt = str(r.refundedAt);
  const amountMinor = intOrNull(r.amountMinor);
  const deductedMinor = intOrNull(r.deductedMinor);
  const storedValueReturnedMinor = intOrNull(r.storedValueReturnedMinor) ?? 0;
  const originalStatus = str(r.originalStatus);
  if (
    !SOURCES.has(source) ||
    !refundedAt ||
    Number.isNaN(Date.parse(refundedAt)) ||
    amountMinor == null ||
    deductedMinor == null ||
    (originalStatus !== "COMPLETED" && originalStatus !== "VOIDED")
  ) {
    throw new Error("finance_refund_events: 退款資料格式不正確");
  }
  return {
    id: str(r.id) || `${source}:${str(r.originalTransactionId)}:${refundedAt}`,
    source: source as FinanceRefundRawEvent["source"],
    refundedAt,
    originalTransactionId: str(r.originalTransactionId),
    originalTransactionNumber: str(r.originalTransactionNumber),
    originalCompletedAt: str(r.originalCompletedAt),
    originalStatus,
    amountMinor: Math.max(0, amountMinor),
    // Defence in depth, mirroring the client parser: a VOIDED original
    // is already excluded from gross collected, never deduct twice.
    deductedMinor:
      originalStatus === "VOIDED" ? 0 : Math.max(0, Math.min(deductedMinor, amountMinor)),
    storedValueReturnedMinor: Math.max(0, storedValueReturnedMinor),
  };
}

type RpcResult = {
  data: unknown;
  error: { message: string; code?: string } | null;
};

export async function readFinanceRefundEvents(
  db: SupabaseClient,
  organizationDbId: string,
  locationDbId: string,
): Promise<{ events: FinanceRefundRawEvent[]; total: number; truncated: boolean }> {
  const events: FinanceRefundRawEvent[] = [];
  let total = 0;
  for (let offset = 0; offset < FINANCE_REFUND_SERVER_LIMIT; offset += RPC_PAGE_SIZE) {
    const result = (await db.rpc("finance_refund_events", {
      p_organization_id: organizationDbId,
      p_location_id: locationDbId,
      p_limit: RPC_PAGE_SIZE,
      p_offset: offset,
    })) as RpcResult;
    if (result.error) {
      throw Object.assign(
        new Error(`finance_refund_events: ${result.error.message}`),
        { code: result.error.code },
      );
    }
    const payload =
      result.data && typeof result.data === "object"
        ? (result.data as Record<string, unknown>)
        : null;
    const rows = payload && Array.isArray(payload.events) ? payload.events : null;
    if (!rows) throw new Error("finance_refund_events: 退款資料格式不正確");
    total = intOrNull(payload?.total) ?? rows.length;
    for (const row of rows) events.push(parseFinanceRefundRpcEvent(row));
    if (rows.length < RPC_PAGE_SIZE || events.length >= total) break;
  }
  return {
    events: events.slice(0, FINANCE_REFUND_SERVER_LIMIT),
    total,
    truncated: total > events.length,
  };
}

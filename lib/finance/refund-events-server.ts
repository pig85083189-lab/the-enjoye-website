/**
 * Server-only Finance refund read model.
 *
 * The browser Supabase client is the Booking/auth project
 * (NEXT_PUBLIC_SUPABASE_URL), so calling finance_refund_events from the
 * browser can never find the function: it lives in the Finance project.
 * This reader runs on the server with the dedicated Finance client
 * (createBeautyOsFinanceClient) after the route has validated the staff
 * membership, role, organization and location. It mirrors the
 * finance_refund_events SQL semantics exactly (no double deduction):
 * VOIDED originals deduct 0, partial oil refunds deduct in the refund
 * period capped at external tenders, stored-value returns never deduct.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const FINANCE_REFUND_SERVER_LIMIT = 20000;
const PAGE_SIZE = 1000;
const ID_CHUNK = 200;

type Row = Record<string, unknown>;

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

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function int(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  return 0;
}

export function buildFinanceRefundEvents(input: {
  oil: Row[];
  course: Row[];
  packageRefunds: Row[];
  topUp: Row[];
  voided: Row[];
  transactions: Row[];
  payments: Row[];
}): FinanceRefundRawEvent[] {
  const txById = new Map<string, Row>();
  for (const tx of input.transactions) txById.set(str(tx.id), tx);
  for (const tx of input.voided) if (!txById.has(str(tx.id))) txById.set(str(tx.id), tx);

  const external = new Map<string, number>();
  const stored = new Map<string, number>();
  for (const p of input.payments) {
    const txId = str(p.transaction_id);
    const amount = int(p.amount_minor);
    if (["CASH", "CARD", "TRANSFER", "OTHER"].includes(str(p.method))) {
      external.set(txId, (external.get(txId) ?? 0) + amount);
    } else if (str(p.method) === "STORED_VALUE") {
      stored.set(txId, (stored.get(txId) ?? 0) + amount);
    }
  }

  const events: FinanceRefundRawEvent[] = [];
  const base = (tx: Row) => ({
    originalTransactionId: str(tx.id),
    originalTransactionNumber: str(tx.transaction_number),
    originalCompletedAt: str(tx.completed_at),
    originalStatus: str(tx.status),
  });

  // Oil: partial refunds possible; cumulative deduction capped at the
  // original external tenders, in completion order (SQL window function).
  const oilSorted = [...input.oil].sort(
    (a, b) =>
      str(a.completed_at).localeCompare(str(b.completed_at)) ||
      str(a.id).localeCompare(str(b.id)),
  );
  const oilPrior = new Map<string, number>();
  for (const r of oilSorted) {
    const txId = str(r.original_receipt_id);
    const tx = txById.get(txId);
    const refundedAt = str(r.completed_at);
    if (!tx || !refundedAt) continue;
    const amount = int(r.amount);
    const prior = oilPrior.get(txId) ?? 0;
    oilPrior.set(txId, prior + amount);
    const deducted =
      str(tx.status) === "COMPLETED"
        ? Math.max(0, Math.min(amount, (external.get(txId) ?? 0) - prior))
        : 0;
    events.push({
      id: `oil:${str(r.id)}`,
      source: "oil",
      refundedAt,
      ...base(tx),
      amountMinor: amount,
      deductedMinor: deducted,
      storedValueReturnedMinor: Math.max(0, amount - deducted),
    });
  }

  const dedicated = (
    rows: Row[],
    source: "course" | "package" | "top_up",
    txIdOf: (r: Row) => string,
    atOf: (r: Row, tx: Row) => string,
  ) => {
    for (const r of rows) {
      const txId = txIdOf(r);
      const tx = txById.get(txId);
      if (!tx) continue;
      const refundedAt = atOf(r, tx);
      if (!refundedAt) continue;
      const ext = external.get(txId) ?? 0;
      events.push({
        id: `${source}:${txId}`,
        source,
        refundedAt,
        ...base(tx),
        amountMinor: ext,
        deductedMinor: str(tx.status) === "COMPLETED" ? ext : 0,
        storedValueReturnedMinor: stored.get(txId) ?? 0,
      });
    }
  };
  dedicated(input.course, "course", (r) => str(r.transaction_id),
    (r, tx) => str(tx.voided_at) || str(r.created_at));
  dedicated(input.packageRefunds, "package", (r) => str(r.receipt_id),
    (r) => str(r.confirmed_at));
  dedicated(input.topUp, "top_up", (r) => str(r.receipt_id),
    (r) => str(r.recorded_at));

  const withDedicated = new Set<string>([
    ...input.oil.map((r) => str(r.original_receipt_id)),
    ...input.course.map((r) => str(r.transaction_id)),
    ...input.packageRefunds.map((r) => str(r.receipt_id)),
    ...input.topUp.map((r) => str(r.receipt_id)),
  ]);
  for (const tx of input.voided) {
    const txId = str(tx.id);
    const refundedAt = str(tx.voided_at);
    if (!refundedAt || withDedicated.has(txId)) continue;
    events.push({
      id: `void:${txId}`,
      source: "void",
      refundedAt,
      ...base(tx),
      amountMinor: external.get(txId) ?? 0,
      deductedMinor: 0,
      storedValueReturnedMinor: stored.get(txId) ?? 0,
    });
  }

  return events.sort(
    (a, b) => b.refundedAt.localeCompare(a.refundedAt) || b.id.localeCompare(a.id),
  );
}

type QueryResult = { data: unknown; error: { message: string; code?: string } | null };

async function fetchAll(
  label: string,
  makeQuery: (from: number, to: number) => PromiseLike<QueryResult>,
): Promise<{ rows: Row[]; truncated: boolean }> {
  const rows: Row[] = [];
  for (let offset = 0; offset < FINANCE_REFUND_SERVER_LIMIT; offset += PAGE_SIZE) {
    const result = await makeQuery(offset, offset + PAGE_SIZE - 1);
    if (result.error) {
      throw Object.assign(new Error(`${label}: ${result.error.message}`), {
        code: result.error.code,
      });
    }
    const page = Array.isArray(result.data) ? (result.data as Row[]) : [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

async function fetchByIds(
  db: SupabaseClient,
  table: string,
  columns: string,
  idColumn: string,
  ids: string[],
  organizationDbId: string,
  locationDbId?: string,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    let q = db
      .from(table)
      .select(columns)
      .eq("organization_id", organizationDbId)
      .in(idColumn, ids.slice(i, i + ID_CHUNK));
    if (locationDbId) q = q.eq("location_id", locationDbId);
    const result = (await q) as QueryResult;
    if (result.error) {
      throw Object.assign(new Error(`${table}: ${result.error.message}`), {
        code: result.error.code,
      });
    }
    if (Array.isArray(result.data)) rows.push(...(result.data as Row[]));
  }
  return rows;
}

export async function readFinanceRefundEvents(
  db: SupabaseClient,
  organizationDbId: string,
  locationDbId: string,
): Promise<{ events: FinanceRefundRawEvent[]; total: number; truncated: boolean }> {
  const [oil, course, packageRefunds, topUp, voided] = await Promise.all([
    fetchAll("special_activity_oil_refunds", (from, to) =>
      db.from("special_activity_oil_refunds")
        .select("id,original_receipt_id,amount,completed_at")
        .eq("organization_id", organizationDbId)
        .eq("state", "completed")
        .not("completed_at", "is", null)
        .order("completed_at", { ascending: true })
        .range(from, to)),
    fetchAll("course_bag_retail_refund_intents", (from, to) =>
      db.from("course_bag_retail_refund_intents")
        .select("transaction_id,created_at")
        .eq("stage", "refunded")
        .order("created_at", { ascending: true })
        .range(from, to)),
    fetchAll("package_purchase_refunds", (from, to) =>
      db.from("package_purchase_refunds")
        .select("receipt_id,confirmed_at")
        .eq("stage", "refunded")
        .not("confirmed_at", "is", null)
        .order("confirmed_at", { ascending: true })
        .range(from, to)),
    fetchAll("special_activity_top_up_bag_refunds", (from, to) =>
      db.from("special_activity_top_up_bag_refunds")
        .select("receipt_id,recorded_at")
        .order("recorded_at", { ascending: true })
        .range(from, to)),
    fetchAll("transactions", (from, to) =>
      db.from("transactions")
        .select("id,transaction_number,completed_at,status,voided_at")
        .eq("organization_id", organizationDbId)
        .eq("location_id", locationDbId)
        .eq("status", "VOIDED")
        .not("voided_at", "is", null)
        .order("voided_at", { ascending: true })
        .range(from, to)),
  ]);

  const txIds = [
    ...new Set([
      ...oil.rows.map((r) => str(r.original_receipt_id)),
      ...course.rows.map((r) => str(r.transaction_id)),
      ...packageRefunds.rows.map((r) => str(r.receipt_id)),
      ...topUp.rows.map((r) => str(r.receipt_id)),
      ...voided.rows.map((r) => str(r.id)),
    ].filter(Boolean)),
  ];
  const transactions = await fetchByIds(
    db, "transactions",
    "id,transaction_number,completed_at,status,voided_at",
    "id", txIds, organizationDbId, locationDbId,
  );
  const scopedIds = transactions.map((tx) => str(tx.id));
  const payments = await fetchByIds(
    db, "transaction_payments",
    "transaction_id,amount_minor,method",
    "transaction_id", scopedIds, organizationDbId,
  );

  const all = buildFinanceRefundEvents({
    oil: oil.rows,
    course: course.rows,
    packageRefunds: packageRefunds.rows,
    topUp: topUp.rows,
    voided: voided.rows,
    transactions,
    payments,
  });
  const truncated =
    oil.truncated || course.truncated || packageRefunds.truncated ||
    topUp.truncated || voided.truncated || all.length > FINANCE_REFUND_SERVER_LIMIT;
  return {
    events: all.slice(0, FINANCE_REFUND_SERVER_LIMIT),
    total: all.length,
    truncated,
  };
}

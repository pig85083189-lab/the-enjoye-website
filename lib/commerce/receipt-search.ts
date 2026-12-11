import type { SupabaseClient } from "@supabase/supabase-js";

export const receiptPageSize = 20;
const methods = new Set(["CASH", "CARD", "TRANSFER", "STORED_VALUE", "OTHER"]);
const types = new Set(["SERVICE", "PRODUCT", "PACKAGE_PURCHASE", "STORED_VALUE_TOP_UP", "CUSTOM"]);
const statuses = new Set(["COMPLETED", "VOIDED"]);
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function date(value: string) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) throw new Error("invalid_receipt_filter");
  return Date.parse(value + "T00:00:00+08:00");
}

export function parseReceiptSearch(params: URLSearchParams) {
  const read = (key: string) => (params.get(key) ?? "").trim();
  const source = read("source");
  const location = read("location");
  const member = read("member");
  const receipt = read("receipt");
  const method = read("method");
  const type = read("type");
  const status = read("status");
  const detail = read("detail");
  const page = Number(read("page") || "1");
  const from = date(read("from"));
  const to = date(read("to"));
  if ((source !== "booking" && source !== "finance") || location.length > 100 ||
      member.length > 60 || !/^[\p{L}\p{N} +.\-]*$/u.test(member) ||
      !/^[A-Za-z0-9-]{0,80}$/.test(receipt) || (method && !methods.has(method)) ||
      (type && !types.has(type)) || (status && !statuses.has(status)) ||
      (detail && !uuidPattern.test(detail)) || !Number.isSafeInteger(page) || page < 1 || page > 10000 ||
      (from !== null && to !== null && from > to)) throw new Error("invalid_receipt_filter");
  return { source, location, member, receipt, method, type, status, detail, page, from, to };
}

type Filter = ReturnType<typeof parseReceiptSearch>;
type Location = { id: string; app_id: string | null; name: string };
type Scope = { organizationId: string; db: SupabaseClient; locations: Location[] };

export async function readReceiptSearch(scope: Scope, f: Filter) {
  const locations = scope.locations.filter(l => !f.location || l.app_id === f.location);
  if (!locations.length) return { receipts: [], more: false, locations: scope.locations };
  const columns = [
    "id", "transaction_number", "location_id", "status", "completed_at", "total_minor",
    "member:customers!transactions_customer_id_fkey!inner(full_name)",
    f.method ? "tender:transaction_payments!inner()" : "",
    f.type ? "category:transaction_items!inner()" : "",
    f.detail ? "lines:transaction_items(name_snapshot,quantity,line_total_minor),payments:transaction_payments(method,amount_minor)" : "",
  ].filter(Boolean).join(",");
  let query = scope.db.from("transactions").select(columns)
    .eq("organization_id", scope.organizationId).eq("member.organization_id", scope.organizationId)
    .in("location_id", locations.map(l => l.id));
  if (f.member) query = /^\+?[0-9]+$/.test(f.member)
    ? query.ilike("member.phone", "%" + f.member + "%")
    : query.ilike("member.full_name", "%" + f.member + "%");
  if (f.receipt) query = query.ilike("transaction_number", f.receipt + "%");
  if (f.method) query = query.eq("tender.method", f.method).eq("tender.organization_id", scope.organizationId);
  if (f.type) query = query.eq("category.type", f.type).eq("category.organization_id", scope.organizationId);
  if (f.status) query = query.eq("status", f.status);
  if (f.from !== null) query = query.gte("completed_at", new Date(f.from).toISOString());
  if (f.to !== null) query = query.lt("completed_at", new Date(f.to + 86400000).toISOString());
  if (f.detail) query = query.eq("id", f.detail).eq("lines.organization_id", scope.organizationId)
    .eq("payments.organization_id", scope.organizationId);
  const offset = (f.page - 1) * receiptPageSize;
  const { data, error } = await query.order("completed_at", { ascending: false }).order("id")
    .range(f.detail ? 0 : offset, f.detail ? 0 : offset + receiptPageSize);
  if (error || !data) throw error ?? new Error("receipt_search_unavailable");
  return { receipts: data.slice(0, receiptPageSize), more: data.length > receiptPageSize, locations: scope.locations };
}

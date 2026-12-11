import type { SupabaseClient } from "@supabase/supabase-js";

export const receiptPageSize = 20;
const methods = new Set(["CASH", "CARD", "TRANSFER", "STORED_VALUE", "OTHER"]);
const types = new Set(["SERVICE", "PRODUCT", "PACKAGE_PURCHASE", "STORED_VALUE_TOP_UP", "CUSTOM"]);
const eventSources = ["wallet", "package", "refund"] as const;
type EventSource = typeof eventSources[number];
const eventTypes: Record<EventSource,string> = { wallet:"WALLET_EVENT", package:"PACKAGE_EVENT", refund:"REFUND_EVENT" };
const isEventSource = (source: string): source is EventSource => eventSources.some(value=>value===source);

const statuses = new Set(["COMPLETED", "VOIDED"]);
const utcPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/;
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
  const cursor = read("cursor");
  const detailSource = read("detailSource");
  const positions = parsePositions(cursor);
  const page = Number(read("page") || "1");
  const from = date(read("from"));
  const to = date(read("to"));
  if ((source !== "booking" && source !== "finance" && source !== "all") || location.length > 100 ||
      member.length > 60 || !/^[\p{L}\p{N} +.\-]*$/u.test(member) ||
      !/^[A-Za-z0-9-]{0,80}$/.test(receipt) || (method && !methods.has(method)) ||
      (type && !types.has(type) && !(source==="all" && Object.values(eventTypes).includes(type))) || (status && !statuses.has(status)) ||
      (detail && (!uuidPattern.test(detail) || (source === "all" && detailSource !== "booking" && detailSource !== "finance" && !isEventSource(detailSource)))) || !Number.isSafeInteger(page) || page < 1 || page > 10000 ||
      (from !== null && to !== null && from > to)) throw new Error("invalid_receipt_filter");
  return { source, location, member, receipt, method, type, status, detail, detailSource, page, from, to, positions };
}

type Filter = ReturnType<typeof parseReceiptSearch>;
type Location = { id: string; app_id: string | null; name: string };
export type Scope = { organizationId: string; db: SupabaseClient; locations: Location[] };

type Position = {at: string; id: string};
type Positions = Partial<Record<"booking" | "finance" | EventSource, Position>>;
type Source = keyof Positions;

function parsePositions(raw: string): Positions {
  if (!raw) return {};
  if (raw.length > 1000) throw new Error("invalid_receipt_cursor");
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid_receipt_cursor");
  const result: Positions = {};
  for (const [source, position] of Object.entries(parsed)) {
    if ((source !== "booking" && source !== "finance" && !isEventSource(source)) || !position ||
        typeof position.at !== "string" || !utcPattern.test(position.at) || !Number.isFinite(Date.parse(position.at)) ||
        typeof position.id !== "string" || !uuidPattern.test(position.id)) throw new Error("invalid_receipt_cursor");
    result[source] = {at: position.at, id: position.id};
  }
  return result;
}

export async function readReceiptSearch(scope: Scope, f: Filter, options: {after?: Position; ids?: string[]; cursorMode?: boolean} = {}) {
  const locations = scope.locations.filter(l => !f.location || l.app_id === f.location);
  if (!locations.length || Object.values(eventTypes).includes(f.type)) return { receipts: [], more: false, locations: scope.locations };
  const columns = [
    "id", "app_id", "transaction_number", "location_id", "status", "completed_at", "total_minor",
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
  if (options.after) {
    const {at,id}=options.after;
    query=query.or(`completed_at.lt.${at},and(completed_at.eq.${at},id.gt.${id})`);
  }
  if (options.ids) query=query.in("id", options.ids);
  if (f.detail) query = query.eq("id", f.detail).eq("lines.organization_id", scope.organizationId)
    .eq("payments.organization_id", scope.organizationId);
  const offset = options.cursorMode || options.ids ? 0 : (f.page - 1) * receiptPageSize;
  const { data, error } = await query.order("completed_at", { ascending: false }).order("id")
    .range(f.detail ? 0 : offset, f.detail ? 0 : offset + receiptPageSize).returns<EvidenceReceipt[]>();
  if (error || !data) throw error ?? new Error("receipt_search_unavailable");
  return { receipts: data.slice(0, receiptPageSize), more: data.length > receiptPageSize, locations: scope.locations };
}

type EvidenceReceipt = { id: string; app_id: string | null; location_id: string; completed_at: string };
type WalletProof = { transaction_id: string; effect_key: string; amount_delta_minor: number };

export async function readBookingWalletOrigins(
  finance: Scope,
  booking: Scope,
  receipts: EvidenceReceipt[],
): Promise<{origins: Map<string,string>; originalIds: Map<string,string>; evidence: Set<string>}> {
  const prefix = "booking-checkout:";
  const origins = new Map<string,string>();
  const evidence = new Set<string>();
  const originalIds = new Map<string,string>();
  if (!receipts.length || !finance.locations.length) return {origins,originalIds,evidence};
  const { data: entries, error: entryError } = await finance.db.from("stored_value_ledger_entries")
    .select("transaction_id,effect_key,amount_delta_minor")
    .eq("organization_id", finance.organizationId).eq("type", "PAYMENT")
    .in("location_id", finance.locations.map(row=>row.id))
    .in("transaction_id", receipts.map(row=>row.id)).like("effect_key", prefix + "%")
    .returns<WalletProof[]>();
  if (entryError || !entries) throw entryError ?? new Error("wallet_evidence_unavailable");

  const proofByReceipt = new Map<string, WalletProof>();
  const ambiguous = new Set<string>();
  const appIdByReceipt = new Map(receipts.map(row=>[row.id,row.app_id]));
  for (const entry of entries) {
    if (!entry.effect_key.startsWith(prefix) || !appIdByReceipt.has(entry.transaction_id)) continue;
    if (evidence.has(entry.transaction_id)) ambiguous.add(entry.transaction_id);
    evidence.add(entry.transaction_id);
    if (entry.amount_delta_minor >= 0 ||
        appIdByReceipt.get(entry.transaction_id) !== "stx-" + entry.effect_key.slice(prefix.length)) continue;
    proofByReceipt.set(entry.transaction_id, entry);
  }
  for (const id of ambiguous) proofByReceipt.delete(id);
  const keys = [...new Set([...proofByReceipt.values()].map(proof=>proof.effect_key.slice(prefix.length)))];
  if (!keys.length || !booking.locations.length) return {origins,originalIds,evidence};

  const { data: original, error: originalError } = await booking.db.from("transactions")
    .select("id,app_id,draft:checkout_drafts!transactions_checkout_draft_id_fkey!inner(app_id),payments:transaction_payments(amount_minor)")
    .eq("organization_id", booking.organizationId)
    .in("location_id", booking.locations.map(row=>row.id))
    .eq("draft.organization_id", booking.organizationId).in("draft.app_id", keys)
    .eq("payments.organization_id", booking.organizationId).eq("payments.method", "STORED_VALUE")
    .returns<{ id: string; app_id: string | null; draft: { app_id: string }; payments: { amount_minor: number }[] }[]>();
  if (originalError || !original) throw originalError ?? new Error("booking_evidence_unavailable");
  const originalsByKey = new Map<string, typeof original>();
  for (const row of original) {
    const key = row.draft.app_id;
    originalsByKey.set(key, [...(originalsByKey.get(key) ?? []),row]);
  }
  for (const [id, proof] of proofByReceipt) {
    const matches = originalsByKey.get(proof.effect_key.slice(prefix.length));
    if (matches?.length !== 1) continue;
    const row = matches[0];
    if (row.payments.reduce((sum,payment)=>sum+payment.amount_minor,0) === -proof.amount_delta_minor) {
      origins.set(id, row.app_id ?? row.id);
      originalIds.set(id,row.id);
    }
  }
  return {origins,originalIds,evidence};
}


function timestampKey(at: string) {
  if (!utcPattern.test(at)) throw new Error("receipt_time_not_utc");
  const normalized=at.replace(/(?:Z|\+00:00)$/,"");
  const [second,subsecond=""]=normalized.split(".");
  return second + "." + subsecond.padEnd(6,"0");
}

type EventReceipt = EvidenceReceipt & {
  status: string;
  member: {full_name:string|null}|null;
  event: EventSource;
  eventType: string;
  delta?: number;
  refundAmount?: number;
  originalReceipt?: string | null;
};

export async function readFinanceEvents(scope: Scope, f: Filter, event: EventSource) {
  const locations=scope.locations.filter(l=>!f.location || f.location===l.app_id);
  const ids=locations.map(l=>l.id);
  if (!ids.length || f.method || (f.type && f.type!==eventTypes[event]) || (f.status && (event!=="refund" || f.status!=="COMPLETED"))) {
    return {receipts: [] as EventReceipt[], more:false};
  }
  const refund=event==="refund";
  const table=event==="wallet" ? "stored_value_ledger_entries" : event==="package" ? "package_ledger_entries" : "special_activity_oil_refunds";
  const at=refund ? "requested_at" : "created_at";
  const receiptRelation = "receipt:transactions" + (refund || f.receipt ? "!inner" : "");
  const columns=refund
    ? "id,requested_at,state,amount,"+receiptRelation+"(transaction_number,location_id,member:customers!transactions_customer_id_fkey!inner(full_name))"
    : "id,created_at,type,location_id,"+(event==="wallet" ? "amount_delta_minor" : "session_delta")
       +",member:customers!"+table+"_customer_id_fkey!inner(full_name),"+receiptRelation+"(transaction_number)";
  let query=scope.db.from(table).select(columns).eq("organization_id",scope.organizationId)
    .eq("receipt.organization_id",scope.organizationId).in("receipt.location_id",ids);
  const member=refund ? "receipt.member" : "member";
  query=query.eq(member+".organization_id",scope.organizationId);
  if (!refund) query=query.in("location_id",ids);
  if (event==="wallet") query=query.or("type.in.(PAYMENT,REVERSAL),and(type.eq.TOP_UP,transaction_id.is.null)");
  if (event==="package") query=query.in("type",["REDEMPTION","REVERSAL"]);
  if (refund && f.status) query=query.eq("state","completed");
  if (f.member) query=/^\+?[0-9]+$/.test(f.member)
    ? query.ilike(member+".phone","%"+f.member+"%")
    : query.ilike(member+".full_name","%"+f.member+"%");
  if (f.receipt) query=query.ilike("receipt.transaction_number",f.receipt+"%");
  if (f.from!==null) query=query.gte(at,new Date(f.from).toISOString());
  if (f.to!==null) query=query.lt(at,new Date(f.to+86400000).toISOString());
  if (f.detail) query=query.eq("id",f.detail);
  else {
    const after=f.positions[event];
    if (after) query=query.or(`${at}.lt.${after.at},and(${at}.eq.${after.at},id.gt.${after.id})`);
  }
  type Row={id:string; created_at?:string; requested_at?:string; type?:string; state?:string; amount_delta_minor?:number; session_delta?:number; amount?:number; location_id?:string; member?:EventReceipt["member"]; receipt?:{transaction_number:string;location_id?:string;member?:EventReceipt["member"]}|null};
  const {data,error}=await query.order(at,{ascending:false}).order("id").range(0,f.detail ? 0:receiptPageSize).returns<Row[]>();
  if (error || !data) throw error ?? new Error("finance_events_unavailable");
  const receipts:EventReceipt[]=data.slice(0,receiptPageSize).map(row=>({
    id:row.id,app_id:null,completed_at:row.requested_at ?? row.created_at ?? "",
    location_id:row.location_id ?? row.receipt?.location_id ?? "",
    status:row.state ?? "COMPLETED", member:row.member ?? row.receipt?.member ?? null,
    event, eventType:row.type ?? row.state ?? "", delta:event==="wallet" ? row.amount_delta_minor : row.session_delta,
    refundAmount:row.amount, originalReceipt:f.detail ? row.receipt?.transaction_number ?? null : null,
  }));
  return {receipts,more:data.length>receiptPageSize};
}

export async function readCombinedReceiptSearch(booking: Scope, finance: Scope, f: Filter) {
  const [b,n,...events] = await Promise.all([
    readReceiptSearch(booking,f,{after:f.positions.booking,cursorMode:true}),
    readReceiptSearch(finance,f,{after:f.positions.finance,cursorMode:true}),
    ...eventSources.map(event=>readFinanceEvents(finance,f,event)),
  ]);
  let proof: Awaited<ReturnType<typeof readBookingWalletOrigins>> | null = null;
  let matchingOriginals = new Set<string>();
  try {
    const verified = await readBookingWalletOrigins(finance,booking,n.receipts);
    const ids=[...new Set(verified.originalIds.values())];
    if (ids.length) {
      // A matched evidence row remains searchable when its canonical receipt
      // does not meet these same filters.
      const matches = await readReceiptSearch(booking,f,{ids});
      matchingOriginals = new Set(matches.receipts.map(row=>row.id));
    }
    proof=verified;
  } catch {
    // Preserve the raw evidence if reconciliation is unavailable.
    console.error("[staff-transactions] wallet_evidence_unavailable");
  }
  function wrap(rows: EvidenceReceipt[], source: Source) {
    return rows.map(row=>({row,source,time:timestampKey(row.completed_at)}));
  }
  type Entry = ReturnType<typeof wrap>[number];
  const compare = (a:Entry,b:Entry) => b.time.localeCompare(a.time) || a.row.id.localeCompare(b.row.id) || a.source.localeCompare(b.source);
  const streams = [
    {source:"booking" as const,...b},
    {source:"finance" as const,...n},
    ...events.map((event,index)=>({source:eventSources[index],...event})),
  ].map(stream=>({...stream,entries:wrap(stream.receipts,stream.source)}));
  const items=streams.flatMap(stream=>stream.entries).sort(compare);
  const positions = {...f.positions};
  const receipts = [];
  let scanned = 0;
  for (const item of items) {
    const {row,source}=item;
    // Do not pass the unread boundary of any other source.
    if (streams.some(stream=>{
      const last=stream.entries.at(-1);
      return stream.source!==source && stream.more && last && compare(item,last)>0;
    })) break;
    positions[source] = {at:row.completed_at,id:row.id};
    scanned++;
    const original = source === "finance" ? proof?.originalIds.get(row.id) : undefined;
    if (original && matchingOriginals.has(original)) continue;
    const {app_id: _appId,...visible}=row;
    receipts.push({
      ...visible,source,
      bookingWalletOrigin: source === "finance" ? proof?.origins.get(row.id) : undefined,
      bookingWalletPending: source === "finance" && proof?.evidence.has(row.id) && !proof.origins.has(row.id),
    });
    if (receipts.length===receiptPageSize) break;
  }
  const more = scanned < items.length || streams.some(stream=>stream.more);
  const locations = new Map();
  for (const location of [...b.locations,...n.locations]) locations.set(location.app_id ?? location.id,location);
  return { receipts, more, nextCursor: more ? JSON.stringify(positions) : null,
    locations:[...locations.values()], evidenceUnavailable:proof===null };
}


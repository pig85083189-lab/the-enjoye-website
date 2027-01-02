import type { SupabaseClient } from "@supabase/supabase-js";
import type { PaymentMethod, Transaction, TransactionItemSnapshot } from "./domain";

type CustomerRow = { id: string; app_id: string | null; full_name: string | null; phone: string | null };
type Location = { id: string; app_id: string | null; name: string };
type Receipt = {
  id: string; app_id: string | null; location_id: string; customer_id: string;
  checkout_draft_id: string | null; appointment_id: string | null;
  transaction_number: string; status: Transaction["status"]; currency: string;
  subtotal_minor: number; discount_total_minor: number; total_minor: number;
  created_by_staff_id: string; completed_at: string; voided_at: string | null;
  void_reason: string | null; voided_by: string | null;
  package_redemption: Transaction["packageRedemption"] | null;
  refund?: { stage: string } | null;
  customer: CustomerRow | null; draft: { app_id: string | null; appointment_id: string | null } | null;
  items: { id: string; type: TransactionItemSnapshot["type"]; reference_id: string | null;
    name_snapshot: string; quantity: number; unit_price_minor: number; line_subtotal_minor: number;
    discount_amount_minor: number; line_total_minor: number; sort_order: number }[];
  payments: { id: string; method: PaymentMethod; amount_minor: number; paid_at: string; note?: string | null }[];
};
type WalletEntry = {
  id: string; transaction_id: string | null; reverses_entry_id: string | null;
  customer_id: string; location_id: string; created_by_staff_id: string;
  type: "TOP_UP" | "REVERSAL"; created_at: string; reason: string | null;
  amount_delta_minor: number; customer: CustomerRow | null;
};
type Component = { receipt: string; booking_draft: string; lines: { saving: number }[]; uses: { units: number }[] };
type LedgerLink = { transaction_id: string | null; effect_key: string | null; amount_delta_minor: number };
type Scope = { organizationId: string; locations: Location[]; db: SupabaseClient };

export async function readHistoryPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>,
  pageSize = 250,
): Promise<T[]> {
  const rows: T[] = [];
  // Refuse partial totals if a report outgrows the synchronous read.
  for (let page = 0; page < 80; page++) {
    const result = await fetchPage(page * pageSize, (page + 1) * pageSize - 1);
    if (result.error || !Array.isArray(result.data)) throw result.error ?? new Error("transaction_history_invalid");
    rows.push(...result.data as T[]);
    if (result.data.length < pageSize) return rows;
  }
  throw new Error("transaction_history_limit");
}

export async function resolveHistoryScope(db: SupabaseClient, organizationId: string, allowedLocations: readonly string[]): Promise<Scope> {
  const organization = await db.from("organizations").select("id").eq("app_id", organizationId).single();
  if (organization.error || !organization.data) throw organization.error ?? new Error("transaction_history_organization");
  const q = db.from("locations").select("id,app_id,name").eq("organization_id", organization.data.id);
  const locations = await (allowedLocations.length ? q.in("app_id", allowedLocations) : q);
  if (locations.error || !locations.data) throw locations.error ?? new Error("transaction_history_locations");
  return { organizationId: organization.data.id, locations: locations.data, db };
}

async function receipts(scope: Scope, finance=false) {
  if (!scope.locations.length) return [];
  return readHistoryPages<Receipt>((from,to) => scope.db.from("transactions").select(
    "id,app_id,location_id,customer_id,checkout_draft_id,appointment_id,transaction_number,status,currency,subtotal_minor,discount_total_minor,total_minor,created_by_staff_id,completed_at,voided_at,void_reason,voided_by,package_redemption," +
    "customer:customers!transactions_customer_id_fkey(id,app_id,full_name,phone),draft:checkout_drafts!transactions_checkout_draft_id_fkey(app_id,appointment_id)," +
    "items:transaction_items(id,type,reference_id,name_snapshot,quantity,unit_price_minor,line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order)," +
    "payments:transaction_payments(id,method,amount_minor,paid_at,note)" +
    (finance ? ",refund:package_purchase_refunds(stage)" : "")
  ).eq("organization_id",scope.organizationId).eq("customer.organization_id",scope.organizationId).in("location_id",scope.locations.map(location => location.id))
    .order("completed_at",{ascending:false}).order("id").range(from,to));
}

export function financeWalletMirrors(booking: readonly Receipt[], finance: readonly Receipt[], links: readonly LedgerLink[]) {
  const bookingsByKey = new Map<string, Receipt>();
  const ambiguousKeys = new Set<string>();
  for (const row of booking) {
    const key = row.draft?.app_id;
    if (!key) continue;
    if (bookingsByKey.has(key)) ambiguousKeys.add(key);
    bookingsByKey.set(key, row);
  }
  const proofCount = new Map<string, number>();
  for (const link of links) {
    if (!link.transaction_id || !link.effect_key?.startsWith("booking-checkout:")) continue;
    proofCount.set(link.transaction_id, (proofCount.get(link.transaction_id) ?? 0) + 1);
  }
  const financeById = new Map(finance.map(r => [r.id,r]));
  return new Set(links.flatMap(link => {
    if (!link.effect_key?.startsWith("booking-checkout:") || !link.transaction_id) return [];
    const checkoutKey = link.effect_key.slice("booking-checkout:".length);
    if (ambiguousKeys.has(checkoutKey) || proofCount.get(link.transaction_id) !== 1) return [];
    const receipt = bookingsByKey.get(checkoutKey);
    const mirror = financeById.get(link.transaction_id);
    const wallet = receipt?.payments.filter(p => p.method === "STORED_VALUE").reduce((sum,p) => sum+p.amount_minor,0);
    return receipt && mirror && mirror.app_id === `stx-${checkoutKey}` &&
      wallet !== undefined && wallet > 0 && wallet === -link.amount_delta_minor
      ? [mirror.id] : [];
  }));
}

const topUpMethods: Partial<Record<string,PaymentMethod>> = {
  "MANUAL_RECEIPT:CASH":"CASH", "MANUAL_RECEIPT:CREDIT_CARD":"CARD",
  "MANUAL_RECEIPT:BANK_TRANSFER":"TRANSFER", "MANUAL_RECEIPT:OTHER":"OTHER",
};

/** Booking receipts store the appointment database uuid; checkout candidates
 * are keyed by appointment app_id. Resolve uuid -> app_id (Booking only:
 * Finance appointment ids belong to a different database and must never
 * settle a Booking candidate by coincidence). */
async function bookingAppointmentAppIds(scope: Scope, receipts: readonly Receipt[]) {
  // Some settled receipts carry no appointment_id of their own; the checkout
  // draft they came from still links the appointment, so resolve both.
  const ids = [...new Set(receipts.flatMap(row => [row.appointment_id, row.draft?.appointment_id]).filter((id): id is string => Boolean(id)))];
  const appIdByDbId = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const result = await scope.db.from("appointments").select("id,app_id")
      .eq("organization_id", scope.organizationId).in("id", ids.slice(i, i + 200));
    if (result.error || !Array.isArray(result.data)) throw result.error ?? new Error("transaction_history_appointments");
    for (const row of result.data as { id: string; app_id: string | null }[]) {
      if (row.app_id) appIdByDbId.set(row.id, row.app_id);
    }
  }
  return appIdByDbId;
}

export async function getProductionTransactionHistory(organizationId: string, booking: Scope, finance: Scope) {
  const [bookingReceipts, financeReceipts, walletEntries, walletLinks, components] = await Promise.all([
    receipts(booking), receipts(finance,true),
    finance.locations.length ? readHistoryPages<WalletEntry>((from,to)=>finance.db.from("stored_value_ledger_entries").select(
      "id,transaction_id,reverses_entry_id,customer_id,location_id,created_by_staff_id,type,created_at,reason,amount_delta_minor,customer:customers!stored_value_ledger_entries_customer_id_fkey(id,app_id,full_name,phone)"
    ).eq("organization_id",finance.organizationId).eq("customer.organization_id",finance.organizationId).in("location_id",finance.locations.map(l=>l.id))
      .in("type",["TOP_UP","REVERSAL"]).order("created_at",{ascending:false}).order("id").range(from,to)) : [],
    finance.locations.length ? readHistoryPages<LedgerLink>((from,to)=>finance.db.from("stored_value_ledger_entries")
      .select("transaction_id,effect_key,amount_delta_minor").eq("organization_id",finance.organizationId)
      .in("location_id",finance.locations.map(l=>l.id)).eq("type","PAYMENT").like("effect_key","booking-checkout:%").order("id").range(from,to)) : [],
    booking.locations.length && finance.locations.length ? readHistoryPages<Component>((from,to)=>finance.db.from("package_component_checkouts")
      .select("receipt,booking_draft,lines,uses:package_component_uses(units)").eq("organization_id",finance.organizationId)
      .not("receipt","is",null).in("state",["completed","review"]).order("id").range(from,to)) : [],
  ]);
  const appointmentAppIdByDbId = await bookingAppointmentAppIds(booking, bookingReceipts);
  const excluded = financeWalletMirrors(bookingReceipts, financeReceipts, walletLinks);
  const componentByReceipt = new Map(components.map(c=>[c.receipt,c]));
  const customers = new Map<string, {id:string; name:string; phone:string}>();
  const locations = new Map<string, {id:string;name:string}>();
  function locationKey(source: string, scope: Scope, id: string) {
    const row = scope.locations.find(l=>l.id===id);
    const key = row?.app_id ?? `${source}:${id}`;
    if (row) locations.set(key,{id:key,name:row.name});
    return key;
  }
  function customerKey(source: string, customerId: string, customer: CustomerRow | null) {
    const id = `${source}:${customerId}`;
    if (customer) customers.set(id,{id,name:customer.full_name ?? "顧客",phone:customer.phone ?? ""});
    return id;
  }
  function mapReceipt(source: "booking"|"finance", scope: Scope, row: Receipt): Transaction {
    const component = source === "booking" ? componentByReceipt.get(row.id) : undefined;
    const usage = component?.booking_draft === row.checkout_draft_id ? component : undefined;
    return {
      id:source==="finance" ? `finance:${row.id}` : row.app_id ?? row.id, organizationId, locationId:locationKey(source,scope,row.location_id),
      customerId:customerKey(source,row.customer_id,row.customer),
      appointmentId:(source==="booking" ? row.appointment_id ?? row.draft?.appointment_id : row.appointment_id) ?? undefined,
      appointmentAppId:source==="booking" && (row.appointment_id ?? row.draft?.appointment_id) ? appointmentAppIdByDbId.get((row.appointment_id ?? row.draft?.appointment_id) as string) : undefined,
      bookingCustomerAppId:source==="booking" ? row.customer?.app_id ?? undefined : undefined,
      financeCustomerAppId:source==="finance" ? row.customer?.app_id ?? undefined : undefined,
      transactionNumber:row.transaction_number,status:row.status,currency:row.currency,
      subtotal:row.subtotal_minor,discountTotal:row.discount_total_minor,total:row.total_minor,
      createdByStaffId:row.created_by_staff_id,completedAt:row.completed_at,voidedAt:row.voided_at ?? undefined,
      voidReason:row.void_reason ?? undefined,voidedBy:row.voided_by ?? undefined,
      packageRedemption:row.package_redemption ?? undefined,
      componentRedemption:usage ? {
        sessions:usage.uses.reduce((sum,use)=>sum+use.units,0),
        valueMinor:usage.lines.reduce((sum,line)=>sum+line.saving,0),
      } : undefined,
      financeRefundStage:row.refund?.stage,
      financePackageRefund:source==="finance" && Boolean(row.draft?.app_id?.startsWith("package-sale-")) &&
        row.items.some(i=>i.type==="PACKAGE_PURCHASE"),
      items:[...row.items].sort((a,b)=>a.sort_order-b.sort_order).map(i=>({
        id:i.id,type:i.type,referenceId:i.reference_id ?? undefined,nameSnapshot:i.name_snapshot,
        unitPrice:i.unit_price_minor,quantity:i.quantity,lineSubtotal:i.line_subtotal_minor,
        discountAmount:i.discount_amount_minor,lineTotal:i.line_total_minor,
      })),
      discounts:[],
      payments:row.payments.map(p=>({id:p.id,method:p.method,amount:p.amount_minor,paidAt:p.paid_at,note:p.note?.trim()?p.note.trim():undefined})),
    };
  }
  const transactions = [
    ...bookingReceipts.map(row=>mapReceipt("booking",booking,row)),
    ...financeReceipts.filter(row=>!excluded.has(row.id)).map(row=>mapReceipt("finance",finance,row)),
  ];
  const reversals = new Map(walletEntries.filter(e=>e.type==="REVERSAL"&&e.reverses_entry_id)
    .map(e=>[e.reverses_entry_id,e]));
  for (const row of walletEntries) {
    if (row.type!=="TOP_UP" || row.transaction_id || row.amount_delta_minor<=0) continue;
    const method = topUpMethods[row.reason ?? ""];
    const reversal = reversals.get(row.id);
    const fullyReversed = reversal?.amount_delta_minor === -row.amount_delta_minor;
    transactions.push({
      id:`wallet:${row.id}`,organizationId, locationId:locationKey("finance",finance,row.location_id),
      customerId:customerKey("finance",row.customer_id,row.customer),transactionNumber:row.id,ledgerOnly:true,
      status:fullyReversed?"VOIDED":"COMPLETED",currency:"TWD",createdByStaffId:row.created_by_staff_id,
      completedAt:row.created_at,voidedAt:fullyReversed?reversal?.created_at:undefined,
      subtotal:row.amount_delta_minor,total:row.amount_delta_minor,discountTotal:0, discounts:[],
      items:[{id:row.id,type:"STORED_VALUE_TOP_UP",nameSnapshot:"儲值金入帳",quantity:1,
        unitPrice:row.amount_delta_minor,lineSubtotal:row.amount_delta_minor,discountAmount:0,lineTotal:row.amount_delta_minor}],
      payments:method ? [{id:row.id,method,amount:row.amount_delta_minor,paidAt:row.created_at}] : [],
    });
  }
  return {transactions, customers:[...customers.values()], locations:[...locations.values()]};
}


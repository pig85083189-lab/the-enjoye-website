/**
 * Server-only per-customer balances for the appointment reminder template
 * ({{儲值餘額}} / {{套票剩餘堂數}} / {{優惠券張數}}).
 *
 * Data lives in the Finance Supabase project (bfzquejrtgqzzarhkiya); the
 * appointment and LINE binding live in Booking. The Finance client is
 * service_role and bypasses RLS, so every query here is scoped by the
 * Finance organization uuid resolved from the reminder's organization
 * app_id, and by Finance customer ids resolved only through exact,
 * already-verified identity links — never by name, and by phone only for
 * ticket_wallet_entries.member_key when that phone belongs to exactly
 * the resolved customer(s) in this organization (the same member_key
 * semantics checkout / the member wallet already use).
 *
 * Identity resolution mirrors the stored-value customer-detail route:
 * direct Finance customers.app_id / id equality, ACTIVE
 * booking_source_customer_links, and the confirmed
 * member_booking_finance_identity_links + wallet-identity chain.
 * Ambiguous or unresolved identity returns unknown for every balance:
 * the template line is dropped instead of showing a fake NT$0 or,
 * worse, another customer's money. A resolved customer with genuinely
 * nothing shows a known 0.
 *
 * Sources (same口徑 as the backstage / member wallet):
 * - 儲值餘額: sum of stored_value_ledger_entries.amount_delta_minor for
 *   the customer's stored_value_accounts (minor = NT$). Stored-value
 *   ticket remaining_balance is not added again (the top-up principal
 *   is already in the ledger; adding it would double-count).
 * - 套票剩餘堂數: per customer_packages row, sum of
 *   package_ledger_entries.session_delta, counting only ACTIVE,
 *   unexpired packages with a positive balance.
 * - 優惠券張數: count of ticket_wallet_entries with status available,
 *   not expired (ticket_definitions.expires_on), remaining_uses not 0.
 *   One wallet entry = one 張, even if it has several uses left.
 *
 * Read-only. Any query error / malformed row / bounded-read truncation
 * makes only that variable unknown; the reminder itself still sends
 * without that line. Nothing here writes, charges or redeems.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import {
  UNKNOWN_REMINDER_BALANCES,
  type AppointmentReminderBalances,
} from "@/lib/line/automations/appointment-reminder-confirm";

type Db = SupabaseClient;
type Row = Record<string, unknown>;
type QueryResult = {
  data: unknown;
  error: { message: string; code?: string } | null;
};

const PAGE_SIZE = 1000;
const MAX_ROWS = 20000;

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
function intOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const parsed = Number.parseInt(value, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function rowsOf(result: QueryResult): Row[] | null {
  if (result.error || !Array.isArray(result.data)) return null;
  const rows: Row[] = [];
  for (const row of result.data) {
    if (!row || typeof row !== "object") return null;
    rows.push(row as Row);
  }
  return rows;
}

/** Paged read; null = error or truncation (never a partial total). */
async function readAll(
  fetchPage: (offset: number) => PromiseLike<QueryResult>,
): Promise<Row[] | null> {
  const rows: Row[] = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE_SIZE) {
    const page = rowsOf(await fetchPage(offset));
    if (!page) return null;
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
  return null;
}

function taipeiToday(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

/** Phone member_key variants, same shapes the member wallet tolerates. */
export function reminderPhoneVariants(raw: unknown): string[] {
  const text = str(raw);
  const digits = text.replace(/\D/g, "");
  if (!digits) return [];
  const variants = new Set<string>([text, digits]);
  if (digits.startsWith("886") && digits.length >= 11) {
    variants.add(`0${digits.slice(3)}`);
    variants.add(`+${digits}`);
  }
  if (digits.startsWith("0") && digits.length >= 9) {
    variants.add(`886${digits.slice(1)}`);
    variants.add(`+886${digits.slice(1)}`);
  }
  return [...variants].filter(Boolean);
}

type ResolvedCustomer = { id: string; appId: string; phone: string };

/**
 * Booking appointment customer -> Finance customer profile(s).
 * Returns null when identity is unresolved or ambiguous.
 */
async function resolveFinanceCustomers(
  db: Db,
  organizationDbId: string,
  bookingKeys: string[],
  bookingCustomerId: string,
): Promise<ResolvedCustomer[] | null> {
  const ids = new Set<string>();

  // Direct exact-identifier match (app_id, or the same uuid).
  const direct = rowsOf(await db.from("customers")
    .select("id,app_id,phone")
    .eq("organization_id", organizationDbId)
    .in("app_id", bookingKeys)
    .limit(5) as QueryResult);
  if (!direct) return null;
  const directIds = new Set(direct.map((row) => str(row.id)).filter(Boolean));
  if (directIds.size > 1) return null; // ambiguous: never guess
  for (const id of directIds) ids.add(id);
  if (!ids.size && bookingCustomerId) {
    const byId = rowsOf(await db.from("customers")
      .select("id,app_id,phone")
      .eq("organization_id", organizationDbId)
      .eq("id", bookingCustomerId)
      .limit(2) as QueryResult);
    if (!byId) return null;
    if (byId.length > 1) return null;
    if (byId.length === 1) ids.add(str(byId[0]!.id));
  }

  // Verified booking-source link (checkout / customer-detail precedent).
  const links = rowsOf(await db.from("booking_source_customer_links")
    .select("finance_booking_customer_id")
    .eq("organization_id", organizationDbId)
    .in("source_customer_key", bookingKeys)
    .eq("status", "ACTIVE")
    .is("revoked_at", null)
    .limit(5) as QueryResult);
  if (!links) return null;
  const linkIds = new Set(
    links.map((row) => str(row.finance_booking_customer_id)).filter(Boolean),
  );
  if (linkIds.size > 1) return null;
  for (const id of linkIds) ids.add(id);

  // Confirmed LINE member identity chain (customer-detail precedent):
  // identity link + CONFIRMED challenge + ACTIVE wallet identity.
  const pairs = rowsOf(await db.from("member_booking_finance_identity_links")
    .select("finance_customer_id,finance_confirmation_id")
    .eq("organization_id", organizationDbId)
    .eq("booking_customer_id", bookingCustomerId)
    .is("revoked_at", null)
    .limit(2) as QueryResult);
  if (!pairs) return null;
  if (pairs.length === 1) {
    const financeCustomerId = str(pairs[0]!.finance_customer_id);
    const confirmationId = str(pairs[0]!.finance_confirmation_id);
    if (financeCustomerId && confirmationId) {
      const confirmed = rowsOf(await db.from("member_finance_binding_challenges")
        .select("id")
        .eq("organization_id", organizationDbId)
        .eq("id", confirmationId)
        .eq("confirmed_customer_id", financeCustomerId)
        .eq("status", "CONFIRMED")
        .not("confirmed_at", "is", null)
        .limit(2) as QueryResult);
      if (!confirmed) return null;
      if (confirmed.length === 1) {
        const wallets = rowsOf(await db.from("customer_wallet_identities")
          .select("wallet_customer_id")
          .eq("organization_id", organizationDbId)
          .eq("wallet_customer_id", financeCustomerId)
          .eq("status", "ACTIVE")
          .limit(2) as QueryResult);
        if (!wallets) return null;
        if (wallets.length === 1) ids.add(financeCustomerId);
      }
    }
  }

  // One person may have a wallet profile + a booking profile (the
  // customer-detail route reads packages for both). More than that is
  // treated as ambiguous rather than summed.
  if (!ids.size || ids.size > 3) return null;

  const customers = rowsOf(await db.from("customers")
    .select("id,app_id,phone")
    .eq("organization_id", organizationDbId)
    .in("id", [...ids])
    .limit(5) as QueryResult);
  if (!customers || customers.length !== ids.size) return null;
  const resolved: ResolvedCustomer[] = [];
  for (const row of customers) {
    const id = str(row.id);
    if (!ids.has(id)) return null;
    resolved.push({ id, appId: str(row.app_id), phone: str(row.phone) });
  }
  return resolved;
}

async function storedValueBalanceMinor(
  db: Db, organizationDbId: string, customerIds: string[],
): Promise<number | null> {
  const accounts = await readAll((offset) => db.from("stored_value_accounts")
    .select("id,customer_id,currency")
    .eq("organization_id", organizationDbId)
    .in("customer_id", customerIds)
    .order("id", { ascending: true })
    .range(offset, offset + PAGE_SIZE - 1) as PromiseLike<QueryResult>);
  if (!accounts) return null;
  const accountIds = new Set<string>();
  for (const account of accounts) {
    const id = str(account.id);
    if (!id || !customerIds.includes(str(account.customer_id))) return null;
    if (str(account.currency) !== "TWD") return null;
    accountIds.add(id);
  }
  const ledger = await readAll((offset) => db.from("stored_value_ledger_entries")
    .select("id,account_id,customer_id,amount_delta_minor")
    .eq("organization_id", organizationDbId)
    .in("customer_id", customerIds)
    .order("id", { ascending: true })
    .range(offset, offset + PAGE_SIZE - 1) as PromiseLike<QueryResult>);
  if (!ledger) return null;
  let balance = 0;
  for (const entry of ledger) {
    const amount = intOrNull(entry.amount_delta_minor);
    if (amount == null) return null;
    if (!customerIds.includes(str(entry.customer_id))) return null;
    // Ledger money without a matching account of this customer is an
    // orphan: unknown, never silently dropped from the total.
    if (!accountIds.has(str(entry.account_id))) return null;
    balance += amount;
    if (!Number.isSafeInteger(balance)) return null;
  }
  return balance;
}

async function packageSessionsRemaining(
  db: Db, organizationDbId: string, customerIds: string[], now: Date,
): Promise<number | null> {
  const packages = await readAll((offset) => db.from("customer_packages")
    .select("id,customer_id,status,expires_at")
    .eq("organization_id", organizationDbId)
    .in("customer_id", customerIds)
    .order("id", { ascending: true })
    .range(offset, offset + PAGE_SIZE - 1) as PromiseLike<QueryResult>);
  if (!packages) return null;
  const ledger = await readAll((offset) => db.from("package_ledger_entries")
    .select("id,customer_package_id,customer_id,session_delta")
    .eq("organization_id", organizationDbId)
    .in("customer_id", customerIds)
    .order("id", { ascending: true })
    .range(offset, offset + PAGE_SIZE - 1) as PromiseLike<QueryResult>);
  if (!ledger) return null;

  const packageIds = new Set<string>();
  for (const pkg of packages) {
    const id = str(pkg.id);
    if (!id || !customerIds.includes(str(pkg.customer_id))) return null;
    if (!str(pkg.status)) return null;
    packageIds.add(id);
  }
  const balanceByPackage = new Map<string, number>();
  for (const entry of ledger) {
    const delta = intOrNull(entry.session_delta);
    const packageId = str(entry.customer_package_id);
    if (delta == null || !customerIds.includes(str(entry.customer_id))) return null;
    if (!packageIds.has(packageId)) return null; // orphan: unknown
    balanceByPackage.set(packageId, (balanceByPackage.get(packageId) ?? 0) + delta);
  }
  let remaining = 0;
  for (const pkg of packages) {
    if (str(pkg.status) !== "ACTIVE") continue;
    const expiresAt = pkg.expires_at == null ? "" : str(pkg.expires_at);
    if (pkg.expires_at != null && !expiresAt) return null;
    if (expiresAt) {
      const expiryMs = Date.parse(expiresAt);
      if (!Number.isFinite(expiryMs)) return null;
      if (expiryMs < now.getTime()) continue;
    }
    remaining += Math.max(0, balanceByPackage.get(str(pkg.id)) ?? 0);
    if (!Number.isSafeInteger(remaining)) return null;
  }
  return remaining;
}

async function couponCount(
  db: Db,
  organizationDbId: string,
  customers: ResolvedCustomer[],
  now: Date,
): Promise<number | null> {
  const customerIds = customers.map((customer) => customer.id);
  // Exact unique identifiers first: Finance customer id / app_id.
  const memberKeys = new Set<string>();
  for (const customer of customers) {
    memberKeys.add(customer.id);
    if (customer.appId) memberKeys.add(customer.appId);
  }
  // Phone member_keys only when the phone belongs solely to the
  // resolved customer(s) in this organization; a shared phone could
  // be another person's ticket, so it is never matched. Names are
  // never matched.
  for (const phone of new Set(customers.map((c) => c.phone).filter(Boolean))) {
    const owners = rowsOf(await db.from("customers")
      .select("id")
      .eq("organization_id", organizationDbId)
      .eq("phone", phone)
      .limit(5) as QueryResult);
    if (!owners) return null;
    const ownerIds = owners.map((row) => str(row.id)).filter(Boolean);
    if (ownerIds.length && ownerIds.every((id) => customerIds.includes(id))) {
      for (const variant of reminderPhoneVariants(phone)) memberKeys.add(variant);
    }
  }

  const wallet = await readAll((offset) => db.from("ticket_wallet_entries")
    .select("id,member_key,ticket_definition_id,status,remaining_uses,remaining_balance")
    .eq("organization_id", organizationDbId)
    .in("member_key", [...memberKeys])
    .eq("status", "available")
    .order("id", { ascending: true })
    .range(offset, offset + PAGE_SIZE - 1) as PromiseLike<QueryResult>);
  if (!wallet) return null;
  if (!wallet.length) return 0;

  const definitionIds = [...new Set(
    wallet.map((row) => str(row.ticket_definition_id)).filter(Boolean),
  )];
  if (definitionIds.length !== new Set(wallet.map((r) => str(r.ticket_definition_id))).size) {
    return null;
  }
  const definitions = await readAll((offset) => db.from("ticket_definitions")
    .select("id,kind,expires_on")
    .eq("organization_id", organizationDbId)
    .in("id", definitionIds)
    .order("id", { ascending: true })
    .range(offset, offset + PAGE_SIZE - 1) as PromiseLike<QueryResult>);
  if (!definitions || definitions.length !== definitionIds.length) return null;
  const definitionById = new Map(definitions.map((row) => [str(row.id), row]));

  const today = taipeiToday(now);
  let count = 0;
  for (const entry of wallet) {
    if (!memberKeys.has(str(entry.member_key))) return null;
    if (str(entry.status) !== "available") return null;
    const definition = definitionById.get(str(entry.ticket_definition_id));
    if (!definition) return null;
    const expiresOn = definition.expires_on == null ? "" : str(definition.expires_on);
    if (definition.expires_on != null && !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) return null;
    if (expiresOn && expiresOn < today) continue;
    const uses = entry.remaining_uses == null ? null : intOrNull(entry.remaining_uses);
    if (entry.remaining_uses != null && (uses == null || uses < 0)) return null;
    if (uses === 0) continue;
    const balance = entry.remaining_balance == null
      ? null : intOrNull(entry.remaining_balance);
    if (entry.remaining_balance != null && (balance == null || balance < 0)) return null;
    if (balance === 0 && uses == null) continue; // exhausted stored-value ticket
    count += 1;
  }
  return count;
}

/**
 * Resolve one appointment customer's own balances for the reminder.
 * Fail-soft per variable (unknown = line hidden); never throws, never
 * returns another customer's numbers, never invents a zero.
 */
export async function resolveAppointmentReminderBalances(input: {
  organizationId: string;
  bookingCustomerId: string;
  bookingCustomerAppId?: string | null;
  now?: Date;
  db?: Db | null;
}): Promise<AppointmentReminderBalances> {
  const organizationId = input.organizationId.trim();
  const bookingCustomerId = input.bookingCustomerId.trim();
  const bookingKeys = [...new Set(
    [bookingCustomerId, str(input.bookingCustomerAppId)].filter(Boolean),
  )];
  if (!organizationId || !bookingCustomerId || !bookingKeys.length) {
    return UNKNOWN_REMINDER_BALANCES;
  }
  const db = input.db === undefined ? createBeautyOsFinanceClient() : input.db;
  if (!db) {
    console.error("[appointment-reminder-balances] unavailable reason=finance_config_missing");
    return UNKNOWN_REMINDER_BALANCES;
  }
  try {
    const orgs = rowsOf(await db.from("organizations")
      .select("id")
      .eq("app_id", organizationId)
      .limit(2) as QueryResult);
    if (!orgs || orgs.length !== 1 || !str(orgs[0]!.id)) {
      console.error("[appointment-reminder-balances] unavailable reason=org_unresolved");
      return UNKNOWN_REMINDER_BALANCES;
    }
    const organizationDbId = str(orgs[0]!.id);
    const customers = await resolveFinanceCustomers(
      db, organizationDbId, bookingKeys, bookingCustomerId,
    );
    if (!customers) {
      console.error("[appointment-reminder-balances] unavailable reason=identity_unresolved");
      return UNKNOWN_REMINDER_BALANCES;
    }
    const customerIds = customers.map((customer) => customer.id);
    const now = input.now ?? new Date();
    const [stored, packages, coupons] = await Promise.all([
      storedValueBalanceMinor(db, organizationDbId, customerIds),
      packageSessionsRemaining(db, organizationDbId, customerIds, now),
      couponCount(db, organizationDbId, customers, now),
    ]);
    if (stored == null || packages == null || coupons == null) {
      console.error(
        "[appointment-reminder-balances] partial reason=query_unavailable "
        + `stored=${stored == null} package=${packages == null} coupon=${coupons == null}`,
      );
    }
    return {
      storedValueBalanceMinor: stored,
      packageSessionsRemaining: packages,
      couponCount: coupons,
    };
  } catch {
    console.error("[appointment-reminder-balances] unavailable reason=exception");
    return UNKNOWN_REMINDER_BALANCES;
  }
}

/**
 * Coupon-expiry sender support: the exact ticket_wallet_entries
 * member_keys that belong to one Booking customer, resolved through
 * the same verified identity chain as the reminder balances.
 * Returns null when identity is unresolved/ambiguous or Finance is
 * unavailable: the caller must not remind anyone in that case.
 * Phone variants are included only when the phone belongs solely to
 * the resolved customer(s) in this organization (same rule as
 * couponCount above). Read-only.
 */
export async function resolveFinanceTicketMemberKeys(input: {
  organizationId: string;
  bookingCustomerId: string;
  bookingCustomerAppId?: string | null;
  db?: Db | null;
}): Promise<{ organizationDbId: string; memberKeys: string[] } | null> {
  const organizationId = input.organizationId.trim();
  const bookingCustomerId = input.bookingCustomerId.trim();
  const bookingKeys = [...new Set(
    [bookingCustomerId, str(input.bookingCustomerAppId)].filter(Boolean),
  )];
  if (!organizationId || !bookingCustomerId || !bookingKeys.length) return null;
  const db = input.db === undefined ? createBeautyOsFinanceClient() : input.db;
  if (!db) return null;
  try {
    const orgs = rowsOf(await db.from("organizations")
      .select("id")
      .eq("app_id", organizationId)
      .limit(2) as QueryResult);
    if (!orgs || orgs.length !== 1 || !str(orgs[0]!.id)) return null;
    const organizationDbId = str(orgs[0]!.id);
    const customers = await resolveFinanceCustomers(
      db, organizationDbId, bookingKeys, bookingCustomerId,
    );
    if (!customers) return null;
    const customerIds = customers.map((customer) => customer.id);
    const memberKeys = new Set<string>();
    for (const customer of customers) {
      memberKeys.add(customer.id);
      if (customer.appId) memberKeys.add(customer.appId);
    }
    for (const phone of new Set(customers.map((c) => c.phone).filter(Boolean))) {
      const owners = rowsOf(await db.from("customers")
        .select("id")
        .eq("organization_id", organizationDbId)
        .eq("phone", phone)
        .limit(5) as QueryResult);
      if (!owners) return null;
      const ownerIds = owners.map((row) => str(row.id)).filter(Boolean);
      if (ownerIds.length && ownerIds.every((id) => customerIds.includes(id))) {
        for (const variant of reminderPhoneVariants(phone)) memberKeys.add(variant);
      }
    }
    return { organizationDbId, memberKeys: [...memberKeys] };
  } catch {
    return null;
  }
}

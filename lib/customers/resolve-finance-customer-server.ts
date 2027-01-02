import { createServiceRoleClient } from "@/lib/supabase/admin";
import type { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

type FinanceDb = NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;

export const financeUuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Single identity resolution shared by every staff finance read surface
 * (customer-detail overview, packages overview, stored-value balance,
 * voucher/ticket reads). The same person can be reached by Finance app_id,
 * Finance uuid, checkout/booking source key (app_id or uuid variant), or a
 * confirmed LINE identity pair, and the organization may arrive as app_id
 * or Finance uuid depending on the entry point. Collect every linked
 * finance customer id by expanding all known keys in both directions;
 * never match by name or phone here.
 */
export type FinanceCustomerResolution =
  | {
      ok: true;
      orgId: string;
      orgAppId: string;
      financeIds: string[];
      primaryFinanceId: string;
      keys: string[];
    }
  | { ok: false; status: number; code: string; message: string };

export async function resolveFinanceOrganization(
  db: FinanceDb,
  organizationId: string,
): Promise<{ orgId: string; orgAppId: string } | null> {
  let query = db.from("organizations").select("id,app_id");
  query = financeUuidPattern.test(organizationId)
    ? query.eq("id", organizationId)
    : query.eq("app_id", organizationId);
  const { data, error } = await query.limit(2);
  if (error || data?.length !== 1) return null;
  return { orgId: data[0]!.id, orgAppId: data[0]!.app_id ?? organizationId };
}

/** Booking-side key variants (app_id <-> db uuid) for one customer key. */
async function bookingKeyVariants(
  orgAppId: string,
  key: string,
): Promise<string[]> {
  try {
    const booking = createServiceRoleClient();
    if (!booking) return [];
    const { data: bookingOrg } = await booking
      .from("organizations")
      .select("id")
      .eq("app_id", orgAppId)
      .limit(2);
    if (bookingOrg?.length !== 1) return [];
    const select = "id,app_id";
    const found = new Map<string, Record<string, unknown>>();
    const byAppId = await booking
      .from("customers")
      .select(select)
      .eq("organization_id", bookingOrg[0]!.id)
      .eq("app_id", key)
      .limit(2);
    for (const row of (byAppId.data ?? []) as Record<string, unknown>[]) {
      found.set(String(row.id), row);
    }
    if (financeUuidPattern.test(key)) {
      const byId = await booking
        .from("customers")
        .select(select)
        .eq("organization_id", bookingOrg[0]!.id)
        .eq("id", key)
        .limit(2);
      for (const row of (byId.data ?? []) as Record<string, unknown>[]) {
        found.set(String(row.id), row);
      }
    }
    if (found.size !== 1) return [];
    const row = [...found.values()][0]!;
    return [row.id, row.app_id].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
  } catch {
    return [];
  }
}

export async function resolveFinanceCustomer(
  db: FinanceDb,
  organizationId: string,
  customerId: string,
  extraKeys: string[] = [],
): Promise<FinanceCustomerResolution> {
  const org = await resolveFinanceOrganization(db, organizationId);
  if (!org) {
    return {
      ok: false,
      status: 404,
      code: "CUSTOMER_ORG_NOT_FOUND",
      message: "找不到目前店家，請重新整理後再試",
    };
  }
  const { orgId, orgAppId } = org;
  const keys = new Set<string>([customerId, ...extraKeys.filter((k) => k && k !== customerId)]);
  const financeIds = new Set<string>();
  let primaryFinanceId: string | null = null;
  let directRows = 0;
  let linkRows = 0;
  let pairRows = 0;
  let lineRows = 0;
  let walletRows = 0;
  let variantRows = 0;

  // Expand keys until stable (bounded): direct finance record, source link
  // both directions, LINE identity both directions, booking key variants.
  for (let round = 0; round < 3; round += 1) {
    const before = keys.size + financeIds.size;
    const keyList = [...keys];
    const uuidKeys = keyList.filter((key) => financeUuidPattern.test(key));

    // Direct finance record by app_id or uuid.
    const directQueries = [
      db.from("customers").select("id,app_id").eq("organization_id", orgId).in("app_id", keyList).limit(5),
      ...(uuidKeys.length
        ? [db.from("customers").select("id,app_id").eq("organization_id", orgId).in("id", uuidKeys).limit(5)]
        : []),
    ];
    for (const query of directQueries) {
      const { data, error } = await query;
      if (error) {
        return { ok: false, status: 503, code: "CUSTOMER_READ_FAILED", message: "無法讀取顧客資料" };
      }
      directRows += data?.length ?? 0;
      for (const row of data ?? []) {
        financeIds.add(row.id);
        keys.add(row.id);
        if (row.app_id) keys.add(row.app_id);
        if (!primaryFinanceId) primaryFinanceId = row.id;
      }
    }

    // Manager-reviewed / LINE-verified source link, both directions.
    // Separate .in() queries instead of one .or() filter: the balance read
    // that succeeds uses plain .eq() on source_customer_key, and an .or()
    // in-list can silently miss keys whose spelling needs quoting.
    const linkSelect = "finance_booking_customer_id,source_customer_key";
    const linkQueries = [
      db.from("booking_source_customer_links").select(linkSelect)
        .eq("organization_id", orgId).eq("status", "ACTIVE")
        .in("evidence_kind", ["LINE_VERIFIED_SESSION", "CUSTOMER_PRESENT", "TRUSTED_MEMBER_RECORD"])
        .is("revoked_at", null).in("source_customer_key", keyList).limit(10),
      ...(uuidKeys.length
        ? [db.from("booking_source_customer_links").select(linkSelect)
            .eq("organization_id", orgId).eq("status", "ACTIVE")
            .in("evidence_kind", ["LINE_VERIFIED_SESSION", "CUSTOMER_PRESENT", "TRUSTED_MEMBER_RECORD"])
            .is("revoked_at", null).in("finance_booking_customer_id", uuidKeys).limit(10)]
        : []),
    ];
    const links: Array<{ finance_booking_customer_id: string; source_customer_key: string | null }> = [];
    for (const query of linkQueries) {
      const { data, error: linkError } = await query;
      if (linkError) {
        return { ok: false, status: 503, code: "CUSTOMER_LINK_FAILED", message: "無法確認顧客連結" };
      }
      for (const row of data ?? []) {
        if (!links.some((l) => l.finance_booking_customer_id === row.finance_booking_customer_id && l.source_customer_key === row.source_customer_key)) links.push(row);
      }
    }
    linkRows += links.length;
    for (const link of links) {
      financeIds.add(link.finance_booking_customer_id);
      keys.add(link.finance_booking_customer_id);
      if (link.source_customer_key) keys.add(link.source_customer_key);
      if (!primaryFinanceId) primaryFinanceId = link.finance_booking_customer_id;
    }

    // Confirmed LINE identity pair, both directions (separate queries, same reason as links).
    const pairSelect = "finance_customer_id,finance_confirmation_id,booking_customer_id";
    // booking_customer_id / finance_customer_id are uuid columns: only uuid
    // keys may go into these .in() lists. Alt keys (cust-* app ids) in a uuid
    // list make Postgres reject the whole query (invalid uuid), which the
    // balance read never hits because it only ever queries by a single uuid.
    const pairQueries = uuidKeys.length
      ? [
          db.from("member_booking_finance_identity_links").select(pairSelect)
            .eq("organization_id", orgId).is("revoked_at", null)
            .in("booking_customer_id", uuidKeys).limit(10),
          db.from("member_booking_finance_identity_links").select(pairSelect)
            .eq("organization_id", orgId).is("revoked_at", null)
            .in("finance_customer_id", uuidKeys).limit(10),
        ]
      : [];
    const pairs: Array<{ finance_customer_id: string; finance_confirmation_id: string; booking_customer_id: string | null }> = [];
    for (const query of pairQueries) {
      const { data, error: pairError } = await query;
      if (pairError) {
        return { ok: false, status: 503, code: "CUSTOMER_IDENTITY_FAILED", message: `無法確認 LINE 會員對應（診斷碼 pair_query=booking_or_finance uuid_keys=${uuidKeys.length} keys=${keyList.length}）` };
      }
      for (const row of data ?? []) {
        if (!pairs.some((x) => x.finance_customer_id === row.finance_customer_id && x.booking_customer_id === row.booking_customer_id)) pairs.push(row);
      }
    }
    pairRows += pairs.length;
    for (const pair of pairs) {
      const { data: confirmed, error: confirmationError } = await db
        .from("member_finance_binding_challenges")
        .select("id")
        .eq("organization_id", orgId)
        .eq("id", pair.finance_confirmation_id)
        .eq("confirmed_customer_id", pair.finance_customer_id)
        .eq("status", "CONFIRMED")
        .not("confirmed_at", "is", null)
        .maybeSingle();
      if (confirmationError) {
        return { ok: false, status: 503, code: "CUSTOMER_IDENTITY_FAILED", message: "無法確認會員綁定" };
      }
      if (!confirmed) continue;
      financeIds.add(pair.finance_customer_id);
      keys.add(pair.finance_customer_id);
      if (pair.booking_customer_id) keys.add(String(pair.booking_customer_id));
      if (!primaryFinanceId) primaryFinanceId = pair.finance_customer_id;
    }


    // LINE identity bridge, mirroring the stored-value balance read: a
    // first-time LINE member may have no source link or identity pair yet,
    // but the same verified LINE subject owns exactly one booking customer
    // and exactly one finance customer. Same guards as balance: unique
    // owners both sides, no legacy binding / pair / source link / challenge
    // competing, finance customer ACTIVE, no wallet identity row.
    if (financeIds.size === 0) {
      const bridged = await lineHashBridge(db, orgId, orgAppId, keyList);
      lineRows += bridged.rows;
      if (bridged.financeId) {
        financeIds.add(bridged.financeId);
        keys.add(bridged.financeId);
        if (!primaryFinanceId) primaryFinanceId = bridged.financeId;
      }
    }

    // Wallet identity bridge: an ACTIVE wallet identity may point a booking
    // customer id straight at the wallet finance customer.
    if (uuidKeys.length) {
      const { data: walletLinks, error: walletError } = await db
        .from("customer_wallet_identities")
        .select("booking_customer_id,wallet_customer_id")
        .eq("organization_id", orgId)
        .eq("status", "ACTIVE")
        .in("booking_customer_id", uuidKeys)
        .limit(5);
      if (walletError) {
        return { ok: false, status: 503, code: "CUSTOMER_WALLET_FAILED", message: "無法確認儲值錢包對應" };
      }
      walletRows += walletLinks?.length ?? 0;
      for (const row of walletLinks ?? []) {
        financeIds.add(row.wallet_customer_id);
        keys.add(row.wallet_customer_id);
        if (!primaryFinanceId) primaryFinanceId = row.wallet_customer_id;
      }
    }

    // Booking key variants: the link may store the app_id variant while an
    // entry point carries the uuid variant (or the reverse).
    for (const key of keyList) {
      for (const variant of await bookingKeyVariants(orgAppId, key)) {
        if (!keys.has(variant)) variantRows += 1;
        keys.add(variant);
      }
    }

    if (keys.size + financeIds.size === before) break;
  }

  if (!primaryFinanceId || financeIds.size === 0) {
    return {
      ok: false,
      status: 404,
      code: "CUSTOMER_DETAIL_NOT_LINKED",
      message: `這位客人尚未與會員紀錄連結，請主管在結帳票券區輸入領票電話完成連結後再試（診斷碼 key=${financeUuidPattern.test(customerId) ? "uuid" : customerId.startsWith("cust-") ? "cust" : "other"} org=${financeUuidPattern.test(organizationId) ? "uuid" : "app"} direct=${directRows} links=${linkRows} pairs=${pairRows} line=${lineRows} wallet=${walletRows} variants=${variantRows} alt=${extraKeys.length}）`,
    };
  }
  // Prefer a wallet identity as primary when one exists among linked ids.
  const { data: wallets } = await db
    .from("customer_wallet_identities")
    .select("wallet_customer_id")
    .eq("organization_id", orgId)
    .in("wallet_customer_id", [...financeIds])
    .eq("status", "ACTIVE")
    .limit(5);
  if (wallets?.length === 1) primaryFinanceId = wallets[0]!.wallet_customer_id;

  return {
    ok: true,
    orgId,
    orgAppId,
    financeIds: [...financeIds],
    primaryFinanceId: primaryFinanceId ?? [...financeIds][0]!,
    keys: [...keys],
  };
}

/**
 * Balance-read LINE bridge: booking customer (by app_id or uuid key) with a
 * verified member_line_customer_links row whose subject hash owns exactly
 * one verified finance customer, with no competing legacy binding, identity
 * pair, source link, challenge, or wallet identity. Read-only; never links.
 */
async function lineHashBridge(
  db: FinanceDb,
  orgId: string,
  orgAppId: string,
  keyList: string[],
): Promise<{ financeId: string | null; rows: number }> {
  try {
    const booking = createServiceRoleClient();
    if (!booking) return { financeId: null, rows: 0 };
    const { data: bookingOrg } = await booking
      .from("organizations").select("id").eq("app_id", orgAppId).limit(2);
    if (bookingOrg?.length !== 1) return { financeId: null, rows: 0 };
    const bookingOrgId = bookingOrg[0]!.id;
    const uuidKeys = keyList.filter((k) => financeUuidPattern.test(k));
    const candidates = new Map<string, { id: string; status: string }>();
    const queries = [
      booking.from("customers").select("id,status")
        .eq("organization_id", bookingOrgId).in("app_id", keyList).limit(5),
      ...(uuidKeys.length
        ? [booking.from("customers").select("id,status")
            .eq("organization_id", bookingOrgId).in("id", uuidKeys).limit(5)]
        : []),
    ];
    for (const query of queries) {
      const { data, error } = await query;
      if (error) return { financeId: null, rows: 0 };
      for (const row of data ?? []) candidates.set(row.id, row);
    }
    const active = [...candidates.values()].filter((r) => r.status === "ACTIVE");
    if (active.length !== 1) return { financeId: null, rows: 0 };
    const bookingCustomerId = active[0]!.id;
    const { data: line, error: lineError } = await booking
      .from("member_line_customer_links")
      .select("line_subject_hash,verified_at")
      .eq("organization_id", bookingOrgId)
      .eq("customer_id", bookingCustomerId).limit(2);
    if (lineError || line?.length !== 1 || !line[0]!.verified_at) {
      return { financeId: null, rows: line?.length ?? 0 };
    }
    const hash = line[0]!.line_subject_hash;
    const [bookingOwners, financeOwners, legacy, bookingPairs, sourceLinks, challenges] =
      await Promise.all([
        booking.from("member_line_customer_links").select("customer_id")
          .eq("organization_id", bookingOrgId).eq("line_subject_hash", hash).limit(2),
        db.from("member_line_customer_links").select("customer_id,verified_at")
          .eq("organization_id", orgId).eq("line_subject_hash", hash).limit(2),
        db.from("line_customer_bindings").select("id")
          .eq("organization_id", orgAppId).eq("line_user_id_hash", hash).limit(2),
        db.from("member_booking_finance_identity_links").select("id")
          .eq("organization_id", orgId).eq("booking_customer_id", bookingCustomerId).limit(2),
        db.from("booking_source_customer_links").select("id")
          .eq("organization_id", orgId).in("source_customer_key", keyList).limit(2),
        db.from("member_finance_binding_challenges").select("id")
          .eq("organization_id", orgId).eq("line_subject_hash", hash).limit(2),
      ]);
    if (bookingOwners.error || financeOwners.error || legacy.error ||
        bookingPairs.error || sourceLinks.error || challenges.error) {
      return { financeId: null, rows: 1 };
    }
    if (bookingOwners.data?.length !== 1 ||
        bookingOwners.data[0]!.customer_id !== bookingCustomerId ||
        financeOwners.data?.length !== 1 || !financeOwners.data[0]!.verified_at ||
        (legacy.data?.length ?? 0) !== 0 || (bookingPairs.data?.length ?? 0) !== 0 ||
        (sourceLinks.data?.length ?? 0) !== 0 || (challenges.data?.length ?? 0) !== 0) {
      return { financeId: null, rows: 1 };
    }
    const financeId = financeOwners.data[0]!.customer_id;
    const [financeCustomer, otherPairs, walletIdentity] = await Promise.all([
      db.from("customers").select("id,status")
        .eq("organization_id", orgId).eq("id", financeId).maybeSingle(),
      db.from("member_booking_finance_identity_links").select("id")
        .eq("organization_id", orgId).eq("finance_customer_id", financeId).limit(2),
      db.from("customer_wallet_identities").select("id")
        .eq("organization_id", orgId)
        .or(`booking_customer_id.eq.${financeId},wallet_customer_id.eq.${financeId}`).limit(2),
    ]);
    if (financeCustomer.error || otherPairs.error || walletIdentity.error) {
      return { financeId: null, rows: 1 };
    }
    if (financeCustomer.data?.status !== "ACTIVE" ||
        (otherPairs.data?.length ?? 0) !== 0 ||
        (walletIdentity.data?.length ?? 0) !== 0) {
      return { financeId: null, rows: 1 };
    }
    return { financeId, rows: 1 };
  } catch {
    return { financeId: null, rows: 0 };
  }
}

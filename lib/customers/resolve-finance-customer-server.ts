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
  const keys = new Set<string>([customerId]);
  const financeIds = new Set<string>();
  let primaryFinanceId: string | null = null;
  let directRows = 0;
  let linkRows = 0;
  let pairRows = 0;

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
    const pairQueries = [
      db.from("member_booking_finance_identity_links").select(pairSelect)
        .eq("organization_id", orgId).is("revoked_at", null)
        .in("booking_customer_id", keyList).limit(10),
      ...(uuidKeys.length
        ? [db.from("member_booking_finance_identity_links").select(pairSelect)
            .eq("organization_id", orgId).is("revoked_at", null)
            .in("finance_customer_id", uuidKeys).limit(10)]
        : []),
    ];
    const pairs: Array<{ finance_customer_id: string; finance_confirmation_id: string; booking_customer_id: string | null }> = [];
    for (const query of pairQueries) {
      const { data, error: pairError } = await query;
      if (pairError) {
        return { ok: false, status: 503, code: "CUSTOMER_IDENTITY_FAILED", message: "無法確認 LINE 會員對應" };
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

    // Booking key variants: the link may store the app_id variant while an
    // entry point carries the uuid variant (or the reverse).
    for (const key of keyList) {
      for (const variant of await bookingKeyVariants(orgAppId, key)) {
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
      message: `這位客人尚未與會員紀錄連結，請主管在結帳票券區輸入領票電話完成連結後再試（診斷碼 key=${financeUuidPattern.test(customerId) ? "uuid" : customerId.startsWith("cust-") ? "cust" : "other"} org=${financeUuidPattern.test(organizationId) ? "uuid" : "app"} direct=${directRows} links=${linkRows} pairs=${pairRows}）`,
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

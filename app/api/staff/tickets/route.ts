import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import {
  validateTicket,
  type TicketDefinition,
  type TicketKind,
} from "@/lib/tickets/ticket-definitions";
import {
  pickTicketPrize,
  validateGameTypeSwitch,
  validateTicketGame,
  type TicketGameActivity,
  type TicketGameType,
} from "@/lib/tickets/ticket-game";
import { ticketTemplateSets } from "@/lib/tickets/ticket-templates";
import {
  mergeAppearance,
  normalizeAppearance,
  validateAppearance,
} from "@/lib/tickets/ticket-appearance";
import {
  normalizeListCarousel,
  validateListCarousel,
} from "@/lib/tickets/list-carousel";
import {
  assignFortuneTiles,
  fortuneIssuedBy,
  parseFortuneIssuedBy,
  planFortuneJourney,
  type FortuneJourney,
} from "@/lib/tickets/fortune-board";
import {
  quoteCourseTicketPurchase,
  quoteTicketRedemption,
  validateRedemptionLines,
} from "@/lib/tickets/ticket-redemption";

export const dynamic = "force-dynamic";

const reply = (data: object, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Db = NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;

function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  return Boolean(
    error &&
      (error.code === "42P01" ||
        error.code === "PGRST205" ||
        /ticket_(definitions|game_activities|wallet_entries)/.test(error.message ?? "")),
  );
}

const DESIGN_ROLES = ["OWNER", "MANAGER"];
const CHECKOUT_ROLES = ["OWNER", "MANAGER", "RECEPTIONIST", "STAFF"];

async function authorizedOrg(db: Db, roles: string[] = DESIGN_ROLES) {
  const auth = await getAuthenticatedStaffMembership();
  if (
    auth.status !== "ok" ||
    !auth.membership.isActive ||
    !roles.includes(auth.membership.role)
  ) {
    return null;
  }
  const key = auth.membership.organizationId;
  const actorInfo = {
    actor: auth.membership.userId,
    staffId: auth.membership.userId,
    authUserId: auth.membership.authUserId ?? "",
    role: auth.membership.role as string,
  };
  if (uuidPattern.test(key)) return { orgId: key, organizationKey: key, ...actorInfo };
  const found = await db
    .from("organizations")
    .select("id")
    .eq("app_id", key)
    .maybeSingle();
  if (found.error || !found.data) return null;
  return { orgId: found.data.id as string, organizationKey: key, ...actorInfo };
}


/**
 * 適用課程勾選清單：現有課程在 Booking `services`（啟用中），
 * 票券定義存在 Finance，所以這裡另外連 Booking 讀課程名稱。
 * 連線比照客人消費確認修復：先用主要 service role client，
 * 沒有時用 Production 已有的 COURSE_CMS_BOOKING_* 配對，
 * 且 key 必須真的是 service_role 才用，否則 fail-closed 明講原因，
 * 前端會顯示讀取失敗並保留手動輸入，不會假裝沒有課程。
 */
function bookingCoursesClient() {
  const primary = createServiceRoleClient();
  if (primary) return primary;
  const url = process.env.COURSE_CMS_BOOKING_SUPABASE_URL?.trim().replace(/\/$/, "");
  const key = process.env.COURSE_CMS_BOOKING_SUPABASE_KEY?.trim();
  if (!url || !key) return null;
  let role = "unknown";
  if (key.startsWith("sb_secret_")) role = "service_role";
  else if (key.split(".").length === 3) {
    try {
      const payload = JSON.parse(
        atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
      ) as { role?: unknown };
      role = typeof payload.role === "string" ? payload.role : "unknown";
    } catch {
      role = "unknown";
    }
  }
  if (role !== "service_role") return null;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function listTicketCourses(
  db: Db,
  auth: { orgId: string; organizationKey: string },
) {
  const booking = bookingCoursesClient();
  if (!booking) {
    return reply(
      { error: "課程清單讀取失敗：Booking 連線尚未設定。可以先手動輸入適用課程。", courses: [] },
      503,
    );
  }
  // Booking 組織：先用會員身分的 organizationId（app_id 或 uuid）找，
  // uuid 對不上時再用 Finance 組織的 app_id 對回 Booking 同一家店。
  let orgDbId = "";
  const key = auth.organizationKey;
  const byKey = uuidPattern.test(key)
    ? await booking.from("organizations").select("id").eq("id", key).limit(2)
    : await booking.from("organizations").select("id").eq("app_id", key).limit(2);
  if (!byKey.error && byKey.data?.length === 1) orgDbId = String(byKey.data[0].id);
  if (!orgDbId) {
    const financeOrg = await db
      .from("organizations")
      .select("app_id")
      .eq("id", auth.orgId)
      .maybeSingle();
    const appId = typeof financeOrg.data?.app_id === "string" ? financeOrg.data.app_id : "";
    if (appId) {
      const byAppId = await booking
        .from("organizations")
        .select("id")
        .eq("app_id", appId)
        .limit(2);
      if (!byAppId.error && byAppId.data?.length === 1) orgDbId = String(byAppId.data[0].id);
    }
  }
  if (!orgDbId) {
    return reply(
      { error: "課程清單讀取失敗：找不到這家店的課程資料。可以先手動輸入適用課程。", courses: [] },
      503,
    );
  }
  const services = await booking
    .from("services")
    .select("id,app_id,name,duration_minutes,price_minor")
    .eq("organization_id", orgDbId)
    .eq("is_active", true)
    .order("name")
    .limit(500);
  if (services.error || !services.data) {
    return reply(
      {
        error: `課程清單讀取失敗${services.error?.code ? `（${services.error.code}）` : ""}。可以先手動輸入適用課程。`,
        courses: [],
      },
      503,
    );
  }
  // appliesTo 以課程名稱比對核銷，同名課程只列一次避免重複勾選。
  const seen = new Set<string>();
  const courses: { id: string; name: string; durationMinutes: number | null; priceMinor: number | null }[] = [];
  for (const row of services.data as Record<string, unknown>[]) {
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name || name.length > 80 || seen.has(name)) continue;
    seen.add(name);
    courses.push({
      id: typeof row.app_id === "string" && row.app_id ? row.app_id : String(row.id ?? name),
      name,
      durationMinutes: typeof row.duration_minutes === "number" ? row.duration_minutes : null,
      priceMinor: typeof row.price_minor === "number" ? row.price_minor : null,
    });
  }
  return reply({ courses });
}

/**
 * 結帳時用會員資料找票：發券時填的是會員姓名或電話（member_key），
 * 結帳選的會員編號可能是預約系統的 app_id、Finance 的 customers.id，
 * 或預約來源的 customer key，三種都要能對到同一位會員。
 * 回傳這位會員可能的 member_key 清單（電話各種格式、姓名、會員編號），
 * resolved 表示有在 Finance 會員資料找到這個人。
 */
function phoneVariants(raw: unknown): string[] {
  const text = String(raw ?? "").trim();
  const digits = text.replace(/\D/g, "");
  if (!digits) return text ? [text] : [];
  const variants = new Set<string>([text, digits]);
  if (digits.startsWith("886") && digits.length >= 11) {
    variants.add("0" + digits.slice(3));
    variants.add("+" + digits);
  }
  if (digits.startsWith("0") && digits.length >= 9) {
    variants.add("886" + digits.slice(1));
    variants.add("+886" + digits.slice(1));
  }
  return [...variants].filter(Boolean);
}

function canonicalPhone(raw: unknown): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.startsWith("886") && digits.length >= 11) return "0" + digits.slice(3);
  return digits;
}

function maskedPhone(raw: unknown): string {
  const phone = canonicalPhone(raw);
  if (phone.length < 7) return "***";
  return `${phone.slice(0, 4)}-xxx-${phone.slice(-3)}`;
}

/** member_key 是否屬於這位會員：編號／姓名完全相同，或電話去掉格式後相同。 */
function memberKeyMatches(keys: string[], memberKey: string): boolean {
  const target = String(memberKey ?? "").trim();
  if (!target) return false;
  if (keys.some((key) => key.trim() === target)) return true;
  const targetPhone = canonicalPhone(target);
  if (targetPhone.length < 8) return false;
  return keys.some((key) => canonicalPhone(key) === targetPhone);
}


/** Booking 同一家店的 organization db id（與課程清單同一套對應）。 */
async function resolveBookingOrgId(
  db: Db,
  auth: { orgId: string; organizationKey: string },
): Promise<{ booking: NonNullable<ReturnType<typeof bookingCoursesClient>>; orgDbId: string } | null> {
  const booking = bookingCoursesClient();
  if (!booking) return null;
  const key = auth.organizationKey;
  const byKey = uuidPattern.test(key)
    ? await booking.from("organizations").select("id").eq("id", key).limit(2)
    : await booking.from("organizations").select("id").eq("app_id", key).limit(2);
  if (!byKey.error && byKey.data?.length === 1)
    return { booking, orgDbId: String(byKey.data[0].id) };
  const financeOrg = await db
    .from("organizations")
    .select("app_id")
    .eq("id", auth.orgId)
    .maybeSingle();
  const appId = typeof financeOrg.data?.app_id === "string" ? financeOrg.data.app_id : "";
  if (!appId) return null;
  const byAppId = await booking
    .from("organizations")
    .select("id")
    .eq("app_id", appId)
    .limit(2);
  if (!byAppId.error && byAppId.data?.length === 1)
    return { booking, orgDbId: String(byAppId.data[0].id) };
  return null;
}

/**
 * 用結帳的 customerId（Booking 客人 app_id 或 db uuid）查 Booking 客人電話。
 * 只查同一家店、唯一一筆才回傳；任何失敗都回 null，找票維持未解析。
 */
type BookingHintStatus = "not_needed" | "found" | "org_unresolved" | "not_found" | "ambiguous";

async function bookingCustomerHints(
  db: Db,
  auth: { orgId: string; organizationKey: string },
  customerId: string,
): Promise<{ phone: string; name: string; status: BookingHintStatus }> {
  try {
    const resolved = await resolveBookingOrgId(db, auth);
    if (!resolved) {
      // 只記錄原因代碼，不記錄客人個資，方便之後定位組織對應失敗。
      console.warn("[tickets] bookingCustomerHints: booking_org_unresolved");
      return { phone: "", name: "", status: "org_unresolved" };
    }
    const { booking, orgDbId } = resolved;
    const select = "id,app_id,full_name,phone";
    // 雙鍵都查：customerId 可能是 app_id 或 db uuid，兩欄都對照後合併
    // 去重；id 欄是 uuid 型別，非 uuid 值查了會被資料庫拒絕，故僅在
    // uuid 格式時查 id 欄。合併後必須剛好一筆才用，多筆視為歧義不配。
    const byAppId = await booking
      .from("customers").select(select)
      .eq("organization_id", orgDbId).eq("app_id", customerId).limit(2);
    const found = new Map<string, Record<string, unknown>>();
    for (const row of (!byAppId.error && byAppId.data ? byAppId.data : []) as Record<string, unknown>[]) {
      found.set(String(row.id), row);
    }
    if (uuidPattern.test(customerId)) {
      const byId = await booking
        .from("customers").select(select)
        .eq("organization_id", orgDbId).eq("id", customerId).limit(2);
      for (const row of (!byId.error && byId.data ? byId.data : []) as Record<string, unknown>[]) {
        found.set(String(row.id), row);
      }
    }
    const rows = [...found.values()];
    if (rows.length !== 1) {
      console.warn(
        rows.length === 0
          ? "[tickets] bookingCustomerHints: customer_not_found_in_booking_org"
          : "[tickets] bookingCustomerHints: ambiguous_customer_match",
      );
      return { phone: "", name: "", status: rows.length === 0 ? "not_found" : "ambiguous" };
    }
    const phone = typeof rows[0]!.phone === "string" ? rows[0]!.phone.trim() : "";
    if (canonicalPhone(phone).length < 8)
      return { phone: "", name: "", status: "not_found" };
    return {
      phone,
      name: typeof rows[0]!.full_name === "string" ? rows[0]!.full_name.trim() : "",
      status: "found",
    };
  } catch {
    return { phone: "", name: "", status: "org_unresolved" };
  }
}

async function memberKeysForCustomer(
  db: Db,
  orgId: string,
  customerId: string,
  hints: { phone?: string; name?: string } = {},
  auth?: { orgId: string; organizationKey: string },
): Promise<{
  keys: string[];
  resolved: boolean;
  customerId: string | null;
  linkCandidate: { name: string; maskedPhone: string } | null;
  diagnostic: {
    phone_hint_present: boolean;
    booking_hint_status: BookingHintStatus;
    org_match: boolean | null;
    name_match: boolean | null;
    reverse_lookup_rows: number | null;
  };
}> {
  // 診斷碼：不含姓名電話 uuid，只回布林/狀態/筆數，供截圖一次定位。
  const diagnostic = {
    phone_hint_present: canonicalPhone(hints.phone).length >= 8,
    booking_hint_status: "not_needed" as BookingHintStatus,
    org_match: null as boolean | null,
    name_match: null as boolean | null,
    reverse_lookup_rows: null as number | null,
  };
  const keys = new Set<string>([customerId]);
  for (const variant of phoneVariants(hints.phone)) keys.add(variant);
  if (hints.name?.trim()) keys.add(hints.name.trim());

  type CustomerRow = { id: string; app_id: string | null; full_name: string | null; phone: string | null };
  let linkCandidate: { name: string; maskedPhone: string } | null = null;
  const select = "id,app_id,full_name,phone";
  let customer: CustomerRow | null = null;

  // 療程結帳傳的是 app_id，商品結帳傳的可能是 Finance id，兩種都查。
  const byAppId = await db
    .from("customers").select(select)
    .eq("organization_id", orgId).eq("app_id", customerId).limit(2);
  if (!byAppId.error && byAppId.data?.length === 1) customer = byAppId.data[0] as CustomerRow;
  if (!customer && uuidPattern.test(customerId)) {
    const byId = await db
      .from("customers").select(select)
      .eq("organization_id", orgId).eq("id", customerId).limit(2);
    if (!byId.error && byId.data?.length === 1) customer = byId.data[0] as CustomerRow;
  }
  if (!customer && customerId.trim().length >= 8 && customerId.trim().length <= 120) {
    // 預約／店內來源的會員 key（不一定是 uuid），透過對應表找到 Finance 會員。
    const link = await db
      .from("booking_source_customer_links")
      .select("finance_booking_customer_id")
      .eq("organization_id", orgId)
      .eq("source_customer_key", customerId)
      .eq("status", "ACTIVE").limit(2);
    if (!link.error && link.data?.length === 1) {
      const mapped = await db
        .from("customers").select(select)
        .eq("organization_id", orgId)
        .eq("id", link.data[0]!.finance_booking_customer_id).limit(2);
      if (!mapped.error && mapped.data?.length === 1) customer = mapped.data[0] as CustomerRow;
    }
  }

  if (!customer && auth && canonicalPhone(hints.phone).length < 8) {
    // 結帳沒帶電話時（例如 LINE 客人 app_id 為 null，前端客人對照沒中），
    // 用 customerId 去 Booking 客人資料查電話，再走下面的 Finance 反查。
    // 同一家店範圍、唯一一筆才用；查不到維持未解析，不亂配。
    const bookingHints = await bookingCustomerHints(db, auth, customerId);
    diagnostic.booking_hint_status = bookingHints.status;
    if (bookingHints.phone) {
      hints = { phone: bookingHints.phone, name: hints.name?.trim() || bookingHints.name };
      for (const variant of phoneVariants(hints.phone)) keys.add(variant);
      if (hints.name?.trim()) keys.add(hints.name.trim());
    }
  }

  if (!customer) {
    // 身分對不到 Finance 會員時，用結帳帶入的電話反查（同組織範圍）。
    // 只接受電話正規化後完全相同、且唯一一筆；多筆或查不到維持未解析，
    // 不亂配別人的票。結帳有帶姓名且與查到姓名不同時視為不同人，也不配。
    const hintPhone = canonicalPhone(hints.phone);
    if (hintPhone.length >= 8) {
      const byPhone = await db
        .from("customers").select(select)
        .eq("organization_id", orgId)
        .in("phone", phoneVariants(hints.phone)).limit(5);
      let rows = (!byPhone.error && byPhone.data ? byPhone.data : []) as CustomerRow[];
      rows = rows.filter((row) => canonicalPhone(row.phone) === hintPhone);
      if (!rows.length) {
        // 會員資料電話可能存了分隔符號格式，用末 8 碼粗查後再正規化精確比對。
        const rough = await db
          .from("customers").select(select)
          .eq("organization_id", orgId)
          .ilike("phone", `%${hintPhone.slice(-8)}%`).limit(20);
        if (!rough.error && rough.data) {
          rows = (rough.data as CustomerRow[]).filter(
            (row) => canonicalPhone(row.phone) === hintPhone,
          );
        }
      }
      const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
      diagnostic.reverse_lookup_rows = unique.length;
      if (unique.length === 1) {
        const hintName = hints.name?.trim() ?? "";
        const foundName = String(unique[0]!.full_name ?? "").trim();
        diagnostic.name_match = !hintName || !foundName ? null : hintName === foundName;
        if (!hintName || !foundName || hintName === foundName) customer = unique[0]!;
        // 自動連結候選：電話唯一、姓名完全一致、結帳編號不是這位會員本身，
        // 且尚無 ACTIVE 連結時，才讓前端顯示確認卡（寫入時伺服器再驗一次）。
        if (
          customer &&
          hintName &&
          foundName &&
          hintName === foundName &&
          customerId !== customer.id &&
          customerId !== customer.app_id &&
          customerId.trim().length >= 8 &&
          customerId.trim().length <= 120
        ) {
          const existing = await db
            .from("booking_source_customer_links")
            .select("id")
            .eq("organization_id", orgId)
            .eq("source_customer_key", customerId)
            .eq("status", "ACTIVE")
            .limit(2);
          if (!existing.error && !existing.data?.length) {
            linkCandidate = { name: foundName, maskedPhone: maskedPhone(customer.phone) };
          }
        }
      }
    }
  }

  if (customer) {
    keys.add(customer.id);
    if (customer.app_id) keys.add(customer.app_id);
    for (const variant of phoneVariants(customer.phone)) keys.add(variant);
    if (customer.full_name) keys.add(String(customer.full_name).trim());
  }
  // org_match：authorizedOrg 是否等於正式店 org-the-enjoye 對應 uuid（只回布林）。
  try {
    const orgRow = await db.from("organizations").select("id").eq("app_id", "org-the-enjoye").maybeSingle();
    diagnostic.org_match = orgRow.data ? String(orgRow.data.id) === orgId : null;
  } catch { diagnostic.org_match = null; }
  return { keys: [...keys].filter(Boolean), resolved: Boolean(customer), customerId: customer?.id ?? null, linkCandidate, diagnostic };
}

function isMissingRedemptionSetup(error: { code?: string; message?: string } | null): boolean {
  return Boolean(
    error &&
      (error.code === "42P01" ||
        error.code === "PGRST205" ||
        error.code === "PGRST204" ||
        error.code === "42703" ||
        /ticket_redemptions|remaining_balance/.test(error.message ?? "")),
  );
}

const purchaseSetupMessage =
  "買堂數收款修復 SQL 還沒執行：買到的堂數會入帳，但金額不會進收款紀錄。請先在 Finance（the-enjoye-beauty-os）SQL Editor 執行「2026-12-28-Finance-課程票買堂數收款紀錄修復.sql」，執行前請不要收款、也不要扣票。今天用票扣堂不受影響。";

// 買堂數必須同時寫一筆 finance transactions 收款，否則金額不進任何
// 營收總額（2026-12-28 實例：確認收款 38,120，收據只有療程 1,800）。
// v2 函式未建立前一律 fail-closed 擋下購買，不先收款再補。
async function coursePurchaseFinanceReady(db: Db): Promise<boolean> {
  const probe = await db.rpc("ticket_course_purchase_v2", {
    p_org: "00000000-0000-0000-0000-000000000000",
    p_wallet_entry: "00000000-0000-0000-0000-000000000000",
    p_member_key: "probe",
    p_quantity: 0,
    p_checkout_reference: "probe",
    p_payment_method: "CASH",
    p_actor: "probe",
    p_customer: null,
  });
  // 函式存在時 quantity=0 會先被驗證擋下（無副作用）；不存在則 PGRST202/42883。
  return Boolean(probe.error && /ticket_purchase_quantity_invalid/.test(probe.error.message ?? ""));
}

function isMissingPurchaseSetup(error: { code?: string; message?: string } | null): boolean {
  return Boolean(
    error &&
      (error.code === "PGRST202" ||
        error.code === "PGRST204" ||
        error.code === "42883" ||
        error.code === "42703" ||
        /max_purchase_quantity|purchase_quantity|purchase_unit_price|ticket_course_purchase/.test(
          error.message ?? "",
        )),
  );
}

const storedValueSetupMessage =
  "SQL 未執行：儲值票購買抽獎-2026-12-11.sql。先不要收款。";

const storedValueMemberDrawSetupMessage =
  "SQL 未執行：儲值活動切換遊戲與會員站抽獎-2026-12-13.sql（Finance）。會員站抽的儲值活動先不要收款；可改選店家結帳自動抽。";

function isMissingStoredValueMemberDrawSetup(
  error: { code?: string; message?: string } | null,
): boolean {
  return Boolean(
    error &&
      (error.code === "PGRST202" ||
        error.code === "PGRST204" ||
        error.code === "42883" ||
        error.code === "42703" ||
        /ticket_stored_value_purchase_member|ticket_stored_value_member_draw|qualification_id/.test(
          error.message ?? "",
        )),
  );
}

function isMissingStoredValueSetup(error: { code?: string; message?: string } | null): boolean {
  return Boolean(
    error &&
      (error.code === "42P01" ||
        error.code === "PGRST202" ||
        error.code === "PGRST204" ||
        error.code === "PGRST205" ||
        error.code === "42883" ||
        error.code === "42703" ||
        /ticket_stored_value|balance_after/.test(error.message ?? "")),
  );
}

const appearanceSetupMessage =
  "SQL 未執行：活動外觀設計-2026-12-12.sql（Finance）。執行前活動頁不能儲存，活動設計、結帳與抽獎資格不受影響。";

function isMissingAppearanceSetup(error: { code?: string; message?: string } | null): boolean {
  return Boolean(
    error &&
      (error.code === "PGRST204" ||
        error.code === "42703" ||
        /appearance/.test(error.message ?? "")),
  );
}

const listCarouselSetupMessage =
  "SQL 未執行：活動列表輪播圖-2026-12-12.sql（Finance）。執行前列表輪播圖不能儲存，會員站先用進行中活動封面輪播；活動頁、結帳與抽獎不受影響。";

function isMissingListCarouselSetup(error: { code?: string; message?: string } | null): boolean {
  return Boolean(
    error &&
      (error.code === "PGRST204" ||
        error.code === "42703" ||
        /activity_list_carousel/.test(error.message ?? "")),
  );
}

const redemptionSetupMessage =
  "票券核銷表還沒建立。請先在 Finance SQL Editor 執行「票券核銷-餘額與紀錄表」SQL，再回來結帳核銷。";

async function insertWalletEntry(db: Db, values: Record<string, unknown>) {
  const select =
    "id,member_key,ticket_definition_id,activity_id,status,remaining_uses,payment_reference,created_at";
  const first = await db.from("ticket_wallet_entries").insert(values).select(select).single();
  if (!first.error || !isMissingRedemptionSetup(first.error)) return first;
  const { remaining_balance: _ignored, ...rest } = values;
  return db.from("ticket_wallet_entries").insert(rest).select(select).single();
}

/**
 * 一次 insert 多筆 wallet entry（好運環遊獎勵 x2 發兩份）：
 * 單一 insert 語句原子完成，兩份一起成功或一起失敗，不會只發一份。
 */
async function insertWalletEntries(db: Db, values: Record<string, unknown>[]) {
  const select =
    "id,member_key,ticket_definition_id,activity_id,status,remaining_uses,payment_reference,issued_by,created_at";
  const first = await db.from("ticket_wallet_entries").insert(values).select(select);
  if (!first.error || !isMissingRedemptionSetup(first.error)) return first;
  const rest = values.map((row) => {
    const copy = { ...row };
    delete copy.remaining_balance;
    return copy;
  });
  return db.from("ticket_wallet_entries").insert(rest).select(select);
}

function ticketFromRow(row: Record<string, unknown>): TicketDefinition {
  return {
    id: String(row.id),
    kind: row.kind as TicketKind,
    name: String(row.name),
    payRate: (row.pay_rate as number | null) ?? null,
    sessionPrice: (row.session_price as number | null) ?? null,
    appliesTo: Array.isArray(row.applies_to) ? (row.applies_to as string[]) : [],
    usageLimit: (row.usage_limit as number | null) ?? null,
    maxPurchaseQuantity:
      (row.max_purchase_quantity as number | null | undefined) ??
      (row.kind === "course" && Number(row.session_price ?? 0) > 0 ? 20 : null),
    expiresOn: (row.expires_on as string | null) ?? null,
    stock: Number(row.stock ?? 0),
  };
}

function activityFromRow(row: Record<string, unknown>): TicketGameActivity {
  return {
    id: String(row.id),
    name: String(row.name),
    gameType: row.game_type as TicketGameActivity["gameType"],
    status: row.status as TicketGameActivity["status"],
    participation: String(row.participation),
    bagPrice: (row.bag_price as number | null) ?? null,
    topUpAmount: (row.top_up_amount as number | null) ?? null,
    designatedProductId: (row.designated_product_id as string | null) ?? null,
    designatedProductName: (row.designated_product_name as string | null) ?? null,
    drawMode: row.draw_mode === "store" ? "store" : "member",
    startsOn: (row.starts_on as string | null) ?? null,
    endsOn: (row.ends_on as string | null) ?? null,
    prizes: Array.isArray(row.prizes)
      ? (row.prizes as TicketGameActivity["prizes"])
      : [],
    appearance:
      row.appearance && typeof row.appearance === "object"
        ? normalizeAppearance(row.appearance, row.game_type as TicketGameActivity["gameType"])
        : null,
  };
}

async function loadAll(db: Db, orgId: string) {
  const [tickets, activities, wallet] = await Promise.all([
    db
      .from("ticket_definitions")
      .select("*")
      .eq("organization_id", orgId)
      .order("updated_at", { ascending: false })
      .limit(200),
    db
      .from("ticket_game_activities")
      .select("*")
      .eq("organization_id", orgId)
      .order("updated_at", { ascending: false })
      .limit(100),
    db
      .from("ticket_wallet_entries")
      .select("id,member_key,ticket_definition_id,activity_id,status,remaining_uses,payment_reference,created_at")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(100),
  ]);
  const error = tickets.error ?? activities.error ?? wallet.error;
  if (error) return { error };
  const productRows = await db.from("products").select("*")
    .eq("organization_id", orgId).limit(500);
  const products = (productRows.data ?? [])
    .filter((row) => row.is_active !== false && (row.currency ?? "TWD") === "TWD")
    .map((row) => ({
      id: String(row.id), name: String(row.name ?? ""),
      price: Number(row.price_minor ?? row.price ?? 0),
    })).filter((row) => row.name);
  const drawModeProbe = await db.from("ticket_game_activities").select("draw_mode").eq("organization_id", orgId).limit(1);
  const qualificationProbe = await db.from("ticket_draw_qualifications").select("id").eq("organization_id", orgId).limit(1);
  const memberDrawSetupRequired = Boolean(drawModeProbe.error || qualificationProbe.error);
  const appearanceProbe = await db.from("ticket_game_activities").select("appearance").eq("organization_id", orgId).limit(1);
  const appearanceSetupRequired = isMissingAppearanceSetup(appearanceProbe.error);
  // 列表輪播圖存 organizations.activity_list_carousel（組織層級一份）。
  // 欄位不存在（SQL 未執行）只停用輪播儲存，不擋其他讀取。
  const carouselRow = await db.from("organizations")
    .select("activity_list_carousel").eq("id", orgId).maybeSingle();
  const listCarouselSetupRequired = isMissingListCarouselSetup(carouselRow.error);
  return {
    listCarousel: listCarouselSetupRequired
      ? { version: 1, slides: [] }
      : normalizeListCarousel(carouselRow.data?.activity_list_carousel ?? null),
    listCarouselSetupRequired,
    listCarouselSetupMessage: listCarouselSetupRequired ? listCarouselSetupMessage : "",
    appearanceSetupRequired,
    appearanceSetupMessage: appearanceSetupRequired ? appearanceSetupMessage : "",
    memberDrawSetupRequired,
    memberDrawSetupMessage: memberDrawSetupRequired
      ? "SQL 未執行：會員站抽獎資格-2026-12-12.sql（Finance）。執行前會員站抽獎活動不能儲存、福袋與會員站抽的儲值活動不能收款；店家結帳自動抽、直接發送不受影響。"
      : "",
    tickets: (tickets.data ?? []).map((row) => ticketFromRow(row)),
    activities: (activities.data ?? []).map((row) => activityFromRow(row)),
    wallet: wallet.data ?? [],
    products,
  };
}

export async function GET(req: Request) {
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const params = new URL(req.url).searchParams;
  const memberKey = params.get("memberKey")?.trim() ?? "";
  const customerId = params.get("customerId")?.trim() ?? "";
  const memberPhone = params.get("memberPhone")?.trim() ?? "";
  const memberName = params.get("memberName")?.trim() ?? "";
  if (memberKey || customerId) {
    const auth = await authorizedOrg(db, CHECKOUT_ROLES);
    if (!auth) return reply({ error: "無操作權限" }, 403);
    if (memberKey.length > 120 || memberPhone.length > 40 || memberName.length > 120)
      return reply({ error: "會員姓名或電話太長" }, 400);
    const resolved = customerId
      ? await memberKeysForCustomer(db, auth.orgId, customerId, { phone: memberPhone, name: memberName }, auth)
      : { keys: [memberKey], resolved: true, customerId: null, linkCandidate: null, diagnostic: null };
    const memberKeys = resolved.keys;
    const wallet = await db
      .from("ticket_wallet_entries")
      .select("*")
      .eq("organization_id", auth.orgId)
      .in("member_key", memberKeys)
      .eq("status", "available")
      .order("created_at", { ascending: false })
      .limit(100);
    if (wallet.error) {
      return isMissingTable(wallet.error)
        ? reply({ setupRequired: true, message: redemptionSetupMessage, wallet: [] })
        : reply({ error: "讀取會員票券失敗" }, 503);
    }
    // 發券時電話可能填了不同格式（0980-929-616、+886…），精確比對找不到時，
    // 再用去掉格式的電話／姓名比對一次，避免明明有票卻顯示找不到。
    if (!wallet.data?.length) {
      const scan = await db
        .from("ticket_wallet_entries")
        .select("*")
        .eq("organization_id", auth.orgId)
        .eq("status", "available")
        .order("created_at", { ascending: false })
        .limit(1000);
      if (!scan.error && scan.data?.length) {
        wallet.data = scan.data.filter((row) => memberKeyMatches(memberKeys, row.member_key));
      }
    }
    if (!wallet.data?.length && customerId && !resolved.resolved) {
      return reply({
        setupRequired: false,
        wallet: [],
        message:
          "系統在會員資料裡查不到這位客人，所以找不到他的票。請先跟客人確認當初抽獎／領票時填的電話，再確認結帳選的是電話正確的那筆會員紀錄；如果店裡有另一筆同一個人、電話正確的紀錄，改選那筆再回來選票。" +
          (resolved.diagnostic
            ? `（診斷碼 phone=${resolved.diagnostic.phone_hint_present ? 1 : 0} booking=${resolved.diagnostic.booking_hint_status} org=${resolved.diagnostic.org_match === null ? "?" : resolved.diagnostic.org_match ? 1 : 0} name=${resolved.diagnostic.name_match === null ? "?" : resolved.diagnostic.name_match ? 1 : 0} rows=${resolved.diagnostic.reverse_lookup_rows ?? "?"}）`
            : ""),
        diagnostic: resolved.diagnostic,
      });
    }
    const ticketIds = [...new Set((wallet.data ?? []).map((row) => row.ticket_definition_id))];
    const tickets = ticketIds.length
      ? await db.from("ticket_definitions").select("*").eq("organization_id", auth.orgId).in("id", ticketIds)
      : { data: [], error: null };
    if (tickets.error) return reply({ error: "讀取會員票券失敗" }, 503);
    const byId = new Map((tickets.data ?? []).map((row) => [row.id, ticketFromRow(row)]));
    const purchaseProbe = await db
      .from("ticket_definitions")
      .select("max_purchase_quantity")
      .eq("organization_id", auth.orgId)
      .limit(1);
    const financeReady = await coursePurchaseFinanceReady(db);
    const coursePurchaseSetupRequired =
      isMissingPurchaseSetup(purchaseProbe.error) || !financeReady || !resolved.customerId;
    return reply({
      setupRequired: false,
      coursePurchaseSetupRequired,
      coursePurchaseSetupMessage: !coursePurchaseSetupRequired
        ? ""
        : !resolved.customerId && financeReady
          ? "找不到這位會員的財務資料，買堂數金額無法寫入收款紀錄，先不要收款。請確認會員電話後再試。"
          : purchaseSetupMessage,
      linkPrompt: resolved.linkCandidate
        ? {
            ...resolved.linkCandidate,
            canLink: DESIGN_ROLES.includes(auth.role),
          }
        : null,
      wallet: (wallet.data ?? []).map((row) => ({
        id: row.id,
        memberKey: row.member_key,
        status: row.status,
        remainingUses: row.remaining_uses,
        remainingBalance: row.remaining_balance ?? null,
        ticket: byId.get(row.ticket_definition_id) ?? null,
      })).filter((entry) => entry.ticket),
    });
  }
  const auth = await authorizedOrg(db);
  if (!auth) return reply({ error: "無操作權限" }, 403);
  const data = await loadAll(db, auth.orgId);
  if ("error" in data && data.error) {
    if (isMissingTable(data.error)) {
      return reply({
        setupRequired: true,
        message:
          "雲端票券表還沒建立。請先在 Finance SQL Editor 執行票券串接 SQL，執行前票券先存在這台裝置預覽。",
        tickets: [],
        activities: [],
        wallet: [],
      });
    }
    return reply({ error: "讀取票券失敗" }, 503);
  }
  return reply({ setupRequired: false, ...data });
}

export async function POST(req: Request) {
  if (req.headers.get("origin") !== new URL(req.url).origin) {
    return reply({ error: "無操作權限" }, 403);
  }
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);

  let x: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 50000) return reply({ error: "資料過大" }, 400);
    x = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return reply({ error: "格式錯誤" }, 400);
  }
  const action = String(x.action ?? "");
  const actionRoles =
    action === "returnRedemption" || action === "returnStoredValuePurchase"
      ? DESIGN_ROLES
      : action === "listRedemptions"
        ? [...CHECKOUT_ROLES, "ACCOUNTANT"]
        : action === "redeem" ||
            action === "purchaseCourseSessions" ||
            action === "listStoredValueTicketActivities" ||
            action === "purchaseStoredValueTicket"
          ? CHECKOUT_ROLES
          : DESIGN_ROLES;
  const auth = await authorizedOrg(db, actionRoles);
  if (!auth) return reply({ error: "無操作權限" }, 403);

  const setupReply = () =>
    reply(
      {
        setupRequired: true,
        error:
          "雲端票券表還沒建立。請先在 Finance SQL Editor 執行票券串接 SQL，再回來儲存。",
      },
      409,
    );

  if (x.action === "linkCustomer") {
    // 員工以領票電話找到票、確認同一人後，把店內結帳紀錄與會員紀錄連結起來，
    // 下次找票與財務分頁自動對到。限 OWNER/MANAGER（actionRoles 預設 DESIGN_ROLES）。
    // 證據用既有 TRUSTED_MEMBER_RECORD＋MANAGER_REVIEW，不新增證據種類、不跑 SQL。
    const sourceKey = String(x.customerId ?? "").trim();
    const phone = String(x.memberPhone ?? "").trim();
    const name = String(x.memberName ?? "").trim();
    if (sourceKey.length < 8 || sourceKey.length > 120)
      return reply({ error: "這筆結帳紀錄編號無法連結，請找主管處理。" }, 400);
    if (canonicalPhone(phone).length < 8 || !name)
      return reply({ error: "缺少領票電話或客人姓名，無法確認是否同一人，先不要連結。" }, 400);
    if (!uuidPattern.test(auth.authUserId))
      return reply({ error: "登入身分不完整，無法記錄連結確認人，請重新登入後再試。" }, 403);
    // 伺服器重新以電話反查，不信任前端傳來的會員編號。
    const resolved = await memberKeysForCustomer(
      db, auth.orgId, sourceKey, { phone, name }, auth,
    );
    if (!resolved.linkCandidate || !resolved.customerId)
      return reply({ error: "電話或姓名對不到唯一一位會員，為避免連錯人，先不要連結。" }, 409);
    const financeCustomerId = resolved.customerId;
    const existingBySource = await db
      .from("booking_source_customer_links")
      .select("finance_booking_customer_id")
      .eq("organization_id", auth.orgId)
      .eq("source_customer_key", sourceKey)
      .eq("status", "ACTIVE")
      .limit(2);
    if (existingBySource.error) return reply({ error: "無法確認既有連結，先不要連結。" }, 503);
    if (existingBySource.data?.length) {
      return existingBySource.data[0]!.finance_booking_customer_id === financeCustomerId
        ? reply({ linked: true, alreadyLinked: true, message: "已經連結好了，下次票會自動出現。" })
        : reply({ error: "這筆紀錄已連結到另一位客人，為避免連錯人已擋下，請找主管處理。" }, 409);
    }
    const existingByFinance = await db
      .from("booking_source_customer_links")
      .select("source_customer_key")
      .eq("organization_id", auth.orgId)
      .eq("finance_booking_customer_id", financeCustomerId)
      .eq("status", "ACTIVE")
      .limit(2);
    if (existingByFinance.error) return reply({ error: "無法確認既有連結，先不要連結。" }, 503);
    if (existingByFinance.data?.length)
      return reply({ error: "這位會員已連結到另一筆紀錄，為避免連錯人已擋下，請找主管處理。" }, 409);
    const inserted = await db.from("booking_source_customer_links").insert({
      organization_id: auth.orgId,
      source_customer_key: sourceKey,
      finance_booking_customer_id: financeCustomerId,
      evidence_kind: "TRUSTED_MEMBER_RECORD",
      reason: "員工以領票電話找到票並確認為同一位客人後連結",
      confirmed_by_staff_id: auth.staffId,
      confirmed_by_auth_user_id: auth.authUserId,
      confirmed_at: new Date().toISOString(),
      status: "ACTIVE",
      link_origin: "MANAGER_REVIEW",
    });
    if (inserted.error) {
      // 唯一索引擋下代表剛被連結（競態），不覆寫、不假裝成功。
      if (inserted.error.code === "23505")
        return reply({ error: "這筆紀錄剛被連結，為避免連錯人已擋下，請重新整理確認。" }, 409);
      return reply({ error: "連結失敗，資料沒有寫入，請稍後再試或找主管處理。" }, 503);
    }
    return reply({ linked: true, message: "連結好了，下次這位客人的票會自動出現。" });
  }

  if (x.action === "listCourses") {
    return listTicketCourses(db, auth);
  }

  if (x.action === "saveTicket") {
    const ticket = x.ticket as TicketDefinition;
    if (!ticket || typeof ticket !== "object") return reply({ error: "格式錯誤" }, 400);
    const error = validateTicket(ticket);
    if (error) return reply({ error }, 400);
    const values = {
      organization_id: auth.orgId,
      kind: ticket.kind,
      name: ticket.name.trim(),
      pay_rate: ticket.payRate,
      session_price: ticket.sessionPrice,
      applies_to: ticket.appliesTo,
      usage_limit: ticket.usageLimit,
      max_purchase_quantity:
        ticket.kind === "course" && ticket.sessionPrice != null && ticket.sessionPrice > 0
          ? (ticket.maxPurchaseQuantity ?? 20)
          : null,
      expires_on: ticket.expiresOn,
      stock: ticket.stock,
      created_by: auth.actor,
      updated_at: new Date().toISOString(),
    };
    const query =
      typeof ticket.id === "string" && uuidPattern.test(ticket.id)
        ? db
            .from("ticket_definitions")
            .update(values)
            .eq("organization_id", auth.orgId)
            .eq("id", ticket.id)
            .select("*")
            .maybeSingle()
        : db.from("ticket_definitions").insert(values).select("*").single();
    let result = await query;
    let purchaseSetupRequired = false;
    if (result.error && isMissingPurchaseSetup(result.error)) {
      // 購買堂數 SQL 還沒執行：先存其他欄位，明講「最多可以買幾堂」還沒存進去。
      purchaseSetupRequired = true;
      const { max_purchase_quantity: _ignored, ...rest } = values;
      const retryQuery =
        typeof ticket.id === "string" && uuidPattern.test(ticket.id)
          ? db
              .from("ticket_definitions")
              .update(rest)
              .eq("organization_id", auth.orgId)
              .eq("id", ticket.id)
              .select("*")
              .maybeSingle()
          : db.from("ticket_definitions").insert(rest).select("*").single();
      result = await retryQuery;
    }
    if (result.error) return isMissingTable(result.error) ? setupReply() : reply({ error: "儲存票券失敗" }, 503);
    if (!result.data) return reply({ error: "找不到這張票，請重新讀取" }, 404);
    return reply({
      ticket: ticketFromRow(result.data),
      setupRequired: purchaseSetupRequired,
      message: purchaseSetupRequired ? purchaseSetupMessage : "",
    });
  }

  if (x.action === "deleteTicket" && typeof x.id === "string" && uuidPattern.test(x.id)) {
    const used = await db
      .from("ticket_wallet_entries")
      .select("id")
      .eq("organization_id", auth.orgId)
      .eq("ticket_definition_id", x.id)
      .limit(1);
    if (used.error) return isMissingTable(used.error) ? setupReply() : reply({ error: "刪除失敗" }, 503);
    if (used.data?.length) return reply({ error: "這張票已經發給客人，不能刪除" }, 409);
    const result = await db
      .from("ticket_definitions")
      .delete()
      .eq("organization_id", auth.orgId)
      .eq("id", x.id);
    if (result.error) return isMissingTable(result.error) ? setupReply() : reply({ error: "刪除失敗" }, 503);
    return reply({ deleted: true });
  }

  if (x.action === "saveActivity" || x.action === "startActivity" || x.action === "pauseActivity") {
    const activity = x.activity as TicketGameActivity;
    if (!activity || typeof activity !== "object") return reply({ error: "格式錯誤" }, 400);
    const error = validateTicketGame(activity);
    if (error) return reply({ error }, 400);
    // 活動頁面設計部分更新：沒帶的欄位保留既有值，不覆寫。
    let mergedAppearance: Record<string, unknown> | null = null;
    if (activity.appearance != null) {
      if (typeof activity.appearance !== "object" || Array.isArray(activity.appearance))
        return reply({ error: "活動頁資料格式錯誤" }, 400);
      let existingAppearance: unknown = null;
      if (typeof activity.id === "string" && uuidPattern.test(activity.id)) {
        const existing = await db
          .from("ticket_game_activities")
          .select("appearance")
          .eq("organization_id", auth.orgId)
          .eq("id", activity.id)
          .maybeSingle();
        if (existing.error && isMissingAppearanceSetup(existing.error))
          return reply({ setupRequired: true, appearanceSetupRequired: true, error: appearanceSetupMessage }, 409);
        if (existing.error) return isMissingTable(existing.error) ? setupReply() : reply({ error: "讀取活動失敗" }, 503);
        existingAppearance = existing.data?.appearance ?? null;
      }
      mergedAppearance = mergeAppearance(existingAppearance, activity.appearance, activity.gameType);
      const appearanceError = validateAppearance(mergedAppearance);
      if (appearanceError) return reply({ error: appearanceError }, 400);
      const normalizedForCheck = normalizeAppearance(mergedAppearance, activity.gameType);
      if (
        (normalizedForCheck.coverPath &&
          !normalizedForCheck.coverPath.startsWith(`${auth.orgId}/appearance/`)) ||
        (normalizedForCheck.backgroundPath &&
          !normalizedForCheck.backgroundPath.startsWith(`${auth.orgId}/appearance/`)) ||
        (normalizedForCheck.gameBackgroundPath &&
          !normalizedForCheck.gameBackgroundPath.startsWith(`${auth.orgId}/appearance/`)) ||
        (normalizedForCheck.wheelBackgroundPath &&
          !normalizedForCheck.wheelBackgroundPath.startsWith(`${auth.orgId}/appearance/`))
      )
        return reply({ error: "圖片路徑錯誤，請重新上傳" }, 400);
    }
    const ticketIds = activity.prizes.map((prize) => prize.ticketId);
    if (ticketIds.some((id) => !uuidPattern.test(id))) {
      return reply({ error: "獎品票要先儲存到雲端票券庫，才能選進活動" }, 400);
    }
    const owned = await db
      .from("ticket_definitions")
      .select("id")
      .eq("organization_id", auth.orgId)
      .in("id", ticketIds);
    if (owned.error) return isMissingTable(owned.error) ? setupReply() : reply({ error: "無法確認獎品票" }, 503);
    if ((owned.data ?? []).length !== ticketIds.length) {
      return reply({ error: "獎品票不在你們店的票券庫，請重新選擇" }, 400);
    }
    let designatedName: string | null = null;
    let bagPrice = activity.bagPrice;
    if (activity.designatedProductId) {
      const product = await db.from("products").select("*")
        .eq("organization_id", auth.orgId).eq("id", activity.designatedProductId).maybeSingle();
      if (product.error || !product.data) return reply({ error: "指定商品不在商品目錄，請重新選擇" }, 400);
      designatedName = String(product.data.name ?? "");
      if (bagPrice == null) bagPrice = Number(product.data.price_minor ?? product.data.price ?? 0) || null;
    }
    const status =
      x.action === "startActivity" ? "active" : x.action === "pauseActivity" ? "paused" : activity.status;
    const values = {
      organization_id: auth.orgId,
      name: activity.name.trim(),
      game_type: activity.gameType,
      status,
      participation: activity.participation.trim(),
      bag_price: bagPrice,
      top_up_amount: activity.topUpAmount,
      designated_product_id: activity.designatedProductId ?? null,
      designated_product_name: designatedName,
      draw_mode: activity.drawMode === "store" ? "store" : "member",
      starts_on: activity.startsOn,
      ends_on: activity.endsOn,
      prizes: activity.prizes,
      // 沒帶 appearance 就不覆寫既有活動頁；帶了才存合併結果（SQL 未執行時下面 fail-closed）。
      ...(mergedAppearance != null
        ? { appearance: normalizeAppearance(mergedAppearance, activity.gameType) }
        : {}),
      created_by: auth.actor,
      updated_at: new Date().toISOString(),
    };
    const saveQuery = (vals: Record<string, unknown>) =>
      typeof activity.id === "string" && uuidPattern.test(activity.id)
        ? db
            .from("ticket_game_activities")
            .update(vals)
            .eq("organization_id", auth.orgId)
            .eq("id", activity.id)
            .select("*")
            .maybeSingle()
        : db.from("ticket_game_activities").insert(vals).select("*").single();
    let result = await saveQuery(values);
    if (result.error && /draw_mode/.test(result.error.message ?? "")) {
      // SQL 未執行：會員站抽獎不能先存（存了會變店家自動抽，誤發）。
      // 儲值活動也依 draw_mode 分流，一樣不能先存；只有店家自動抽／直接發送不受影響。
      const unaffected = values.draw_mode === "store" || activity.gameType === "direct";
      if (!unaffected)
        return reply({ setupRequired: true, error: "SQL 未執行：會員站抽獎資格-2026-12-12.sql（Finance）。請先執行 SQL，或改選店家結帳自動抽。本次沒有儲存。" }, 409);
      const { draw_mode: _ignored, ...rest } = values;
      result = await saveQuery(rest);
    }
    if (result.error && /designated_product/.test(result.error.message ?? ""))
      return reply({ setupRequired: true, error: "SQL 未執行：指定商品福袋抽獎-2026-12-11.sql。先不要開始活動。" }, 409);
    if (result.error && isMissingAppearanceSetup(result.error))
      return reply({ setupRequired: true, appearanceSetupRequired: true, error: appearanceSetupMessage }, 409);
    if (result.error) return isMissingTable(result.error) ? setupReply() : reply({ error: "儲存活動失敗" }, 503);
    if (!result.data) return reply({ error: "找不到這個活動，請重新讀取" }, 404);
    // 指定商品福袋是虛擬活動商品：關閉庫存追蹤，避免庫存 0 卡住商品結帳。
    if (activity.designatedProductId) {
      const policy = await db.from("products").update({ tracks_inventory: false })
        .eq("organization_id", auth.orgId).eq("id", activity.designatedProductId);
      if (policy.error) console.error("[tickets] designated bag inventory policy update failed:", policy.error.code ?? "", policy.error.message ?? "");
    }
    return reply({ activity: activityFromRow(result.data) });
  }

  if (x.action === "saveAppearance") {
    const activityId = typeof x.activityId === "string" ? x.activityId : "";
    if (!uuidPattern.test(activityId)) return reply({ error: "請先選活動" }, 400);
    if (!x.appearance || typeof x.appearance !== "object" || Array.isArray(x.appearance))
      return reply({ error: "活動頁資料格式錯誤" }, 400);
    const found = await db
      .from("ticket_game_activities")
      .select("id,game_type,appearance,status,top_up_amount")
      .eq("organization_id", auth.orgId)
      .eq("id", activityId)
      .maybeSingle();
    if (found.error && isMissingAppearanceSetup(found.error))
      return reply({ setupRequired: true, appearanceSetupRequired: true, error: appearanceSetupMessage }, 409);
    if (found.error) return isMissingTable(found.error) ? setupReply() : reply({ error: "讀取活動失敗" }, 503);
    if (!found.data) return reply({ error: "找不到這個活動，請重新讀取" }, 404);
    // 遊戲樣式切換（活動頁面設計）：只改 game_type，不動獎品池、儲值級距與已發未抽資格。
    // 儲值活動也可切換，購買後用選定遊戲抽獎；直接發送維持原玩法。
    // 沒帶 gameType 就維持原本遊戲。
    const currentGameType = found.data.game_type as TicketGameType;
    const nextGameType = (x.gameType ?? currentGameType) as TicketGameType;
    if (nextGameType !== currentGameType) {
      const switchError = validateGameTypeSwitch(currentGameType, x.gameType);
      if (switchError) return reply({ error: switchError }, 400);
    }
    // 部分更新：沒帶的欄位保留既有活動頁設定，不覆寫。
    // 外觀以切換後的新遊戲正規化：舊預設按鈕文字自動換新遊戲的。
    const merged = mergeAppearance(
      found.data.appearance ?? null,
      x.appearance,
      nextGameType,
    );
    const appearanceError = validateAppearance(merged);
    if (appearanceError) return reply({ error: appearanceError }, 400);
    const appearance = normalizeAppearance(merged, nextGameType);
    // coverPath／backgroundPath／gameBackgroundPath／wheelBackgroundPath 只能是自己店上傳的圖，避免存進別店 storage 路徑。
    if (appearance.coverPath && !appearance.coverPath.startsWith(`${auth.orgId}/appearance/`))
      return reply({ error: "封面圖片路徑錯誤，請重新上傳" }, 400);
    if (
      appearance.backgroundPath &&
      !appearance.backgroundPath.startsWith(`${auth.orgId}/appearance/`)
    )
      return reply({ error: "全頁背景圖路徑錯誤，請重新上傳" }, 400);
    if (
      appearance.gameBackgroundPath &&
      !appearance.gameBackgroundPath.startsWith(`${auth.orgId}/appearance/`)
    )
      return reply({ error: "遊戲區背景圖路徑錯誤，請重新上傳" }, 400);
    if (
      appearance.wheelBackgroundPath &&
      !appearance.wheelBackgroundPath.startsWith(`${auth.orgId}/appearance/`)
    )
      return reply({ error: "輪盤背景圖路徑錯誤，請重新上傳" }, 400);
    // game_type 與 appearance 同一列一次更新（原子）：客人不會看到一半新一半舊。
    // 附帶原本 game_type 條件，兩人同時切換時後存的會失敗並提示重新讀取，不互相覆蓋。
    // 已發未抽資格不動：客人改用新遊戲抽同一獎品池，防重抽沿用資格原子 claim。
    const result = await db
      .from("ticket_game_activities")
      .update({
        appearance,
        game_type: nextGameType,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", auth.orgId)
      .eq("id", activityId)
      .eq("game_type", currentGameType)
      .select("*")
      .maybeSingle();
    if (result.error && isMissingAppearanceSetup(result.error))
      return reply({ setupRequired: true, appearanceSetupRequired: true, error: appearanceSetupMessage }, 409);
    if (result.error) return isMissingTable(result.error) ? setupReply() : reply({ error: "儲存活動頁失敗" }, 503);
    if (!result.data)
      return reply({ error: "活動剛被其他人改過，請重新讀取再儲存" }, 409);
    return reply({ activity: activityFromRow(result.data) });
  }

  if (x.action === "saveListCarousel") {
    // 權限：DESIGN_ROLES（OWNER/MANAGER），actionRoles 預設即是；只寫自己組織那一列。
    const carouselError = validateListCarousel(x.listCarousel);
    if (carouselError) return reply({ error: carouselError }, 400);
    const listCarousel = normalizeListCarousel(x.listCarousel);
    // imagePath 只能是自己店上傳的圖，避免存進別店 storage 路徑。
    if (listCarousel.slides.some(
      (slide) => slide.imagePath && !slide.imagePath.startsWith(`${auth.orgId}/appearance/`),
    ))
      return reply({ error: "輪播圖圖片路徑錯誤，請重新上傳" }, 400);
    // 連結活動必須是自己組織的活動，避免連到別店活動。
    const linkedIds = [...new Set(
      listCarousel.slides.map((slide) => slide.activityId).filter(Boolean),
    )] as string[];
    if (linkedIds.length) {
      const linked = await db.from("ticket_game_activities").select("id")
        .eq("organization_id", auth.orgId).in("id", linkedIds).limit(linkedIds.length);
      if (linked.error) return reply({ error: "讀取活動失敗" }, 503);
      if ((linked.data ?? []).length !== linkedIds.length)
        return reply({ error: "連結活動不存在，請重新選" }, 400);
    }
    const result = await db.from("organizations")
      .update({ activity_list_carousel: listCarousel })
      .eq("id", auth.orgId)
      .select("activity_list_carousel")
      .maybeSingle();
    if (result.error && isMissingListCarouselSetup(result.error))
      return reply(
        { setupRequired: true, listCarouselSetupRequired: true, error: listCarouselSetupMessage },
        409,
      );
    if (result.error) return reply({ error: "儲存列表輪播圖失敗" }, 503);
    if (!result.data) return reply({ error: "找不到店家資料，請重新讀取" }, 404);
    return reply({ listCarousel: normalizeListCarousel(result.data.activity_list_carousel) });
  }

  if (x.action === "draw") {
    const activityId = typeof x.activityId === "string" ? x.activityId : "";
    const memberKey = typeof x.memberKey === "string" ? x.memberKey.trim() : "";
    const paymentReference =
      typeof x.paymentReference === "string" ? x.paymentReference.trim() : "";
    if (!uuidPattern.test(activityId) || !memberKey || memberKey.length > 120) {
      return reply({ error: "請填會員姓名或電話" }, 400);
    }
    if (x.paymentConfirmed !== true || !paymentReference || paymentReference.length > 120) {
      return reply(
        { error: "抽獎前請先確認客人已付款，並填收據編號或付款備註" },
        400,
      );
    }
    const found = await db
      .from("ticket_game_activities")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", activityId)
      .maybeSingle();
    if (found.error) return isMissingTable(found.error) ? setupReply() : reply({ error: "讀取活動失敗" }, 503);
    if (!found.data) return reply({ error: "找不到這個活動" }, 404);
    const activity = activityFromRow(found.data);
    if (activity.gameType === "direct") {
      return reply({ error: "這是直接發送活動，請用直接發送，不要抽獎" }, 409);
    }
    if (activity.drawMode === "member" && activity.designatedProductId) {
      return reply({ error: "這是會員站抽獎：客人買福袋後到會員站自己抽，店家不用代抽。" }, 409);
    }
    if (activity.topUpAmount) {
      return reply(
        { error: "儲值活動請到儲值管理購買：會員站抽的發資格給客人自己抽，店家自動抽的購買完成馬上抽。" },
        409,
      );
    }
    if (activity.status !== "active") return reply({ error: "活動還沒開始，請先儲存並開始活動" }, 409);
    const today = new Date().toISOString().slice(0, 10);
    if ((activity.startsOn && today < activity.startsOn) || (activity.endsOn && today > activity.endsOn)) {
      return reply({ error: "現在不在活動時間內" }, 409);
    }
    const duplicate = await db
      .from("ticket_wallet_entries")
      .select("id,ticket_definition_id,issued_by")
      .eq("organization_id", auth.orgId)
      .eq("activity_id", activityId)
      .eq("payment_reference", paymentReference)
      .limit(10);
    if (duplicate.error) return reply({ error: "抽獎失敗，請稍後再試" }, 503);
    if (duplicate.data?.length) {
      // 好運環遊特殊格冪等回復：同一筆付款重送（例如網路中斷後重按）
      // 不重抽、不重發，回傳已發結果與 x2 倍數，畫面可直接顯示。
      const fortuneTag = duplicate.data
        .map((row) => parseFortuneIssuedBy(row.issued_by))
        .find(Boolean);
      if (activity.gameType === "fortune_board" && fortuneTag) {
        const existingTicketRow = await db
          .from("ticket_definitions")
          .select("*")
          .eq("organization_id", auth.orgId)
          .eq("id", duplicate.data[0].ticket_definition_id)
          .maybeSingle();
        if (!existingTicketRow.error && existingTicketRow.data) {
          return reply({
            alreadyDrawn: true,
            ticket: ticketFromRow(existingTicketRow.data),
            walletEntry: duplicate.data[0],
            walletEntries: duplicate.data,
            multiplier: fortuneTag.multiplier,
            journey: null,
            fortunePosition: fortuneTag.finalTileIndex,
            gameType: activity.gameType,
          });
        }
      }
      return reply({ error: "這筆付款已經抽過獎了，不能重複抽" }, 409);
    }
    const issued = await db
      .from("ticket_wallet_entries")
      .select("ticket_definition_id")
      .eq("organization_id", auth.orgId)
      .eq("activity_id", activityId)
      .limit(10000);
    if (issued.error) return reply({ error: "抽獎失敗，請稍後再試" }, 503);
    const counts: Record<string, number> = {};
    for (const row of issued.data ?? []) {
      counts[row.ticket_definition_id] = (counts[row.ticket_definition_id] ?? 0) + 1;
    }
    const prize = pickTicketPrize(activity.prizes, counts, Math.random());
    if (!prize) return reply({ error: "獎品票已經發完，活動先暫停" }, 409);
    const ticketRow = await db
      .from("ticket_definitions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", prize.ticketId)
      .maybeSingle();
    if (ticketRow.error || !ticketRow.data) return reply({ error: "找不到獎品票" }, 503);
    const ticket = ticketFromRow(ticketRow.data);
    if (ticket.kind === "stored_value" && activity.topUpAmount) {
      return reply(
        { error: "儲值票請到儲值管理 → 新增儲值 → 儲值票購買抽獎" },
        409,
      );
    }
    // 好運環遊特殊格：獎品已依權重／庫存抽好，伺服器再規劃 journey
    // 決定特殊格連鎖與獎勵 x2。x2 只在特殊格開啟、非儲值活動、且
    // 該獎品庫存至少剩 2 張時才可能觸發；發兩份同一個資格的票券。
    let journey: FortuneJourney | null = null;
    let multiplier: 1 | 2 = 1;
    const specials = activity.appearance?.gameStyle.fortuneSpecials;
    if (activity.gameType === "fortune_board" && specials?.enabled) {
      const definitionRows = await db
        .from("ticket_definitions")
        .select("id,name")
        .eq("organization_id", auth.orgId)
        .in("id", activity.prizes.map((item) => item.ticketId));
      if (definitionRows.error) return reply({ error: "抽獎失敗，請稍後再試" }, 503);
      const nameById = new Map(
        (definitionRows.data ?? []).map((row) => [String(row.id), String(row.name ?? "")]),
      );
      const tiles = assignFortuneTiles(
        activity.prizes.map((item) => ({
          name: nameById.get(item.ticketId) ?? "",
          weight: item.weight,
        })),
      );
      const prizeIndex = activity.prizes.findIndex((item) => item.ticketId === prize.ticketId);
      const remainingStock = prize.stock - (counts[prize.ticketId] ?? 0);
      const fromIndex =
        typeof x.fromIndex === "number" && Number.isInteger(x.fromIndex) &&
        x.fromIndex >= 0 && x.fromIndex < 20
          ? x.fromIndex
          : 0;
      journey = planFortuneJourney({
        tiles,
        prizeIndex,
        fromIndex,
        specials,
        random: Math.random(),
        allowDouble: !activity.topUpAmount && remainingStock >= 2,
      });
      multiplier = journey.multiplier;
    }
    const issuedBy = journey
      ? fortuneIssuedBy(auth.actor, journey)
      : auth.actor;
    const walletValues = Array.from({ length: multiplier }, () => ({
      organization_id: auth.orgId,
      member_key: memberKey,
      ticket_definition_id: ticket.id,
      activity_id: activityId,
      status: "available",
      remaining_uses: ticket.usageLimit,
      remaining_balance: ticket.kind === "stored_value" ? activity.topUpAmount : null,
      payment_reference: paymentReference,
      issued_by: issuedBy,
    }));
    const inserted = await insertWalletEntries(db, walletValues);
    if (inserted.error || !inserted.data?.length)
      return reply({ error: "發票到會員票券包失敗" }, 503);
    return reply({
      alreadyDrawn: false,
      ticket,
      walletEntry: inserted.data[0],
      walletEntries: inserted.data,
      multiplier,
      journey,
      fortunePosition: journey?.finalTileIndex ?? null,
      gameType: activity.gameType,
    });
  }

  if (x.action === "directSend") {
    const activityId = typeof x.activityId === "string" ? x.activityId : "";
    const ticketId = typeof x.ticketId === "string" ? x.ticketId : "";
    const memberKey = typeof x.memberKey === "string" ? x.memberKey.trim() : "";
    const sendReference =
      typeof x.sendReference === "string" ? x.sendReference.trim() : "";
    if (!uuidPattern.test(activityId) || !uuidPattern.test(ticketId)) {
      return reply({ error: "請選活動和要發送的票券" }, 400);
    }
    if (!memberKey || memberKey.length > 120) {
      return reply({ error: "請填會員姓名或電話" }, 400);
    }
    if (x.confirmed !== true || !sendReference || sendReference.length > 100) {
      return reply({ error: "發送前請先確認會員和票券都正確" }, 400);
    }
    const paymentReference = `direct:${sendReference}`;
    const found = await db
      .from("ticket_game_activities")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", activityId)
      .maybeSingle();
    if (found.error) return isMissingTable(found.error) ? setupReply() : reply({ error: "讀取活動失敗" }, 503);
    if (!found.data) return reply({ error: "找不到這個活動" }, 404);
    const activity = activityFromRow(found.data);
    if (activity.gameType !== "direct") {
      return reply({ error: "這不是直接發送活動，請用活動的玩法發票" }, 409);
    }
    if (activity.status !== "active") return reply({ error: "活動還沒開始，請先儲存並開始活動" }, 409);
    const today = new Date().toISOString().slice(0, 10);
    if ((activity.startsOn && today < activity.startsOn) || (activity.endsOn && today > activity.endsOn)) {
      return reply({ error: "現在不在活動時間內" }, 409);
    }
    const prize = activity.prizes.find((item) => item.ticketId === ticketId);
    if (!prize) return reply({ error: "這張票不在這個活動的可發送清單，請重新選擇" }, 400);
    const duplicate = await db
      .from("ticket_wallet_entries")
      .select("id")
      .eq("organization_id", auth.orgId)
      .eq("activity_id", activityId)
      .eq("payment_reference", paymentReference)
      .limit(1);
    if (duplicate.error) return reply({ error: "發送失敗，請稍後再試" }, 503);
    if (duplicate.data?.length) {
      return reply({ error: "這張票已經發送過了，不會重複發" }, 409);
    }
    const issued = await db
      .from("ticket_wallet_entries")
      .select("id")
      .eq("organization_id", auth.orgId)
      .eq("activity_id", activityId)
      .eq("ticket_definition_id", ticketId)
      .limit(10000);
    if (issued.error) return reply({ error: "發送失敗，請稍後再試" }, 503);
    if ((issued.data ?? []).length >= prize.stock) {
      return reply({ error: "這張票在這個活動已經發完" }, 409);
    }
    const ticketRow = await db
      .from("ticket_definitions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", ticketId)
      .maybeSingle();
    if (ticketRow.error || !ticketRow.data) return reply({ error: "找不到這張票" }, 503);
    const ticket = ticketFromRow(ticketRow.data);
    if (ticket.kind === "stored_value" && activity.topUpAmount) {
      return reply(
        { error: "儲值票請到儲值管理 → 新增儲值 → 儲值票購買抽獎" },
        409,
      );
    }
    const inserted = await insertWalletEntry(db, {
      organization_id: auth.orgId,
      member_key: memberKey,
      ticket_definition_id: ticket.id,
      activity_id: activityId,
      status: "available",
      remaining_uses: ticket.usageLimit,
      remaining_balance: ticket.kind === "stored_value" ? activity.topUpAmount : null,
      payment_reference: paymentReference,
      issued_by: auth.actor,
    });
    if (inserted.error) return reply({ error: "發票到會員票券包失敗" }, 503);
    return reply({ ticket, walletEntry: inserted.data, gameType: activity.gameType });
  }

  if (x.action === "applyExamples") {
    const set = ticketTemplateSets.find((item) => item.id === x.setId);
    if (!set) return reply({ error: "請選擇要套用的範例" }, 400);
    const existingTickets = await db
      .from("ticket_definitions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .limit(500);
    if (existingTickets.error)
      return isMissingTable(existingTickets.error)
        ? setupReply()
        : reply({ error: "讀取票券庫失敗" }, 503);
    const byName = new Map(
      (existingTickets.data ?? []).map((row) => [`${row.kind}:${row.name}`, row.id as string]),
    );
    const existingByKey = new Map(
      (existingTickets.data ?? []).map((row) => [`${row.kind}:${row.name}`, row]),
    );
    let createdTickets = 0;
    let updatedTickets = 0;
    for (const template of set.tickets) {
      const key = `${template.kind}:${template.name}`;
      const existing = existingByKey.get(key);
      if (existing) {
        // 重新套用範例時，同步範例的堂數／次數上限與「最多可以買幾堂」
        // （例如課程券一張一堂、最多買 20 堂）；不覆寫店家改過的價格、庫存，
        // 也不影響已發出票券的剩餘堂數。購買堂數 SQL 未執行時只同步 usage_limit。
        const hasMaxColumn = "max_purchase_quantity" in existing;
        const nextValues: Record<string, unknown> = {
          usage_limit: template.usageLimit,
          updated_at: new Date().toISOString(),
        };
        if (hasMaxColumn) nextValues.max_purchase_quantity = template.maxPurchaseQuantity ?? null;
        if (
          (existing.usage_limit ?? null) !== template.usageLimit ||
          (hasMaxColumn &&
            (existing.max_purchase_quantity ?? null) !== (template.maxPurchaseQuantity ?? null))
        ) {
          const updated = await db
            .from("ticket_definitions")
            .update(nextValues)
            .eq("organization_id", auth.orgId)
            .eq("id", existing.id);
          if (updated.error) return reply({ error: "更新範例票券失敗" }, 503);
          updatedTickets += 1;
        }
        continue;
      }
      let inserted = await db
        .from("ticket_definitions")
        .insert({
          organization_id: auth.orgId,
          kind: template.kind,
          name: template.name,
          pay_rate: template.payRate,
          session_price: template.sessionPrice,
          applies_to: template.appliesTo,
          usage_limit: template.usageLimit,
          max_purchase_quantity: template.maxPurchaseQuantity ?? null,
          expires_on: template.expiresOn,
          stock: template.stock,
          created_by: auth.actor,
          updated_at: new Date().toISOString(),
        })
        .select("id")
        .single();
      if (inserted.error && isMissingPurchaseSetup(inserted.error)) {
        inserted = await db
          .from("ticket_definitions")
          .insert({
            organization_id: auth.orgId,
            kind: template.kind,
            name: template.name,
            pay_rate: template.payRate,
            session_price: template.sessionPrice,
            applies_to: template.appliesTo,
            usage_limit: template.usageLimit,
            expires_on: template.expiresOn,
            stock: template.stock,
            created_by: auth.actor,
            updated_at: new Date().toISOString(),
          })
          .select("id")
          .single();
      }
      if (inserted.error) return reply({ error: "建立範例票券失敗" }, 503);
      byName.set(key, inserted.data.id as string);
      createdTickets += 1;
    }
    const existingActivities = await db
      .from("ticket_game_activities")
      .select("id,name")
      .eq("organization_id", auth.orgId)
      .limit(200);
    if (existingActivities.error) return reply({ error: "讀取活動失敗" }, 503);
    const activityNames = new Set((existingActivities.data ?? []).map((row) => row.name));
    let createdActivities = 0;
    for (const template of set.activities) {
      if (activityNames.has(template.name)) continue;
      const prizes = template.prizes.map((prize) => {
        const ticket = set.tickets.find((item) => item.name === prize.ticketName);
        return {
          ticketId: byName.get(`${ticket?.kind}:${prize.ticketName}`) ?? "",
          weight: prize.weight,
          stock: prize.stock,
        };
      });
      if (prizes.some((prize) => !uuidPattern.test(prize.ticketId)))
        return reply({ error: "範例票券對應失敗，請重新套用" }, 503);
      const inserted = await db.from("ticket_game_activities").insert({
        organization_id: auth.orgId,
        name: template.name,
        game_type: template.gameType,
        status: "draft",
        participation: template.participation,
        bag_price: template.bagPrice,
        top_up_amount: template.topUpAmount,
        starts_on: null,
        ends_on: null,
        prizes,
        created_by: auth.actor,
        updated_at: new Date().toISOString(),
      });
      if (inserted.error) return reply({ error: "建立範例活動失敗" }, 503);
      createdActivities += 1;
    }
    return reply({
      createdTickets,
      updatedTickets,
      createdActivities,
      message: `已套用「${set.title}」：新增 ${createdTickets} 張票、更新 ${updatedTickets} 張票的堂數／次數上限與最多可以買幾堂、${createdActivities} 個活動草稿。價格與庫存沒有被覆寫。請檢查數字後，在活動遊戲設計區按儲存並開始活動；不會自動開始販售。已發出的票券剩餘堂數不會改變。課程票最多可以買 20 堂要先執行「課程票購買堂數」SQL 才會存進雲端；還沒執行時畫面先以預設 20 堂顯示。`,
    });
  }

  if (x.action === "listRedemptions") {
    const rows = await db
      .from("ticket_redemptions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (rows.error) {
      return isMissingRedemptionSetup(rows.error)
        ? reply({ setupRequired: true, message: redemptionSetupMessage, redemptions: [] })
        : reply({ error: "讀取票券紀錄失敗" }, 503);
    }
    const redemptionRows = rows.data ?? [];
    const walletIds = [...new Set(redemptionRows.map((row) => row.wallet_entry_id))];
    const walletRows = walletIds.length
      ? await db
          .from("ticket_wallet_entries")
          .select("id,ticket_definition_id")
          .eq("organization_id", auth.orgId)
          .in("id", walletIds)
      : { data: [] as { id: string; ticket_definition_id: string }[] };
    const definitionIds = [
      ...new Set((walletRows.data ?? []).map((row) => row.ticket_definition_id)),
    ];
    const definitionRows = definitionIds.length
      ? await db
          .from("ticket_definitions")
          .select("id,name")
          .eq("organization_id", auth.orgId)
          .in("id", definitionIds)
      : { data: [] as { id: string; name: string }[] };
    const definitionName = new Map(
      (definitionRows.data ?? []).map((row) => [row.id, row.name]),
    );
    const walletDefinition = new Map(
      (walletRows.data ?? []).map((row) => [row.id, row.ticket_definition_id]),
    );
    const purchaseRows = await db
      .from("ticket_stored_value_purchases")
      .select("*")
      .eq("organization_id", auth.orgId)
      .order("created_at", { ascending: false })
      .limit(50);
    const storedSetupRequired = isMissingStoredValueSetup(purchaseRows.error);
    const purchases = storedSetupRequired ? [] : (purchaseRows.data ?? []);
    const purchaseWalletIds = [
      ...new Set(purchases.map((row) => row.wallet_entry_id).filter(Boolean)),
    ];
    const purchaseWallets = purchaseWalletIds.length
      ? await db
          .from("ticket_wallet_entries")
          .select("id,remaining_balance,status")
          .eq("organization_id", auth.orgId)
          .in("id", purchaseWalletIds)
      : { data: [] as { id: string; remaining_balance: number | null; status: string }[] };
    const walletBalance = new Map(
      (purchaseWallets.data ?? []).map((row) => [row.id, row]),
    );
    const drawRows = await db.from("ticket_wallet_entries").select("*")
      .eq("organization_id", auth.orgId).like("payment_reference", "bag:%")
      .order("created_at", { ascending: false }).limit(50);
    const drawDefinitionIds = [...new Set((drawRows.data ?? []).map((row) => row.ticket_definition_id))];
    const drawDefinitions = drawDefinitionIds.length
      ? await db.from("ticket_definitions").select("id,name").eq("organization_id", auth.orgId).in("id", drawDefinitionIds)
      : { data: [] as { id: string; name: string }[] };
    const drawName = new Map((drawDefinitions.data ?? []).map((row) => [row.id, row.name]));
    const qualificationRows = await db.from("ticket_draw_qualifications").select("*")
      .eq("organization_id", auth.orgId).order("created_at", { ascending: false }).limit(50);
    const qualificationSetupRequired = Boolean(qualificationRows.error);
    const qualificationActivityIds = [...new Set((qualificationRows.data ?? []).map((row) => row.activity_id))];
    const qualificationActivities = qualificationActivityIds.length
      ? await db.from("ticket_game_activities").select("id,name").eq("organization_id", auth.orgId).in("id", qualificationActivityIds)
      : { data: [] as { id: string; name: string }[] };
    const qualificationActivityName = new Map((qualificationActivities.data ?? []).map((row) => [row.id, row.name]));
    return reply({
      qualificationSetupRequired,
      qualificationSetupMessage: qualificationSetupRequired
        ? "SQL 未執行：會員站抽獎資格-2026-12-12.sql（Finance），抽獎資格紀錄還不能顯示。"
        : "",
      qualifications: (qualificationRows.data ?? []).map((row) => ({
        id: row.id,
        activity_name: qualificationActivityName.get(row.activity_id) ?? null,
        member_name: row.member_name ?? null,
        member_phone: row.member_phone ?? null,
        source_receipt_number: row.source_receipt_number,
        qualification_index: row.qualification_index,
        status: row.status,
        won_ticket_name: row.won_ticket_name ?? null,
        created_at: row.created_at,
        drawn_at: row.drawn_at ?? null,
        cancelled_at: row.cancelled_at ?? null,
      })),
      setupRequired: false,
      draws: (drawRows.data ?? []).map((row) => ({
        id: row.id, member_key: row.member_key, ticket_name: drawName.get(row.ticket_definition_id) ?? null,
        payment_reference: row.payment_reference, status: row.status, created_at: row.created_at,
      })),
      storedSetupRequired,
      storedSetupMessage: storedSetupRequired ? storedValueSetupMessage : "",
      purchases: purchases.map((row) => ({
        ...row,
        // 待抽購買還沒有票：餘額顯示購買快照的儲值金額（抽中後全額綁票）。
        remaining_balance: row.wallet_entry_id
          ? walletBalance.get(row.wallet_entry_id)?.remaining_balance ?? null
          : row.status === "pending_draw"
            ? row.top_up_amount
            : null,
        wallet_status: row.wallet_entry_id
          ? walletBalance.get(row.wallet_entry_id)?.status ?? null
          : null,
      })),
      redemptions: redemptionRows.map((row) => ({
        ...row,
        ticket_name: definitionName.get(walletDefinition.get(row.wallet_entry_id) ?? "") ?? null,
      })),
    });
  }

  if (x.action === "redeem") {
    const walletEntryId = typeof x.walletEntryId === "string" ? x.walletEntryId : "";
    let memberKey = typeof x.memberKey === "string" ? x.memberKey.trim() : "";
    const redeemCustomerId = typeof x.customerId === "string" ? x.customerId.trim() : "";
    const checkoutReference =
      typeof x.checkoutReference === "string" ? x.checkoutReference.trim() : "";
    if (!uuidPattern.test(walletEntryId) || (!memberKey && !redeemCustomerId) || memberKey.length > 120)
      return reply({ error: "請填會員姓名或電話，並選一張票" }, 400);
    if (!checkoutReference || checkoutReference.length > 120)
      return reply({ error: "請填收據編號或結帳備註，避免重複核銷" }, 400);
    if (x.paymentConfirmed !== true)
      return reply({ error: "核銷前請確認客人已依折扣後金額付款" }, 400);
    const lines = validateRedemptionLines(x.lines);
    if (typeof lines === "string") return reply({ error: lines }, 400);

    const existing = await db
      .from("ticket_redemptions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("checkout_reference", checkoutReference)
      .maybeSingle();
    if (existing.error) {
      return isMissingRedemptionSetup(existing.error)
        ? reply({ setupRequired: true, error: redemptionSetupMessage }, 409)
        : reply({ error: "核銷失敗，請稍後再試" }, 503);
    }
    if (existing.data) {
      return reply({
        alreadyRedeemed: true,
        redemption: existing.data,
        message: "這筆結帳已經核銷過了，不會重複扣票。",
      });
    }

    const wallet = await db
      .from("ticket_wallet_entries")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", walletEntryId)
      .maybeSingle();
    if (wallet.error || !wallet.data) return reply({ error: "找不到這張會員票券" }, 404);
    if (redeemCustomerId) {
      const redeemPhone = typeof x.memberPhone === "string" ? x.memberPhone.trim() : "";
      const redeemName = typeof x.memberName === "string" ? x.memberName.trim() : "";
      const { keys } = await memberKeysForCustomer(db, auth.orgId, redeemCustomerId, {
        phone: redeemPhone,
        name: redeemName,
      }, auth);
      if (!memberKeyMatches(keys, wallet.data.member_key))
        return reply({ error: "這張票不是這位會員的，不能使用。請確認結帳會員電話和發券時填的電話相同。" }, 403);
      memberKey = wallet.data.member_key;
    } else if (!memberKeyMatches([memberKey], wallet.data.member_key)) {
      return reply({ error: "這張票不是這位會員的，不能使用" }, 403);
    }
    if (wallet.data.status !== "available")
      return reply({ error: "這張票目前不能使用（已用完、已退回或已到期）" }, 409);
    const ticketRow = await db
      .from("ticket_definitions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", wallet.data.ticket_definition_id)
      .maybeSingle();
    if (ticketRow.error || !ticketRow.data) return reply({ error: "找不到票券內容" }, 503);
    const ticket = ticketFromRow(ticketRow.data);
    const quote = quoteTicketRedemption({
      ticket,
      remainingUses: wallet.data.remaining_uses,
      remainingBalance: wallet.data.remaining_balance ?? null,
      lines,
      today: new Date().toISOString().slice(0, 10),
    });
    if (typeof quote === "string") return reply({ error: quote }, 400);

    const redemptionValues: Record<string, unknown> = {
      organization_id: auth.orgId,
      wallet_entry_id: walletEntryId,
      member_key: memberKey,
      checkout_reference: checkoutReference,
      kind: ticket.kind,
      lines: quote.lines,
      original_total: quote.originalTotal,
      discount_total: quote.discountTotal,
      payable_total: quote.payableTotal,
      uses_consumed: quote.usesConsumed,
      balance_consumed: quote.balanceConsumed,
      balance_after: quote.remainingBalanceAfter,
      status: "redeemed",
      created_by: auth.actor,
    };
    let inserted = await db
      .from("ticket_redemptions")
      .insert(redemptionValues)
      .select("*")
      .single();
    if (inserted.error && isMissingStoredValueSetup(inserted.error)) {
      // 儲值票 SQL 未執行時不擋既有核銷，只是不記扣後餘額。
      const { balance_after: _ignored, ...rest } = redemptionValues;
      inserted = await db.from("ticket_redemptions").insert(rest).select("*").single();
    }
    if (inserted.error) {
      return isMissingRedemptionSetup(inserted.error)
        ? reply({ setupRequired: true, error: redemptionSetupMessage }, 409)
        : reply({ error: "核銷失敗，不會扣票，請稍後再試" }, 503);
    }

    const exhausted =
      (quote.remainingUsesAfter != null && quote.remainingUsesAfter <= 0) ||
      (quote.remainingBalanceAfter != null && quote.remainingBalanceAfter <= 0);
    const walletValues: Record<string, unknown> = {
      remaining_uses: quote.remainingUsesAfter,
      status: exhausted ? "used" : "available",
      used_at: new Date().toISOString(),
    };
    if (quote.remainingBalanceAfter != null)
      walletValues.remaining_balance = quote.remainingBalanceAfter;
    let walletUpdate = db
      .from("ticket_wallet_entries")
      .update(walletValues)
      .eq("organization_id", auth.orgId)
      .eq("id", walletEntryId)
      .eq("status", "available");
    walletUpdate =
      wallet.data.remaining_uses == null
        ? walletUpdate.is("remaining_uses", null)
        : walletUpdate.eq("remaining_uses", wallet.data.remaining_uses);
    if (wallet.data.remaining_balance != null)
      walletUpdate = walletUpdate.eq("remaining_balance", wallet.data.remaining_balance);
    const updated = await walletUpdate.select("id").maybeSingle();
    if (updated.error || !updated.data) {
      await db
        .from("ticket_redemptions")
        .update({ status: "returned", returned_by: auth.actor, returned_at: new Date().toISOString() })
        .eq("organization_id", auth.orgId)
        .eq("id", inserted.data.id);
      return reply({ error: "這張票剛被使用或狀態改變，本次沒有扣票，請重新讀取" }, 409);
    }
    return reply({ redemption: inserted.data, quote, ticket });
  }


  if (x.action === "purchaseCourseSessions") {
    const walletEntryId = typeof x.walletEntryId === "string" ? x.walletEntryId : "";
    const purchaseCustomerId = typeof x.customerId === "string" ? x.customerId.trim() : "";
    let memberKey = typeof x.memberKey === "string" ? x.memberKey.trim() : "";
    const quantity = Number(x.quantity);
    const checkoutReference =
      typeof x.checkoutReference === "string" ? x.checkoutReference.trim() : "";
    const paymentMethod = typeof x.paymentMethod === "string" ? x.paymentMethod : "";
    if (!uuidPattern.test(walletEntryId) || (!memberKey && !purchaseCustomerId) || memberKey.length > 120)
      return reply({ error: "請選會員和一張課程價格券" }, 400);
    if (!Number.isInteger(quantity) || quantity < 1)
      return reply({ error: "請選要買幾堂（至少 1 堂）" }, 400);
    if (!checkoutReference || checkoutReference.length > 120)
      return reply({ error: "請填收據編號或付款編號，避免重複購買" }, 400);
    if (!["CASH", "CARD", "TRANSFER", "OTHER"].includes(paymentMethod))
      return reply({ error: "請選付款方式" }, 400);
    if (x.paymentConfirmed !== true)
      return reply({ error: "購買前請確認客人已付款" }, 400);

    const wallet = await db
      .from("ticket_wallet_entries")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", walletEntryId)
      .maybeSingle();
    if (wallet.error || !wallet.data) return reply({ error: "找不到這張會員票券" }, 404);
    let financeCustomerId: string | null = null;
    if (purchaseCustomerId) {
      const phone = typeof x.memberPhone === "string" ? x.memberPhone.trim() : "";
      const name = typeof x.memberName === "string" ? x.memberName.trim() : "";
      const { keys, customerId: resolvedCustomerId } = await memberKeysForCustomer(db, auth.orgId, purchaseCustomerId, { phone, name }, auth);
      financeCustomerId = resolvedCustomerId;
      if (!memberKeyMatches(keys, wallet.data.member_key))
        return reply({ error: "這張票不是這位會員的，不能使用。請確認結帳會員電話和發券時填的電話相同。" }, 403);
      memberKey = wallet.data.member_key;
    } else if (!memberKeyMatches([memberKey], wallet.data.member_key)) {
      return reply({ error: "這張票不是這位會員的，不能使用" }, 403);
    }
    if (wallet.data.status !== "available" || (wallet.data.remaining_uses != null && wallet.data.remaining_uses < 1))
      return reply({ error: "這張票目前不能使用（已用完、已退回或已到期）" }, 409);
    const ticketRow = await db
      .from("ticket_definitions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", wallet.data.ticket_definition_id)
      .maybeSingle();
    if (ticketRow.error || !ticketRow.data) return reply({ error: "找不到票券內容" }, 503);
    const ticket = ticketFromRow(ticketRow.data);
    const quote = quoteCourseTicketPurchase({
      ticket,
      quantity,
      today: new Date().toISOString().slice(0, 10),
    });
    if (typeof quote === "string") return reply({ error: quote }, 400);

    if (!financeCustomerId)
      return reply({ setupRequired: true, error: "找不到這位會員的財務資料，買堂數金額無法寫入收款紀錄，本次沒有購買、沒有扣票。先不要收款，請確認會員電話後再試。" }, 409);
    const purchased = await db.rpc("ticket_course_purchase_v2", {
      p_org: auth.orgId,
      p_wallet_entry: walletEntryId,
      p_member_key: memberKey,
      p_quantity: quantity,
      p_checkout_reference: checkoutReference,
      p_payment_method: paymentMethod,
      p_actor: auth.actor,
      p_customer: financeCustomerId,
    });
    if (purchased.error) {
      if (isMissingPurchaseSetup(purchased.error))
        return reply({ setupRequired: true, error: purchaseSetupMessage }, 409);
      const msg = purchased.error.message ?? "";
      if (msg.includes("ticket_purchase_quantity_over_max"))
        return reply({ error: `這張票最多可以買 ${quote.maxPurchaseQuantity} 堂，請選 ${quote.maxPurchaseQuantity} 堂以內` }, 400);
      if (msg.includes("ticket_purchase_reference_used"))
        return reply({ error: "這個收據／付款編號已經用過了，請換一個編號，不要重複收款" }, 409);
      if (msg.includes("ticket_purchase_ticket_unavailable"))
        return reply({ error: "這張票剛被使用或狀態改變，本次沒有購買，請重新讀取" }, 409);
      if (msg.includes("ticket_purchase_member_mismatch"))
        return reply({ error: "這張票不是這位會員的，不能使用" }, 403);
      if (msg.includes("ticket_purchase_location_ambiguous"))
        return reply({ error: "這家店有多個門市，買堂數收款無法判斷門市，本次沒有購買、沒有扣票。先不要收款，請通知管理員。" }, 409);
      if (msg.includes("ticket_purchase_customer_not_found"))
        return reply({ error: "找不到這位會員的財務資料，本次沒有購買、沒有扣票。先不要收款。" }, 409);
      return reply({ error: "購買失敗，沒有扣票也沒有入帳，請稍後再試" }, 503);
    }
    return reply({
      purchase: purchased.data,
      ticket,
      quote,
      message: `已購買 ${quote.quantity} 堂，每堂 $${quote.unitPrice.toLocaleString()}，總額 $${quote.total.toLocaleString()}。抽到的票已用完，買到的 ${quote.quantity} 堂已放入會員票券包（已購買課程堂數），之後上課一堂扣一張、不用再付。收據／付款編號 ${checkoutReference}。`,
    });
  }

  if (x.action === "returnRedemption") {
    const redemptionId = typeof x.redemptionId === "string" ? x.redemptionId : "";
    if (!uuidPattern.test(redemptionId)) return reply({ error: "請選要退回的核銷紀錄" }, 400);
    if (x.confirmed !== true)
      return reply({ error: "退回前請確認這筆結帳已退款或作廢" }, 400);
    const found = await db
      .from("ticket_redemptions")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", redemptionId)
      .maybeSingle();
    if (found.error) {
      return isMissingRedemptionSetup(found.error)
        ? reply({ setupRequired: true, error: redemptionSetupMessage }, 409)
        : reply({ error: "讀取核銷紀錄失敗" }, 503);
    }
    if (!found.data) return reply({ error: "找不到這筆核銷紀錄" }, 404);
    if (found.data.status === "returned")
      return reply({ alreadyReturned: true, message: "這筆已經退回過了，不會重複加回。" });
    if (found.data.purchase_quantity != null) {
      const returnedPurchase = await db.rpc("ticket_course_purchase_return", {
        p_org: auth.orgId,
        p_redemption: redemptionId,
        p_actor: auth.actor,
      });
      if (returnedPurchase.error) {
        if (isMissingPurchaseSetup(returnedPurchase.error))
          return reply({ setupRequired: true, error: purchaseSetupMessage }, 409);
        if ((returnedPurchase.error.message ?? "").includes("ticket_purchase_credited_sessions_used"))
          return reply(
            {
              error:
                "買到的堂數已經有使用過，不能整筆退回購買。抽到的票和剩下的堂數都沒有動，請人工處理退款。",
            },
            409,
          );
        return reply({ error: "退回購買失敗，請稍後再試" }, 503);
      }
      return reply({
        returned: true,
        message: "購買已退回：抽到的票已退回客人，買到的未用堂數已收回。",
      });
    }
    const wallet = await db
      .from("ticket_wallet_entries")
      .select("*")
      .eq("organization_id", auth.orgId)
      .eq("id", found.data.wallet_entry_id)
      .maybeSingle();
    if (wallet.error || !wallet.data) return reply({ error: "找不到原會員票券" }, 404);
    const marked = await db
      .from("ticket_redemptions")
      .update({ status: "returned", returned_by: auth.actor, returned_at: new Date().toISOString() })
      .eq("organization_id", auth.orgId)
      .eq("id", redemptionId)
      .eq("status", "redeemed")
      .select("id")
      .maybeSingle();
    if (marked.error || !marked.data)
      return reply({ error: "這筆狀態剛改變，請重新讀取" }, 409);
    const walletValues: Record<string, unknown> = { status: "available", used_at: null };
    if (found.data.uses_consumed > 0 && wallet.data.remaining_uses != null)
      walletValues.remaining_uses = wallet.data.remaining_uses + found.data.uses_consumed;
    if (found.data.balance_consumed > 0)
      walletValues.remaining_balance =
        (wallet.data.remaining_balance ?? 0) + found.data.balance_consumed;
    const restored = await db
      .from("ticket_wallet_entries")
      .update(walletValues)
      .eq("organization_id", auth.orgId)
      .eq("id", wallet.data.id);
    if (restored.error) return reply({ error: "退回失敗，請稍後再試" }, 503);
    return reply({ returned: true, message: "票券已退回，堂數／次數／儲值金額已加回。" });
  }

  if (x.action === "listStoredValueTicketActivities") {
    const probe = await db
      .from("ticket_stored_value_purchases")
      .select("id")
      .eq("organization_id", auth.orgId)
      .limit(1);
    if (isMissingStoredValueSetup(probe.error)) {
      return reply({
        setupRequired: true,
        message: storedValueSetupMessage,
        activities: [],
      });
    }
    if (probe.error)
      return reply(
        {
          error: "讀取儲值票活動失敗：資料庫查詢失敗。先不要收款，請稍後重新讀取或通知店主。",
          code: "SV_ACTIVITY_DB_ERROR",
        },
        503,
      );
    // 會員站抽的儲值活動需要待抽購買欄位；SQL 未執行時只擋這類活動收款，
    // 店家自動抽照常。探測失敗不假裝可用（fail-closed）。
    const memberDrawProbe = await db
      .from("ticket_stored_value_purchases")
      .select("qualification_id")
      .eq("organization_id", auth.orgId)
      .limit(1);
    const memberDrawSetupRequired = isMissingStoredValueMemberDrawSetup(
      memberDrawProbe.error,
    );
    if (memberDrawProbe.error && !memberDrawSetupRequired)
      return reply(
        {
          error: "讀取儲值票活動失敗：資料庫查詢失敗。先不要收款，請稍後重新讀取或通知店主。",
          code: "SV_ACTIVITY_DB_ERROR",
        },
        503,
      );
    // 不只查進行中：級距空白時要分得出「尚未建立／尚未開始／已結束／獎品未設定」，
    // 不能讓員工只看到無法載入。級距一律來自活動 top_up_amount，不硬編碼金額。
    const found = await db
      .from("ticket_game_activities")
      .select("*")
      .eq("organization_id", auth.orgId)
      .not("top_up_amount", "is", null)
      .order("top_up_amount", { ascending: true })
      .limit(50);
    if (found.error) {
      if (
        isMissingTable(found.error) ||
        isMissingStoredValueSetup(found.error) ||
        /top_up_amount|bag_price|draw_mode/.test(found.error.message ?? "")
      ) {
        return reply({
          setupRequired: true,
          message: storedValueSetupMessage,
          activities: [],
        });
      }
      return reply(
        {
          error: "讀取儲值票活動失敗：資料庫查詢失敗。先不要收款，請稍後重新讀取或通知店主。",
          code: "SV_ACTIVITY_DB_ERROR",
        },
        503,
      );
    }
    const today = new Date().toISOString().slice(0, 10);
    const allStored = (found.data ?? [])
      .map((row) => activityFromRow(row))
      .filter(
        (activity) =>
          activity.topUpAmount != null &&
          activity.topUpAmount > 0 &&
          activity.bagPrice != null &&
          activity.bagPrice >= 0,
      );
    const candidates = allStored.filter(
      (activity) =>
        activity.status === "active" &&
        (!activity.startsOn || today >= activity.startsOn) &&
        (!activity.endsOn || today <= activity.endsOn) &&
        activity.prizes.length > 0,
    );
    const prizeIds = [
      ...new Set(candidates.flatMap((a) => a.prizes.map((prize) => prize.ticketId))),
    ];
    const definitions = prizeIds.length
      ? await db
          .from("ticket_definitions")
          .select("id,kind,pay_rate")
          .eq("organization_id", auth.orgId)
          .in("id", prizeIds)
      : { data: [] as { id: string; kind: string; pay_rate: number | null }[], error: null };
    if (definitions.error)
      return reply(
        {
          error: "讀取儲值票活動失敗：獎品資料查詢失敗。先不要收款，請稍後重新讀取或通知店主。",
          code: "SV_ACTIVITY_PRIZE_DB_ERROR",
        },
        503,
      );
    const storedIds = new Set(
      (definitions.data ?? [])
        .filter((row) => row.kind === "stored_value" && row.pay_rate != null)
        .map((row) => row.id),
    );
    const usable = candidates.filter((activity) =>
      activity.prizes.some((prize) => storedIds.has(prize.ticketId)),
    );
    let emptyReason = "";
    if (usable.length === 0) {
      const activeRows = allStored.filter((activity) => activity.status === "active");
      const futureStarts = activeRows
        .map((activity) => activity.startsOn)
        .filter((startsOn): startsOn is string => Boolean(startsOn && today < startsOn))
        .sort();
      if (allStored.length === 0) {
        emptyReason =
          "尚未建立儲值活動。請先到活動遊戲設計建立儲值活動並開始。先不要收款。";
      } else if (activeRows.length === 0) {
        emptyReason =
          "儲值活動尚未開始。請先到活動遊戲設計開始活動。先不要收款。";
      } else if (
        futureStarts.length > 0 &&
        activeRows.every(
          (activity) =>
            (activity.startsOn && today < activity.startsOn) ||
            (activity.endsOn && today > activity.endsOn),
        )
      ) {
        emptyReason = `儲值活動尚未開始（${futureStarts[0]} 開始）。先不要收款。`;
      } else if (
        activeRows.every((activity) => activity.endsOn && today > activity.endsOn)
      ) {
        emptyReason =
          "儲值活動已結束。請先到活動遊戲設計開始新的儲值活動。先不要收款。";
      } else {
        emptyReason =
          "儲值活動獎品未設定完成（需儲值票獎品）。請店主檢查活動設計。先不要收款。";
      }
    }
    return reply({
      setupRequired: false,
      emptyReason,
      activities: usable.map((activity) => ({
        id: activity.id,
        name: activity.name,
        gameType: activity.gameType,
        drawMode: activity.drawMode ?? "member",
        memberDrawSetupRequired:
          memberDrawSetupRequired &&
          activity.gameType !== "direct" &&
          (activity.drawMode ?? "member") === "member",
        memberDrawSetupMessage: storedValueMemberDrawSetupMessage,
        topUpAmount: activity.topUpAmount,
        bagPrice: activity.bagPrice,
        appearance: activity.appearance ?? null,
        totalAmount: (activity.topUpAmount ?? 0) + (activity.bagPrice ?? 0),
      })),
    });
  }

  if (x.action === "purchaseStoredValueTicket") {
    const activityId = typeof x.activityId === "string" ? x.activityId : "";
    const memberKey = typeof x.memberKey === "string" ? x.memberKey.trim() : "";
    const paymentReference =
      typeof x.paymentReference === "string" ? x.paymentReference.trim() : "";
    const paymentMethod = typeof x.paymentMethod === "string" ? x.paymentMethod : "";
    if (!uuidPattern.test(activityId)) return reply({ error: "請選儲值級距" }, 400);
    if (!memberKey || memberKey.length > 120)
      return reply({ error: "請選會員" }, 400);
    if (!paymentReference || paymentReference.length > 120)
      return reply({ error: "付款編號錯誤，勿收款" }, 400);
    if (!["CASH", "CREDIT_CARD", "BANK_TRANSFER", "OTHER"].includes(paymentMethod))
      return reply({ error: "請選付款方式" }, 400);
    if (x.paymentConfirmed !== true)
      return reply({ error: "請先確認已一次收款" }, 400);

    // 儲值購買依活動 draw_mode 分流（遊戲樣式讀活動目前的 game_type，不硬編碼）：
    // member=一次收款後發資格，客人到會員站用選定遊戲抽同一獎品池；
    // store／直接發送=店家購買完成馬上抽（原流程）。
    // 讀取與 RPC 之間若有人改了 draw_mode，RPC 會擋下並改走另一條，
    // 同一付款編號冪等，不會重複收款入帳或重複發資格。
    for (let attempt = 0; attempt < 2; attempt++) {
      const found = await db
        .from("ticket_game_activities")
        .select("*")
        .eq("organization_id", auth.orgId)
        .eq("id", activityId)
        .maybeSingle();
      if (found.error)
        return isMissingTable(found.error)
          ? setupReply()
          : reply({ error: "讀取活動失敗，勿收款" }, 503);
      if (!found.data) return reply({ error: "找不到這個活動，勿收款" }, 404);
      const activity = activityFromRow(found.data);
      if (!activity.topUpAmount)
        return reply({ error: "這不是儲值票活動" }, 400);
      const memberDraw =
        activity.gameType !== "direct" &&
        (activity.drawMode ?? "member") === "member";

      let purchased;
      if (memberDraw) {
        // 資格要發到會員站帳號：先用電話／會員 ID 對到 Finance customers。
        // 對不到就先擋下，不收款後才發現資格發不出去。
        const digits = memberKey.replace(/\D/g, "");
        const phoneVariants = [
          ...new Set(
            [
              memberKey,
              digits || null,
              digits.startsWith("886") ? `0${digits.slice(3)}` : null,
              digits.startsWith("09") ? `+886${digits.slice(1)}` : null,
            ].filter((value): value is string => Boolean(value)),
          ),
        ];
        let customerQuery = db
          .from("customers")
          .select("id,full_name,phone")
          .eq("organization_id", auth.orgId);
        customerQuery = uuidPattern.test(memberKey)
          ? customerQuery.eq("id", memberKey)
          : customerQuery.in("phone", phoneVariants);
        const customers = await customerQuery.limit(2);
        if (customers.error)
          return reply({ error: "讀取會員失敗，勿收款，請稍後再試" }, 503);
        if ((customers.data ?? []).length !== 1)
          return reply(
            {
              error:
                (customers.data ?? []).length > 1
                  ? "這個電話對到多位會員，資格無法發放。先不要收款，請先整理會員資料。"
                  : "找不到這位會員，抽獎資格無法發到會員站。先不要收款，請先建立會員並完成綁定。",
            },
            409,
          );
        const customer = customers.data![0];
        purchased = await db.rpc("ticket_stored_value_purchase_member", {
          p_org: auth.orgId,
          p_activity: activityId,
          p_member_key: memberKey,
          p_member_customer_id: customer.id,
          p_member_name: customer.full_name ?? null,
          p_member_phone: customer.phone ?? memberKey,
          p_payment_reference: paymentReference,
          p_payment_method: paymentMethod,
          p_actor: auth.actor,
        });
      } else {
        purchased = await db.rpc("ticket_stored_value_purchase", {
          p_org: auth.orgId,
          p_activity: activityId,
          p_member_key: memberKey,
          p_payment_reference: paymentReference,
          p_payment_method: paymentMethod,
          p_actor: auth.actor,
        });
      }

      if (!purchased.error) return reply({ purchase: purchased.data });

      const msg = purchased.error.message ?? "";
      // draw_mode 剛被其他人改過：重讀活動改走正確流程（付款編號相同，不重複）。
      if (
        attempt === 0 &&
        (msg.includes("ticket_sv_draw_mode_member") ||
          msg.includes("ticket_sv_draw_mode_store"))
      )
        continue;
      if (isMissingStoredValueMemberDrawSetup(purchased.error))
        return reply(
          { setupRequired: true, error: storedValueMemberDrawSetupMessage },
          409,
        );
      if (isMissingStoredValueSetup(purchased.error))
        return reply({ setupRequired: true, error: storedValueSetupMessage }, 409);
      if (msg.includes("ticket_sv_activity_not_active"))
        return reply({ error: "活動未開始，先不要收款" }, 409);
      if (msg.includes("ticket_sv_activity_out_of_date"))
        return reply({ error: "不在活動期間，先不要收款" }, 409);
      if (msg.includes("ticket_sv_prizes_sold_out"))
        return reply({ error: "獎品已發完，先不要收款" }, 409);
      if (msg.includes("ticket_sv_reference_used"))
        return reply({ error: "付款編號已用過，勿重複收款" }, 409);
      if (msg.includes("ticket_sv_member_not_found"))
        return reply({ error: "找不到這位會員，先不要收款" }, 409);
      if (msg.includes("ticket_sv_activity_not_stored_value"))
        return reply({ error: "這不是儲值票活動" }, 400);
      return reply({ error: "購買未完成，勿重複收款，請查票券紀錄" }, 503);
    }
    return reply({ error: "活動抽獎方式剛被改過，購買未完成，勿重複收款，請重新讀取" }, 409);
  }

  if (x.action === "returnStoredValuePurchase") {
    const purchaseId = typeof x.purchaseId === "string" ? x.purchaseId : "";
    if (!uuidPattern.test(purchaseId)) return reply({ error: "請選要退回的購買紀錄" }, 400);
    if (x.confirmed !== true)
      return reply({ error: "請先確認已退款" }, 400);
    const returned = await db.rpc("ticket_stored_value_purchase_return", {
      p_org: auth.orgId,
      p_purchase: purchaseId,
      p_actor: auth.actor,
    });
    if (returned.error) {
      if (isMissingStoredValueSetup(returned.error))
        return reply({ setupRequired: true, error: storedValueSetupMessage }, 409);
      if ((returned.error.message ?? "").includes("ticket_sv_already_used"))
        return reply(
          { error: "已使用過，不能整筆退回。請人工處理退款。" },
          409,
        );
      return reply({ error: "退回失敗，請稍後再試" }, 503);
    }
    return reply({ returned: true, message: "已退回購買。未抽的抽獎資格已取消；已抽的儲值票已收回。" });
  }

  return reply({ error: "操作無效" }, 400);
}

import { decideVerifiedLineSubject, type VerifiedLineBinding } from "@/lib/commerce/line-verified-booking-source";
import { checkPaidCourseBagCatalog } from "@/lib/special-activities/course-bag-catalog-check";
import { courseBookingCatalog } from "@/lib/course-cms/access";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { idPattern } from "@/lib/special-activities/qualification";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

const methods = new Set(["CASH", "CARD", "TRANSFER", "OTHER"]);
const isId = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);
const reply = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
const reject = (error: string, status: number) => reply({ error }, status);

async function authorize(organizationId: unknown) {
  if (typeof organizationId !== "string" || !organizationId || organizationId.length > 100) {
    return reject("請選擇組織", 400);
  }
  const auth = await getAuthenticatedStaffMembership({ organizationId });
  if (auth.status !== "ok" || !canCheckout(auth.membership)) return reject("沒有商品交易權限", 403);
  const db = createBeautyOsFinanceClient();
  if (!db) return reject("正式交易資料庫暫時無法使用", 503);
  const organization = await db.from("organizations").select("id").eq("app_id", organizationId).maybeSingle();
  if (organization.error || !organization.data) return reject("無法確認正式組織", 409);
  return { db, organization: organization.data.id, staff: auth.membership };
}

type FinanceDb = NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;

// Product ids that Finance refuses in an ordinary product settle: the trigger
// special_activity_guard_paid_bag_receipt raises paid_bag_requires_dedicated_checkout
// (23514) for them. Read from every place the id can live, because a single source
// going missing must not silently unblock the bag again:
//  - free-bag release config (qualification versions), mirroring the trigger;
//  - oil-cart releases configuration (the copy the working bag flow approves);
//  - the catalog product named 精油自由福袋 (the live oil-bag product);
//  - the dedicated new-course-bag SKU.
// Throws when a required read fails, so callers can answer 503 instead of
// pretending the list is empty.
async function protectedBagProductIds(db: FinanceDb, org: string) {
  const ids = new Set<string>();
  const sources = { releases: 0, versions: 0, cartReleases: 0, nameMatched: 0 };
  // Legacy bag tables only help identify old bag products. A failed legacy
  // read must not affect the designated-product flow at all: no partial flag,
  // no staff-facing warning. Bag-named products (name rule, also enforced in
  // the client from the catalog) and the Finance trigger remain as backstops,
  // and designated products are read separately. Log server-side only so the
  // underlying cause stays diagnosable without scaring staff.
  const logLegacy = (source: string, error: { code?: string; message?: string } | null) => {
    if (error) console.error(`[products/receipts] legacy bag read failed (${source}):`, error.code ?? "", error.message ?? "");
  };
  const readConfig = (config: unknown) => {
    const c = config as { oilBag?: { productId?: unknown }; courseBag?: { productId?: unknown } } | null;
    for (const value of [c?.oilBag?.productId, c?.courseBag?.productId]) if (typeof value === "string" && value) ids.add(value);
  };
  const releases = await db.from("special_activity_free_bag_releases").select("activity_id,version").eq("organization_id", org);
  logLegacy("releases", releases.error);
  sources.releases = releases.data?.length ?? 0;
  const activityIds = [...new Set((releases.data ?? []).map(row => row.activity_id))];
  const wanted = new Set((releases.data ?? []).map(row => row.activity_id + ":" + row.version));
  if (activityIds.length) {
    const versions = await db.from("special_activity_qualification_versions").select("activity_id,version,configuration").in("activity_id", activityIds);
    logLegacy("versions", versions.error);
    for (const row of versions.data ?? []) {
      if (!wanted.has(row.activity_id + ":" + row.version)) continue;
      sources.versions++;
      readConfig(row.configuration);
    }
    const cartReleases = await db.from("special_activity_oil_cart_releases").select("activity_id,version,configuration").in("activity_id", activityIds);
    logLegacy("cartReleases", cartReleases.error);
    if (!cartReleases.error) for (const row of cartReleases.data ?? []) {
      if (!wanted.has(row.activity_id + ":" + row.version)) continue;
      sources.cartReleases++;
      readConfig(row.configuration);
    }
  }
  const named = await db.from("products").select("id,name").eq("organization_id", org).ilike("name", "%福袋%");
  logLegacy("named", named.error);
  if (!named.error) for (const row of named.data ?? []) { ids.add(row.id); sources.nameMatched++; }
  const courseBag = await db.from("products").select("id").eq("organization_id", org).eq("app_id", "special-activity-new-course-bag");
  if (!courseBag.error) for (const row of courseBag.data ?? []) ids.add(row.id);
  return { ids, sources };
}


const memberDrawSetupMessage =
  "SQL 未執行：會員站抽獎資格-2026-12-12.sql（Finance）。先不要收款。";

function isMissingMemberDrawSetup(error: { code?: string; message?: string } | null): boolean {
  return Boolean(error && (["42P01", "PGRST204", "PGRST205", "42703"].includes(error.code ?? "")
    || /ticket_draw_qualifications|draw_mode/.test(error.message ?? "")));
}

async function qualificationTableReady(db: FinanceDb, org: string): Promise<boolean> {
  const probe = await db.from("ticket_draw_qualifications").select("id")
    .eq("organization_id", org).limit(1);
  return !probe.error;
}

// 指定商品福袋：活動選了購買指定商品，商品結帳買到就依抽獎方式處理：
// member=發抽獎資格到會員站自己抽；store=店家結帳自動抽獎發票。
async function designatedActivities(db: FinanceDb, org: string, productIds: string[]) {
  if (!productIds.length) return { activities: [] as Record<string, unknown>[], setupRequired: false, memberDrawSetupRequired: false };
  const result = await db.from("ticket_game_activities").select("*")
    .eq("organization_id", org).eq("status", "active").in("designated_product_id", productIds);
  if (result.error) {
    if (/designated_product/.test(result.error.message ?? "")) return { activities: [], setupRequired: true, memberDrawSetupRequired: false };
    throw new Error("designated activity read failed");
  }
  const today = new Date().toISOString().slice(0, 10);
  const activities = (result.data ?? []).filter((row) =>
    row.game_type !== "direct" && !row.top_up_amount &&
    (!row.starts_on || today >= row.starts_on) && (!row.ends_on || today <= row.ends_on));
  // draw_mode 欄位不存在（SQL 未執行）時 select * 不會報錯、只是少欄位：
  // 不能猜是會員站還是店家抽，結帳前擋下（fail-closed）。
  const memberDrawSetupRequired = activities.some((row) => !("draw_mode" in row))
    || (activities.some((row) => row.draw_mode !== "store") && !(await qualificationTableReady(db, org)));
  return { setupRequired: false, memberDrawSetupRequired, activities };
}

// 福袋未連結時查真正原因：活動不存在、組織不一致、未開始、期間外、
// 儲值/直接發送活動誤選指定商品、價格不符。只回短文案，不洩漏其他組織資料。
async function designatedBagProblem(
  db: FinanceDb, org: string, productIds: string[],
): Promise<string> {
  const fallback = "福袋未連結活動，請到活動設計選指定商品並開始活動。本次沒有收款。";
  const result = await db.from("ticket_game_activities")
    .select("organization_id,status,game_type,top_up_amount,bag_price,starts_on,ends_on,designated_product_id")
    .in("designated_product_id", productIds);
  if (result.error || !result.data?.length) return fallback;
  const today = new Date().toISOString().slice(0, 10);
  for (const row of result.data) {
    if (String(row.organization_id) !== org)
      return "福袋活動組織不一致，請在目前組織的活動設計重新選指定商品。本次沒有收款。";
    if (row.status !== "active")
      return `福袋活動未開始（狀態 ${row.status}），請到活動設計開始活動。本次沒有收款。`;
    if (row.starts_on && today < row.starts_on)
      return `福袋活動尚未開始（${row.starts_on} 起），請核對活動期間。本次沒有收款。`;
    if (row.ends_on && today > row.ends_on)
      return `福袋活動已結束（${row.ends_on} 止），請核對活動期間。本次沒有收款。`;
    if (row.top_up_amount)
      return "這是儲值活動，不能用指定商品抽獎，請改選一般福袋活動。本次沒有收款。";
    if (row.game_type === "direct")
      return "這是直接發送活動，不能買福袋抽獎，請改選抽獎活動。本次沒有收款。";
  }
  return fallback;
}

// 結帳前檢查：把資料庫函式/trigger 的通用失敗（23514/22023）提前拆成員工看得懂的
// 具體原因。指定商品福袋是虛擬活動商品，不受一般商品庫存限制；一般商品庫存檢查保留。
async function checkoutPreflight(
  db: FinanceDb, org: string, locationId: string, customerId: string,
  items: { productId: string; quantity: number }[],
  designated: { activities: Record<string, unknown>[] },
  amount: number, hasDiscountSource: boolean,
): Promise<string | null> {
  const customer = await db.from("customers").select("id,status,full_name")
    .eq("organization_id", org).eq("id", customerId).maybeSingle();
  if (customer.error) { console.error("[products/receipts] preflight customer read failed:", customer.error.code ?? "", customer.error.message ?? ""); return `會員資料讀取失敗（代碼 ${customer.error.code ?? "未知"}），本次沒有收款，請截圖回報。`; }
  if (!customer.data) return "找不到這位會員，請重新選擇會員。本次沒有收款。";
  if (customer.data.status !== "ACTIVE") return `會員狀態異常（${customer.data.full_name ?? "會員"}），請重新選擇會員。本次沒有收款。`;

  const productIds = [...new Set(items.map((line) => line.productId))];
  const products = await db.from("products")
    .select("id,name,price_minor,currency,is_active,tracks_inventory")
    .eq("organization_id", org).in("id", productIds);
  if (products.error) { console.error("[products/receipts] preflight products read failed:", products.error.code ?? "", products.error.message ?? ""); return `商品資料讀取失敗（代碼 ${products.error.code ?? "未知"}），本次沒有收款，請截圖回報。`; }
  const byId = new Map((products.data ?? []).map((row) => [String(row.id), row]));
  const designatedIds = new Set(designated.activities.map((row) => String(row.designated_product_id)));

  let subtotal = 0;
  for (const line of items) {
    const product = byId.get(line.productId);
    if (!product) return "購物車有已刪除的商品，請移出後再結帳。本次沒有收款。";
    if (!product.is_active || product.currency !== "TWD")
      return `商品已下架：${product.name}，請移出購物車。本次沒有收款。`;
    subtotal += Number(product.price_minor) * line.quantity;
    if (designatedIds.has(line.productId)) {
      const activity = designated.activities.find((row) => String(row.designated_product_id) === line.productId);
      const bagPrice = activity?.bag_price == null ? null : Number(activity.bag_price);
      if (bagPrice != null && bagPrice !== Number(product.price_minor))
        return `福袋價格不符：活動 NT$${bagPrice}，商品 NT$${Number(product.price_minor)}，請到活動設計重新選指定商品。本次沒有收款。`;
      // 虛擬福袋免庫存：舊商品預設追蹤庫存、庫存 0 會被庫存 trigger 擋下，
      // 結帳前把指定商品改為不追蹤庫存（活動儲存時也會設定，這裡自癒舊資料）。
      if (product.tracks_inventory) {
        const updated = await db.from("products").update({ tracks_inventory: false })
          .eq("organization_id", org).eq("id", line.productId);
        if (updated.error) {
          console.error("[products/receipts] designated bag inventory policy update failed:", updated.error.code ?? "", updated.error.message ?? "");
          return `福袋庫存設定無法更新：${product.name}，請到商品設定關閉庫存追蹤。本次沒有收款。`;
        }
      }
    }
  }
  if (!hasDiscountSource && subtotal !== amount)
    return `金額不符：商品合計 NT$${subtotal}，實收 NT$${amount}，請重新確認。本次沒有收款。`;

  // 一般商品庫存：帳本加總不足就先擋，訊息寫明哪件、剩多少。
  for (const line of items) {
    const product = byId.get(line.productId)!;
    if (!product.tracks_inventory || designatedIds.has(line.productId)) continue;
    const movements = await db.from("inventory_movements").select("quantity_delta")
      .eq("organization_id", org).eq("location_id", locationId).eq("product_id", line.productId)
      .limit(10000);
    if (movements.error || (movements.data?.length ?? 0) >= 10000) continue; // 讀不到交給資料庫 trigger 把關
    const available = (movements.data ?? []).reduce((sum, row) => sum + Number(row.quantity_delta), 0);
    if (available < line.quantity)
      return `庫存不足：${product.name} 庫存 ${available}，購物車 ${line.quantity} 件。本次沒有收款。`;
  }
  return null;
}

// 資料庫函式/trigger 失敗訊息 → 員工短文案。不要再回通用一句：
// 已知原因寫具體修正方式，未知原因顯示代碼與原始訊息方便截圖回報。
function settlementErrorMessage(error: { code?: string; message?: string; details?: string } | null): string {
  const message = error?.message ?? "";
  const code = error?.code ?? "";
  const known: [RegExp, string][] = [
    [/Insufficient product stock/, "庫存不足，請核對商品庫存。本次沒有收款。"],
    [/paid_bag_requires_dedicated_checkout|paid_bag_requires_payment|manual_grant_not_allowed/,
      "福袋未連結進行中活動，請到活動設計選指定商品並開始活動。本次沒有收款。"],
    [/course_bag_reservation_required|course_bag_reservation_rejected/,
      "課程福袋未連結進行中活動，請到活動設計選指定商品並開始活動。本次沒有收款。"],
    [/course_bag_single_purchase_required/,
      "課程福袋請單獨結帳一件，或改選活動指定商品。本次沒有收款。"],
    [/paid_bag_release_closed/, "福袋活動已關閉，請到活動設計重新開始活動。本次沒有收款。"],
    [/paid_bag_invalid_scope|paid_bag_invalid_cart/, "福袋活動設定不完整，請到活動設計核對指定商品與獎品。本次沒有收款。"],
    [/Retail location or customer unavailable|Retail location unavailable/, "分店狀態異常，請重新選擇分店。本次沒有收款。"],
    [/Retail customer unavailable/, "會員狀態異常，請重新選擇會員。本次沒有收款。"],
    [/Retail price or availability changed|Product unavailable or its price changed|Retail price or ticket discount changed/,
      "商品價格或狀態已變更，請重新整理購物車。本次沒有收款。"],
    [/Mixed product checkout is disabled|Product receipts require server settlement|Product receipt is not settled/,
      "結帳後端設定不完整（收據保護），請截圖回報。本次沒有收款。"],
    [/Invalid retail settlement|Invalid ticket retail settlement/, "結帳資料不完整，請重新確認會員、分店與收款方式。本次沒有收款。"],
    [/Invalid product lines/, "購物車商品或數量有誤，請移出後重新加入。本次沒有收款。"],
    [/Invalid payments|Award settlement required/, "收款方式或金額有誤，請重新確認。本次沒有收款。"],
    [/Retail request payload changed/, "這筆結帳已送出且內容不同，請重新整理後再結帳。本次沒有收款。"],
    [/award_invalid_member/, "會員狀態異常，中獎權益不能用。本次沒有收款。"],
    [/award_product_unavailable/, "商品已下架，中獎權益不能用。本次沒有收款。"],
    [/award_invalid_cart/, "中獎權益不適用這台購物車，請取消權益後再結帳。本次沒有收款。"],
    [/award_unavailable|award_repeated|award_protected/, "中獎權益已使用或不適用，請取消權益後再結帳。本次沒有收款。"],
    [/Ticket unavailable/, "票券不能用，請核對票券狀態。本次沒有收款、沒有扣票。"],
    [/Ticket does not belong to customer/, "這張票不是這位會員的，請重新選擇會員或票券。本次沒有收款、沒有扣票。"],
    [/Ticket is not a product ticket/, "這張票不能用在商品結帳，請改選產品票。本次沒有收款、沒有扣票。"],
    [/Ticket expired/, "票券已到期，請取消票券後再結帳。本次沒有收款、沒有扣票。"],
    [/Ticket uses exhausted/, "票券次數已用完，請取消票券後再結帳。本次沒有收款、沒有扣票。"],
    [/Ticket does not apply/, "票券不適用購物車商品，請取消票券後再結帳。本次沒有收款、沒有扣票。"],
  ];
  for (const [pattern, text] of known) if (pattern.test(message)) return text;
  const constraint = message.match(/violates check constraint "([^"]+)"/);
  if (constraint) return `結帳資料不符規則（${constraint[1]}），本次沒有收款，請截圖回報。`;
  const fk = message.match(/violates foreign key constraint "([^"]+)"/);
  if (fk) return `結帳資料連結有誤（${fk[1]}），本次沒有收款，請截圖回報。`;
  if (code === "23505") return "這筆結帳編號已使用，請重新整理後再結帳。本次沒有收款。";
  if (code === "23502") return "結帳資料缺欄位，本次沒有收款，請截圖回報。";
  if (["PGRST202", "42883", "42P01", "42703"].includes(code)
    || /does not exist|Could not find the function/.test(message))
    return `結帳後端未建立（代碼 ${code || "未知"}），本次沒有收款，請先執行診斷 SQL 並截圖回報。`;
  if (code === "42501") return "結帳權限不足，請換有結帳權限的帳號。本次沒有收款。";
  const detail = message.replace(/\s+/g, " ").trim().slice(0, 90);
  return `結帳失敗（代碼 ${code || "未知"}${detail ? "：" + detail : ""}），本次沒有收款，請截圖回報。`;
}

async function drawDesignatedBags(
  db: FinanceDb, org: string, actor: string, customerId: string,
  transactionId: string, items: { productId: string; quantity: number }[],
) {
  const draws: { ticketName: string; activityName: string; receiptNumber: string }[] = [];
  const qualifications: { activityName: string; count: number; receiptNumber: string }[] = [];
  const errors: string[] = [];
  const { activities, setupRequired, memberDrawSetupRequired } = await designatedActivities(db, org, items.map((i) => i.productId));
  if (setupRequired) return { draws, qualifications, qualificationCount: 0, drawRetryKind: "store" as const, drawError: "SQL 未執行：指定商品福袋抽獎-2026-12-11.sql。已收款，執行後按重試抽獎。" };
  if (!activities.length) return { draws, qualifications, qualificationCount: 0, drawRetryKind: "store" as const, drawError: "" };
  if (memberDrawSetupRequired)
    return { draws, qualifications, qualificationCount: 0, drawRetryKind: "member" as const, drawError: `${memberDrawSetupMessage}已收款，執行後按重試發資格，不再付款。` };
  const txn = await db.from("transactions").select("transaction_number,customer_id")
    .eq("organization_id", org).eq("id", transactionId).maybeSingle();
  const receiptNumber = String(txn.data?.transaction_number ?? transactionId);
  const customer = await db.from("customers").select("full_name,phone")
    .eq("organization_id", org).eq("id", customerId).maybeSingle();
  const memberKey = String(customer.data?.phone ?? customer.data?.full_name ?? customerId);
  for (const activity of activities) {
    const item = items.find((line) => line.productId === activity.designated_product_id);
    if (!item) continue;
    if (activity.draw_mode !== "store") {
      // 會員站自己抽：不抽獎，買 N 袋發 N 筆資格。unique 防同收據重複發，
      // 重試只補缺的，不會多發。member_customer_id 用結帳比對到的 Finance
      // customers.id（與 ticket_wallet_entries 的 member_key=電話/姓名並存備查）。
      const rows = Array.from({ length: item.quantity }, (_, index) => ({
        organization_id: org,
        activity_id: activity.id,
        member_customer_id: customerId,
        member_phone: customer.data?.phone ?? null,
        member_name: customer.data?.full_name ?? null,
        source_receipt_number: receiptNumber,
        source_transaction_id: transactionId,
        qualification_index: index + 1,
        status: "pending",
      }));
      const upserted = await db.from("ticket_draw_qualifications").upsert(rows, {
        onConflict: "organization_id,source_receipt_number,activity_id,qualification_index",
        ignoreDuplicates: true,
      });
      const existing = upserted.error ? null : await db.from("ticket_draw_qualifications")
        .select("id,status").eq("organization_id", org).eq("activity_id", activity.id)
        .eq("source_receipt_number", receiptNumber);
      const live = (existing?.data ?? []).filter((row) => row.status !== "cancelled");
      if (upserted.error || !existing || existing.error || live.length < item.quantity) {
        if (upserted.error) console.error("[products/receipts] qualification issue failed:", upserted.error.code ?? "", upserted.error.message ?? "");
        errors.push("抽獎資格未發出");
        continue;
      }
      qualifications.push({ activityName: String(activity.name), count: item.quantity, receiptNumber });
      continue;
    }
    for (let unit = 1; unit <= item.quantity; unit++) {
      const reference = `bag:${receiptNumber}:${item.productId}:${unit}`;
      const existing = await db.from("ticket_wallet_entries").select("ticket_definition_id")
        .eq("organization_id", org).eq("activity_id", activity.id)
        .eq("payment_reference", reference).maybeSingle();
      if (existing.data) {
        const def = await db.from("ticket_definitions").select("name")
          .eq("organization_id", org).eq("id", existing.data.ticket_definition_id).maybeSingle();
        draws.push({ ticketName: String(def.data?.name ?? "票券"), activityName: String(activity.name), receiptNumber });
        continue;
      }
      const issued = await db.from("ticket_wallet_entries").select("ticket_definition_id")
        .eq("organization_id", org).eq("activity_id", activity.id).limit(10000);
      if (issued.error) { errors.push("抽獎失敗"); continue; }
      const counts: Record<string, number> = {};
      for (const row of issued.data ?? []) counts[row.ticket_definition_id] = (counts[row.ticket_definition_id] ?? 0) + 1;
      const prizes = (Array.isArray(activity.prizes) ? activity.prizes : [])
        .filter((p: { weight: number; stock: number; ticketId: string }) =>
          p.weight > 0 && (counts[p.ticketId] ?? 0) < p.stock);
      const totalWeight = prizes.reduce((sum: number, p: { weight: number }) => sum + p.weight, 0);
      if (!totalWeight) { errors.push("獎品已發完"); continue; }
      let cursor = Math.random() * totalWeight;
      let prize = prizes[prizes.length - 1];
      for (const candidate of prizes) { cursor -= candidate.weight; if (cursor < 0) { prize = candidate; break; } }
      const ticketRow = await db.from("ticket_definitions").select("*")
        .eq("organization_id", org).eq("id", prize.ticketId).maybeSingle();
      if (ticketRow.error || !ticketRow.data || ticketRow.data.kind === "stored_value") {
        errors.push("獎品票有問題"); continue;
      }
      const inserted = await db.from("ticket_wallet_entries").insert({
        organization_id: org, member_key: memberKey,
        ticket_definition_id: ticketRow.data.id, activity_id: activity.id,
        status: "available", remaining_uses: ticketRow.data.usage_limit ?? null,
        payment_reference: reference, issued_by: actor,
      }).select("id").single();
      if (inserted.error) { errors.push("發票失敗"); continue; }
      draws.push({ ticketName: String(ticketRow.data.name), activityName: String(activity.name), receiptNumber });
    }
  }
  const qualificationCount = qualifications.reduce((sum, row) => sum + row.count, 0);
  return { draws, qualifications, qualificationCount,
    drawRetryKind: qualifications.length || activities.some((row) => row.draw_mode !== "store") ? "member" as const : "store" as const,
    drawError: errors.length ? `未完成：${[...new Set(errors)].join("、")}。已收款，按重試，不再付款。` : "" };
}

async function lineStatus(db: FinanceDb, org: string, appOrg: string, id: string) {
 const [customer,canonical,legacy]=await Promise.all([
 db.from("customers").select("id,status").eq("organization_id",org).eq("id",id).maybeSingle(),
 db.from("member_line_customer_links").select("line_subject_hash,verified_at").eq("organization_id",org).eq("customer_id",id).limit(101),
 db.from("line_customer_bindings").select("line_user_id_hash,status,verified,confirmed_at,bound_at,unbound_at,blocked_at").eq("organization_id",appOrg).eq("customer_uuid",id).limit(101)
 ]);
 if(customer.error||canonical.error||legacy.error)return "unknown";
 if(!customer.data)return "unknown";
 if((canonical.data?.length??0)>100||(legacy.data?.length??0)>100)return "review";
 const bindings:VerifiedLineBinding[]=[
 ...(canonical.data??[]).map(r=>({source:"member_link" as const,hash:r.line_subject_hash,verified:Boolean(r.verified_at),status:r.verified_at?"active":"pending",confirmedAt:r.verified_at,boundAt:r.verified_at,unboundAt:null,blockedAt:null})),
 ...(legacy.data??[]).map(r=>({source:"binding" as const,hash:r.line_user_id_hash,verified:r.verified===true,status:String(r.status??""),confirmedAt:r.confirmed_at,boundAt:r.bound_at,unboundAt:r.unbound_at,blockedAt:r.blocked_at}))
 ];
 const decision=decideVerifiedLineSubject({organizationAppId:appOrg,customerOrganizationAppId:appOrg,customerStatus:customer.data.status,bindings});
 if(decision.outcome!=="hash")return decision.reason==="NO_TRUSTED_ASSOCIATION" ? "unverified" : "review";
 const [owners,oldOwners]=await Promise.all([
 db.from("member_line_customer_links").select("customer_id").eq("organization_id",org).eq("line_subject_hash",decision.hash).limit(101),
 db.from("line_customer_bindings").select("customer_uuid").eq("organization_id",appOrg).eq("line_user_id_hash",decision.hash).limit(101)
 ]);
 if(owners.error||oldOwners.error)return "unknown";
 const unique=new Set([...(owners.data??[]).map(r=>r.customer_id),...(oldOwners.data??[]).map(r=>r.customer_uuid)]);
 return unique.size===1&&unique.has(id)&&(owners.data?.length??0)<=100&&(oldOwners.data?.length??0)<=100 ? "verified" : "review";
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const scope = await authorize(params.get("organizationId"));
  if (scope instanceof Response) return scope;
  if (params.has("oilReleaseActivity")) {
    if (!["OWNER","MANAGER"].includes(scope.staff.role)) return reject("沒有活動核准權限",403);
    const activity=params.get("oilReleaseActivity");
    if (!isId(activity)) return reject("請核對活動",400);
    const result=await scope.db.rpc("special_activity_oil_release_status",{p_org:scope.organization,p_activity:activity});
    return result.error ? reject("暫時無法讀取販售狀態",503) : reply({release:result.data});
  }
  if (params.has("oilRefundActivity")) {
    if (!["OWNER","MANAGER"].includes(scope.staff.role)) return reject("沒有主管退款權限",403);
    const activity=params.get("oilRefundActivity");
    const day=params.get("day") || null;
    const state=params.get("state") || null;
    const search=params.get("search")?.trim() || null;
    const offset=Number(params.get("offset") || 0);
    if (!isId(activity) || (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) || (state && !["pending","approved","rejected","completed","exception"].includes(state))
      || (search && search.length>100) || !Number.isSafeInteger(offset) || offset<0 || offset>10000) return reject("請核對查詢條件",400);
    const result=await scope.db.rpc("special_activity_oil_refund_staff_list",{
      p_org:scope.organization,p_activity:activity,p_locations:scope.staff.locationIds,p_owner:scope.staff.role==="OWNER",
      p_state:state,p_search:search,p_day:day,p_offset:offset,
    });
    return result.error ? reject("暫時無法取得退款清單",503) : reply({refunds:result.data});
  }
  if (params.get("oilCartOptions") === "1") {
    const result = await scope.db.rpc("special_activity_oil_cart_options",{p_org:scope.organization});
    return result.error ? reject("暫時無法查詢精油福袋",503) : reply({options:result.data});
  }
  if (params.get("paidBagOptions")==="1") {
    if (process.env.SPECIAL_ACTIVITY_FREE_BAG_OPERATIONS_ENABLED!=="1") return reply({options:[]});
    const result=await scope.db.rpc("special_activity_paid_bag_staff_options",{p_org:scope.organization});
    if (result.error || !Array.isArray(result.data)) return reject("暫時無法讀取福袋商品",503);
    const options=await Promise.all(result.data.map(async option=>{
      if (option.kind!=="course") return option;
      return await checkPaidCourseBagCatalog(scope.db,scope.organization,option.id)==="verified"?option:null;
    }));
    return reply({options:options.filter(Boolean)});
  }
  if (params.get("bagProductIds")==="1") {
    // Products attached to a free-bag release cannot be sold as ordinary products:
    // the Finance trigger special_activity_guard_paid_bag_receipt rejects them in a
    // standalone settle (paid_bag_requires_dedicated_checkout). Return their ids so
    // the checkout grid can hide them instead of letting staff add a bag that can
    // never settle. Only a failed designated-activity read answers 503 (never
    // an empty list), so the client blocks bag checkout instead of treating
    // "no bag" as fact; legacy-table failures never reach the client.
    try {
      const { ids, sources } = await protectedBagProductIds(scope.db, scope.organization);
      const designated = await scope.db.from("ticket_game_activities")
        .select("*")
        .eq("organization_id", scope.organization).eq("status", "active")
        .not("designated_product_id", "is", null);
      const designatedSetupRequired = Boolean(designated.error && /designated_product/.test(designated.error.message ?? ""));
      if (designated.error && !designatedSetupRequired) throw new Error("designated activity read failed");
      const today = new Date().toISOString().slice(0, 10);
      const liveDesignated = designatedSetupRequired ? []
        : (designated.data ?? []).filter((row) => row.game_type !== "direct" && !row.top_up_amount
            && (!row.starts_on || today >= row.starts_on) && (!row.ends_on || today <= row.ends_on));
      const designatedProductIds = [...new Set(liveDesignated.map((row) => String(row.designated_product_id)))];
      const designatedDrawModes = Object.fromEntries(liveDesignated.map((row) =>
        [String(row.designated_product_id), row.draw_mode === "store" ? "store" : "member"]));
      const memberDrawSetupRequired = liveDesignated.some((row) => !("draw_mode" in row))
        || (liveDesignated.some((row) => row.draw_mode !== "store")
          && !(await qualificationTableReady(scope.db, scope.organization)));
      return reply({ bagProductIds: [...ids].filter((id) => !designatedProductIds.includes(id)),
        designatedProductIds, designatedSetupRequired, designatedDrawModes, memberDrawSetupRequired, sources });
    } catch {
      return reject("暫時無法讀取福袋商品", 503);
    }
  }
  if (params.has("memberQuery")) {
    const name = (params.get("memberQuery") ?? "").trim();
    if (!/^[\p{L}\p{N} .·・'+-]{2,60}$/u.test(name)) return reject("請輸入至少兩個姓名或電話字元", 400);
    const result = await scope.db.from("customers").select("id,full_name,phone")
      .eq("organization_id", scope.organization).eq("status", "ACTIVE")
      .ilike(/^[0-9 +\-]+$/.test(name) ? "phone" : "full_name", "%" + name + "%").order("full_name").order("id").limit(20);
    if (result.error) return reject("正式會員暫時無法查詢", 503);
    return reply({ members: await Promise.all(result.data.map(async row => ({ id: row.id, name: row.full_name, phoneHint: String(row.phone ?? "").replace(/\D/g, "").slice(-4), lineStatus: await lineStatus(scope.db, scope.organization, params.get("organizationId")!, row.id) }))) });
  }
  const customerId = params.get("customerId");
  const page = Number(params.get("page") ?? 0);
  if (!isId(customerId) || !Number.isInteger(page) || page < 0 || page > 1000) {
    return reject("無效的會員或頁碼", 400);
  }
  // Use the same branch assignments as product settlement.
  let authorizedLocations: string[] | null = null;
  if (scope.staff.role !== "OWNER") {
    if (!scope.staff.locationIds.length) return reply({ receipts: [], hasMore: false });
    const locations = await scope.db.from("locations").select("id")
      .eq("organization_id", scope.organization).in("app_id", scope.staff.locationIds);
    if (locations.error || !locations.data) return reject("暫時無法確認分店權限", 503);
    authorizedLocations = locations.data.map(row=>row.id);
    if (!authorizedLocations.length) return reply({ receipts: [], hasMore: false });
  }
  let receiptQuery = scope.db.from("transactions")
    .select("id,app_id,transaction_number,status,completed_at,voided_at,total_minor,transaction_items!inner(id,reference_id,name_snapshot,quantity,unit_price_minor,line_total_minor)")
    .eq("organization_id", scope.organization).eq("customer_id", customerId)
    .eq("transaction_items.organization_id", scope.organization).eq("transaction_items.type", "PRODUCT");
  if (authorizedLocations) receiptQuery = receiptQuery.in("location_id", authorizedLocations);
  const records = await receiptQuery.order("completed_at", { ascending: false }).order("id", { ascending: false })
    .range(page * 25, page * 25 + 25);
  if (records.error) return reject("商品購買紀錄暫時無法查詢", 503);
  let receipts = records.data.slice(0, 25).map(({ app_id, ...row }) => ({ ...row, standalone: typeof app_id === "string" && app_id.startsWith("product-sale-") }));
  if (params.get("includeBagPackages") !== "1" || !["OWNER", "MANAGER"].includes(scope.staff.role)) {
    return reply({ receipts, hasMore: records.data.length === 26 });
  }
  const topUpReceipts=receipts.length?await scope.db.rpc("special_activity_top_up_retail_receipts",{
    p_org:scope.organization,p_receipts:receipts.map(row=>row.id),
  }):null;
  if(topUpReceipts?.error)return reject("儲值福袋退款狀態待確認，請勿退款",503);
  const topUpIds=new Set<string>(topUpReceipts?.data??[]);
  const liveBagReview=receipts.length?await scope.db.rpc("special_activity_paid_bag_refund_status",{
    p_org:scope.organization,p_receipts:receipts.map(row=>row.id),
  }):null;
  if (liveBagReview?.error) return reject("福袋退款狀態待確認，請勿退款",503);
  receipts=receipts.map(row=>{
    if(topUpIds.has(row.id)) return {...row,standalone:false,topUpBagReceipt:true};
    const paid=Array.isArray(liveBagReview?.data)?liveBagReview.data.find(entry=>entry.receipt_id===row.id):null;
    return paid?{...row,standalone:false,paidBagReview:paid.stage}:row;
  });
  const bagReceipts = receipts.filter(row => row.transaction_items.some(
    line => line.reference_id === "5f915847-d724-44b9-b07e-06f94b1ef813"));
  if (bagReceipts.length) {
    const bagStatus = await scope.db.rpc("course_bag_retail_refund_status", {
      p_org: scope.organization, p_transactions: bagReceipts.map(row => row.id), p_actor: scope.staff.userId,
    });
    receipts = receipts.map(row => {
      if (!bagReceipts.some(bag => bag.id === row.id)) return row;
      const status = Array.isArray(bagStatus.data) ? bagStatus.data.find(entry => entry.transaction_id===row.id) : null;
      return { ...row, standalone: false, ...(status ? {
        retailBagRefundStage: status.stage, canRecordPackageRefund: status.can_record,
      } : {}) };
    });
  }
  const [packages, activityPackages] = await Promise.all([
    scope.db.rpc("course_bag_package_refund_receipts", {
      p_org: scope.organization, p_member: customerId, p_locations: scope.staff.locationIds, p_page: page, p_actor: scope.staff.userId,
    }),
    scope.db.rpc("special_activity_package_review_receipts", {
      p_org: scope.organization, p_member: customerId, p_locations: scope.staff.locationIds, p_offset: page * 25,
    }),
  ]);
  const activityReceipts = (Array.isArray(activityPackages.data) ? activityPackages.data : []).slice(0,25).map(row=>({
    id:row.id,transaction_number:row.transaction_number,status:row.status,completed_at:row.completed_at,
    total_minor:row.total_minor,standalone:false,activityPackageReview:row.refund_review_at?"review":"available",
    packageRefundReason:row.refund_reason,transaction_items:[{id:row.id,name_snapshot:row.name_snapshot,quantity:1,line_total_minor:row.total_minor}],
  }));
  if (packages.error || !Array.isArray(packages.data)) return reply({ receipts:[...receipts,...activityReceipts], hasMore: records.data.length === 26 || activityPackages.data?.length === 26, packageHistoryUnavailable: true });
  return reply({
    receipts: [...receipts,...activityReceipts, ...packages.data.slice(0, 25).map(row => ({
      id: row.id, transaction_number: row.transaction_number, status: row.status, completed_at: row.completed_at,
      total_minor: row.total_minor, standalone: false, packageRefundStage: row.refund_stage, packageRefundReason: row.refund_reason, canRecordPackageRefund: row.can_record_refund,
      transaction_items: [{ id: row.id, name_snapshot: row.package_name, quantity: 1, line_total_minor: row.total_minor }],
    }))], hasMore: records.data.length === 26 || packages.data.length === 26 || activityPackages.data?.length === 26,
    packageHistoryUnavailable:Boolean(activityPackages.error),
  });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reject("無效的請求來源", 403);
  const raw = await request.text();
  if (raw.length > 10000) return reject("商品交易資料過大", 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return reject("無效的商品交易資料", 400); }
  if (!body || typeof body !== "object") return reject("無效的商品交易資料", 400);
  const scope = await authorize(body.organizationId);
  if (scope instanceof Response) return scope;
  const { db, organization, staff } = scope;
  if (body.action==="oilRelease") {
    if (!["OWNER","MANAGER"].includes(staff.role)) return reject("沒有活動核准權限",403);
    if (!isId(body.activityId) || typeof body.version!=="number" || !Number.isSafeInteger(body.version) || body.version<1
      || typeof body.updatedAt!=="string" || !Number.isFinite(Date.parse(body.updatedAt))
      || !["lock","approve","enable","disable"].includes(String(body.releaseAction))) return reject("請重新讀取正式活動版本",400);
    const result=await db.rpc("special_activity_oil_release_manage",{
      p_org:organization,p_activity:body.activityId,p_version:body.version,p_updated:body.updatedAt,p_actor:staff.userId,p_action:body.releaseAction,
    });
    if (result.error) {
      const messages: Record<string,string> = {
        oil_release_version_stale:"活動版本已變更，請重新讀取後再操作",
        oil_release_stop_first:"請先停止販售",
        oil_cart_catalog_invalid:"請核對福袋售價、商品分類及適用精油",
        oil_cart_prize_pool_invalid:"請核對四個獎項的折數、庫存及權重",
        oil_cart_publication_required:"請確認活動已發布且活動規則已填寫",
        oil_cart_version_invalid:"活動資格版本無效，請核對資格設定",
        oil_cart_approval_requires_new_version:"已保存的版本快照不同，請發布新版本",
        oil_release_approval_required:"販售自動驗證尚未完成",
        oil_release_lock_required:"版本尚未鎖定",
      };
      return reject(messages[result.error.message] || "販售狀態更新失敗，請重新讀取確認",409);
    }
    return reply({release:result.data});
  }
  if (["oilRefund","oilCartOrders","prepareOilBag","confirmOilBag","quoteOilCart","prepareOilCart","settleOilCart"].includes(String(body.action))) {
    if (!isId(body.customerId) || typeof body.locationId !== "string" || body.locationId.length > 100) {
      return reject("請核對會員、分店及購物車", 400);
    }
    if (staff.role !== "OWNER" && !staff.locationIds.includes(body.locationId)) return reject("沒有此分店的結帳權限", 403);
    const location = await db.from("locations").select("id").eq("organization_id", organization)
      .eq("app_id", body.locationId).eq("is_active", true).maybeSingle();
    if (location.error || !location.data) return reject("無法確認正式分店", 409);
    if (body.unitId!==undefined && !isId(body.unitId)) return reject("請核對單袋資格",400);
    if (body.action === "oilRefund") {
      const action = typeof body.refundAction === "string" ? body.refundAction : "";
      if (!["request","approve","reject","complete","exception"].includes(action)) return reject("退款操作無效",400);
      if (action!=="request" && !["OWNER","MANAGER"].includes(staff.role)) return reject("沒有主管退款權限",403);
      if (!isId(body.bagRequestId) || (action!=="request" && !isId(body.refundId))
        || typeof body.note!=="string" || !body.note.trim() || body.note.length>500) return reject("請核對退款交易及說明",400);
      const amount = body.amountMinor;
      if ((action==="request" || action==="complete") && (typeof amount!=="number" || !Number.isSafeInteger(amount) || amount<=0))
        return reject("請核對退款金額",400);
      const result = await db.rpc("special_activity_oil_refund_action",{
        p_org:organization,p_location:location.data.id,p_member:body.customerId,p_bag:body.bagRequestId,
        p_actor:staff.userId,p_action:action,p_refund:action==="request"?null:body.refundId,
        p_target:typeof body.target==="string"?body.target:null,p_amount:typeof amount==="number"?amount:null,
        p_reason:typeof body.reason==="string"?body.reason:null,p_note:body.note,
        p_method:typeof body.method==="string"?body.method:null,p_evidence:typeof body.evidence==="string"?body.evidence:null,
        ...(body.unitId ? {p_unit:body.unitId}:{}),
      });
      return result.error ? reject(result.error.message==="oil_refund_batch_policy_unsupported"
        ? "多袋收據只支援尚未抽獎且未建立商品付款的單袋退款，金額為 NT$500"
        : "退款狀態未更新，請核對原交易、實收金額與審查狀態",409) : reply(result.data);
    }
    if (body.action === "oilCartOrders") {
      const result = await db.rpc("special_activity_oil_refund_orders", {p_org:organization,p_member:body.customerId,p_location:location.data.id});
      return result.error ? reject("暫時無法查詢原交易", 503) : reply({orders:result.data});
    }
    if (["prepareOilBag","confirmOilBag"].includes(String(body.action)) && body.bagQuantity!==undefined) {
      const quantity=body.bagQuantity;
      const confirm=body.action==="confirmOilBag";
      if (typeof quantity!=="number" || !Number.isSafeInteger(quantity) || quantity<1 || quantity>999
        || !isId(body.activityId) || !isId(body.requestId) || typeof body.method!=="string" || !methods.has(body.method)
        || (confirm && (body.paymentConfirmed!==true || body.amountMinor!==500*quantity))) {
        return reject("請核對袋數、付款請求及實收金額",400);
      }
      const result=await db.rpc("special_activity_oil_cart_batch_payment",{
        p_org:organization,p_activity:body.activityId,p_location:location.data.id,p_member:body.customerId,
        p_actor:staff.userId,p_request:body.requestId,p_quantity:quantity,p_method:body.method,p_confirm:confirm,
        p_received:confirm?body.amountMinor:null,
      });
      return result.error ? reject("福袋付款未確認，請以原交易續辦並核對庫存與付款證據",409) : reply(result.data);
    }
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30) return reject("請核對購物車",400);
    const common = { p_org: organization, p_member: body.customerId, p_items: body.items };
    if (body.action === "quoteOilCart") {
      if (!isId(body.awardId)) return reject("請核對中獎權益", 400);
      const quote = await db.rpc("special_activity_oil_cart_quote", { ...common, p_award: body.awardId });
      if (quote.error || !isId(quote.data?.bagReceipt)) return reject("無法試算精油優惠，請核對原交易", 409);
      const receipt = await db.from("transactions").select("id").eq("organization_id", organization)
        .eq("location_id", location.data.id).eq("customer_id", body.customerId).eq("id", quote.data.bagReceipt).maybeSingle();
      if (receipt.error) return reject("暫時無法核對福袋收據", 503);
      if (!receipt.data) return reject("此分店查無可試算的福袋收據", 404);
      return reply(quote.data);
    }
    if (!isId(body.requestId) || typeof body.method !== "string" || !methods.has(body.method)) return reject("請核對付款編號及方式", 400);
    const payment = { ...common, p_location: location.data.id, p_actor: staff.userId, p_request: body.requestId, p_method: body.method };
    if (body.action === "prepareOilCart" || body.action === "settleOilCart") {
      const received = body.amountMinor;
      const confirm = body.action === "settleOilCart";
      if (!isId(body.bagRequestId) || (confirm && body.paymentConfirmed !== true) || typeof received !== "number"
        || !Number.isSafeInteger(received) || received < 0 || received > 100000000) return reject("請確認商品實收金額", 400);
      const settlement = await db.rpc("special_activity_oil_cart_product_payment", {
        p_org: organization, p_location: location.data.id, p_member: body.customerId, p_actor: staff.userId,
        p_request: body.requestId, p_bag_request: body.bagRequestId, p_method: body.method, p_received: received, p_confirm: confirm,
        ...(body.unitId ? {p_unit:body.unitId,p_cart:body.useEditedCart === true && !confirm ? body.items : null}
          : body.useEditedCart === true && !confirm ? {p_cart:body.items}:{}),
      });
      return settlement.error ? reject("商品款項待核對，請以原交易編號續辦", 409) : reply(settlement.data);
    }
    const confirm = body.action === "confirmOilBag";
    if (!isId(body.activityId) || (confirm && (body.paymentConfirmed !== true || body.amountMinor !== 500))) {
      return reject("請核對活動及 NT$500 福袋實收金額", 400);
    }
    const bag = await db.rpc("special_activity_oil_cart_bag_payment", { ...payment, p_activity: body.activityId, p_confirm: confirm });
    return bag.error ? reject("福袋交易待核對，請保留原交易編號", 409) : reply(bag.data);
  }

  if (body.action === "retryDesignatedDraw") {
    if (!isId(body.transactionId)) return reject("請核對收據", 400);
    const txn = await db.from("transactions").select("id,customer_id,status,voided_at")
      .eq("organization_id", organization).eq("id", body.transactionId).maybeSingle();
    if (txn.error || !txn.data) return reject("找不到這張收據", 404);
    if (txn.data.voided_at) return reject("收據已作廢，不能抽獎", 409);
    const lines = await db.from("transaction_items").select("reference_id,quantity")
      .eq("organization_id", organization).eq("transaction_id", body.transactionId).eq("type", "PRODUCT");
    if (lines.error) return reject("讀取收據失敗", 503);
    const result = await drawDesignatedBags(db, organization, staff.userId, String(txn.data.customer_id),
      body.transactionId, (lines.data ?? []).map((row) => ({ productId: String(row.reference_id), quantity: Number(row.quantity) })));
    return reply({ transactionId: body.transactionId, ...result });
  }
  const isAwardQuote = body.action === "quoteAwards";
  const amount = isAwardQuote ? 0 : body.amountMinor;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0 || amount > 100000000) {
    return reject("請核對交易金額", 400);
  }

  if (body.action==="requestPaidBagRefundReview") {
    if (!["OWNER","MANAGER"].includes(staff.role)) return reject("沒有福袋退款審查權限",403);
    if (!isId(body.transactionId) || typeof body.reason!=="string" || !body.reason.trim() || body.reason.length>500) {
      return reject("請核對福袋交易及退款原因",400);
    }
    const result=await db.rpc("special_activity_request_paid_bag_refund_review",{
      p_org:organization,p_receipt:body.transactionId,p_locations:staff.locationIds,p_actor:staff.userId,p_reason:body.reason,
    });
    return result.error || result.data!==true?reject("無法提交此筆福袋退款審查",409):reply({stage:"review"});
  }
  if (body.action === "preparePackageRefund" || body.action === "confirmPackageRefund") {
    if (!["OWNER", "MANAGER"].includes(staff.role)) return reject("沒有福袋套票退款權限", 403);
    const confirm = body.action === "confirmPackageRefund";
    if (!isId(body.transactionId) || typeof body.reason !== "string" || !body.reason.trim() ||
        body.reason.length > 500 || (confirm && body.refundConfirmed !== true)) {
      return reject("請核對套票交易及退款原因", 400);
    }
    const reversal = await db.rpc("course_bag_package_refund", {
      p_org: organization, p_transaction: body.transactionId, p_locations: staff.locationIds,
      p_actor: staff.userId, p_reason: body.reason, p_amount: amount, p_confirm: confirm,
    });
    if (reversal.error?.message === "course_bag_refund_assigned") return reject("此筆退款已由另一位主管處理", 409);
    if (reversal.error) return reject("套票退款操作未完成，請查核原交易及退款狀態", 409);
    return reply(reversal.data);
  }

  if (body.action === "prepareRetailBagRefund") {
    if (!["OWNER", "MANAGER"].includes(staff.role)) return reject("沒有福袋退款權限", 403);
    if (!isId(body.transactionId) || typeof body.reason !== "string" || !body.reason.trim() ||
        body.reason.length > 500) return reject("請核對福袋交易及退款原因", 400);
    const result = await db.rpc("course_bag_prepare_retail_refund", {
      p_org: organization, p_transaction: body.transactionId, p_actor: staff.userId,
      p_reason: body.reason, p_amount: amount,
    });
    return result.error ? reject("福袋退款檢查未完成", 409) : reply(result.data);
  }

  if (body.action === "void") {
    if (!["OWNER", "MANAGER"].includes(staff.role)) return reject("沒有商品退款登錄權限", 403);
    if (!isId(body.transactionId) || typeof body.reason !== "string" || !body.reason.trim() ||
        body.reason.length > 500 || body.refundConfirmed !== true) {
      return reject("請確認已完成整筆退款並填寫原因", 400);
    }
    const receiptRow = await db.from("transactions").select("transaction_number")
      .eq("organization_id", organization).eq("id", body.transactionId).maybeSingle();
    const reversal = await db.rpc("void_standalone_product_checkout", {
      p_org: organization, p_transaction: body.transactionId, p_actor: staff.userId,
      p_reason: body.reason, p_refunded_minor: amount,
    });
    if (reversal.error) return reject("退款回補未完成，請核對正式交易", 409);
    // 結帳時用過票券的收據作廢後，自動退回票券（次數加回），不用再去核銷紀錄手動退。
    let ticketReturned = false;
    const receiptNumber = receiptRow.data?.transaction_number;
    if (receiptNumber) {
      const redemption = await db.from("ticket_redemptions").select("*")
        .eq("organization_id", organization).eq("checkout_reference", receiptNumber)
        .eq("status", "redeemed").maybeSingle();
      if (redemption.data) {
        const marked = await db.from("ticket_redemptions")
          .update({ status: "returned", returned_by: staff.userId, returned_at: new Date().toISOString() })
          .eq("organization_id", organization).eq("id", redemption.data.id).eq("status", "redeemed")
          .select("id").maybeSingle();
        if (marked.data) {
          const wallet = await db.from("ticket_wallet_entries").select("*")
            .eq("organization_id", organization).eq("id", redemption.data.wallet_entry_id).maybeSingle();
          if (wallet.data) {
            const values: Record<string, unknown> = { status: "available", used_at: null };
            if (redemption.data.uses_consumed > 0 && wallet.data.remaining_uses != null)
              values.remaining_uses = wallet.data.remaining_uses + redemption.data.uses_consumed;
            if (redemption.data.balance_consumed > 0)
              values.remaining_balance = (wallet.data.remaining_balance ?? 0) + redemption.data.balance_consumed;
            const restored = await db.from("ticket_wallet_entries").update(values)
              .eq("organization_id", organization).eq("id", wallet.data.id);
            ticketReturned = !restored.error;
          }
        }
      }
    }
    let drawnRevoked = 0; let drawnUsed = 0;
    let qualificationCancelled = 0; let qualificationRevoked = 0; let qualificationProblem = false;
    const handledWalletIds = new Set<string>();
    if (receiptNumber) {
      const quals = await db.from("ticket_draw_qualifications").select("*")
        .eq("organization_id", organization).eq("source_receipt_number", receiptNumber);
      if (quals.error && !isMissingMemberDrawSetup(quals.error)) qualificationProblem = true;
      for (const qual of quals.data ?? []) {
        if (qual.status === "pending") {
          const cancelled = await db.from("ticket_draw_qualifications")
            .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
            .eq("organization_id", organization).eq("id", qual.id).eq("status", "pending")
            .select("id").maybeSingle();
          if (cancelled.data) qualificationCancelled++; else qualificationProblem = true;
        } else if (qual.status === "drawn") {
          if (!qual.won_wallet_entry_id) { drawnUsed++; continue; }
          handledWalletIds.add(String(qual.won_wallet_entry_id));
          const wallet = await db.from("ticket_wallet_entries").select("*")
            .eq("organization_id", organization).eq("id", qual.won_wallet_entry_id).maybeSingle();
          if (!wallet.data || wallet.data.status !== "available") { drawnUsed++; continue; }
          const def = await db.from("ticket_definitions").select("usage_limit")
            .eq("organization_id", organization).eq("id", wallet.data.ticket_definition_id).maybeSingle();
          const unused = wallet.data.remaining_uses == null || def.data?.usage_limit == null
            || wallet.data.remaining_uses >= def.data.usage_limit;
          if (!unused) { drawnUsed++; continue; }
          const revoked = await db.from("ticket_wallet_entries")
            .update({ status: "returned" }).eq("organization_id", organization)
            .eq("id", wallet.data.id).eq("status", "available").select("id").maybeSingle();
          if (revoked.data) {
            qualificationRevoked++;
            await db.from("ticket_draw_qualifications")
              .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
              .eq("organization_id", organization).eq("id", qual.id).eq("status", "drawn");
          } else qualificationProblem = true;
        }
      }
    }
    if (receiptNumber) {
      const drawn = await db.from("ticket_wallet_entries").select("*")
        .eq("organization_id", organization).like("payment_reference", `bag:${receiptNumber}:%`);
      for (const entry of drawn.data ?? []) {
        if (handledWalletIds.has(String(entry.id))) continue;
        if (entry.status !== "available") { drawnUsed++; continue; }
        const def = await db.from("ticket_definitions").select("usage_limit")
          .eq("organization_id", organization).eq("id", entry.ticket_definition_id).maybeSingle();
        const unused = entry.remaining_uses == null || def.data?.usage_limit == null
          || entry.remaining_uses >= def.data.usage_limit;
        if (!unused) { drawnUsed++; continue; }
        const revoked = await db.from("ticket_wallet_entries")
          .update({ status: "returned" }).eq("organization_id", organization)
          .eq("id", entry.id).eq("status", "available").select("id").maybeSingle();
        if (revoked.data) drawnRevoked++;
      }
    }
    const voidMessages = [
      ...(qualificationCancelled ? [`未抽的抽獎資格已取消 ${qualificationCancelled} 次。`] : []),
      ...(qualificationRevoked ? [`已抽中未使用的票已收回 ${qualificationRevoked} 張。`] : []),
      ...(drawnUsed ? ["抽中的票已使用，無法自動收回，請人工處理。"] : []),
      ...(qualificationProblem ? ["抽獎資格狀態未完全確認，請到票券紀錄人工核對。"] : []),
    ];
    return reply({ transactionId: reversal.data, ticketReturned, drawnRevoked, drawnUsed,
      qualificationCancelled, qualificationRevoked,
      ...(voidMessages.length ? { message: voidMessages.join("") } : {}) });
  }

  if (!isId(body.customerId) || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30 ||
    (!isAwardQuote && (body.action !== "settle" || body.paymentConfirmed !== true || !isId(body.requestId) ||
      typeof body.locationId !== "string" || body.locationId.length > 100 || typeof body.method !== "string" || !methods.has(body.method)))) {
    return reject("請核對商品、分店、會員與收款紀錄", 400);
  }
  const items: { productId: string; quantity: number; awardId?: string }[] = [];
  for (const line of body.items) {
    if (!line || !isId(line.productId) || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 999) {
      return reject("請核對商品及數量", 400);
    }
    if (line.awardId !== undefined && !isId(line.awardId)) return reject("請核對中獎權益", 400);
    items.push({ productId: line.productId.toLowerCase(), quantity: line.quantity,
      ...(!isAwardQuote && line.awardId !== undefined && { awardId: line.awardId.toLowerCase() }) });
  }
  const includesAward = items.some(line => line.awardId);
  if (isAwardQuote) {
    const quote = await db.rpc("special_activity_retail_award_quote", {
      p_org: organization, p_member: body.customerId, p_items: items,
    });
    return quote.error?.message === "award_invalid_member" ? reply({ choices: [] })
      : quote.error ? reject("暫時無法試算中獎權益", 409) : reply(quote.data);
  }
  const location = await db.from("locations").select("id").eq("organization_id", organization)
    .eq("app_id", body.locationId).eq("is_active", true).maybeSingle();
  if (location.error || !location.data) return reject("無法確認正式分店", 409);

  const locationId=location.data.id;
  const args = { p_org: organization, p_location: location.data.id, p_customer: body.customerId,
    p_actor: staff.userId, p_request: body.requestId, p_items: items, p_received_minor: amount };
  if (body.paidBag !== undefined) {
    if (process.env.SPECIAL_ACTIVITY_FREE_BAG_OPERATIONS_ENABLED!=="1") return reject("新福袋尚未開放販售",409);
    const selection=body.paidBag;
    if (!selection || typeof selection!=="object" || !("activityId" in selection) || !isId(selection.activityId)
      || includesAward || body.payments!==undefined
      || (staff.role!=="OWNER" && !staff.locationIds.includes(body.locationId as string))) {
      return reject("請核對福袋商品、收款及分店權限",400);
    }
    const bookingReceipt="bookingReceiptId" in selection?selection.bookingReceiptId:null;
    if (bookingReceipt!==null && !isId(bookingReceipt)) return reject("請核對預約收據編號",400);
    if (bookingReceipt) {
      const existing=await db.rpc("special_activity_paid_course_bag_has_receipt",{
        p_org:organization,p_activity:selection.activityId,p_member:body.customerId,p_request:body.requestId,
      });
      if (existing.error) return reject("原福袋收據待確認",503);
      if (existing.data!==true) {
        const match=await checkPaidCourseBagCatalog(db,organization,selection.activityId);
        if (match!=="verified") return reject("療程及套票的正式資料尚未核對一致，請勿收款",match==="mismatch"?409:503);
      }
    }
    const settle=()=>db.rpc("special_activity_staff_paid_bag_checkout",{
      p_org:organization,p_activity:selection.activityId,p_location:locationId,p_member:body.customerId,
      p_actor:staff.userId,p_request:body.requestId,p_items:items,p_booking_receipt:bookingReceipt,
      p_method:body.method,p_received:amount,
    });
    let result=await settle();
    // A completed retry is answered directly by Finance. Only a new
    // course checkout with missing evidence makes a call to Booking.
    if (bookingReceipt && result.error?.message==="course_bag_treatment_payment_required") {
      const booking=courseBookingCatalog();
      const checkedAt=new Date().toISOString();
      const evidence=booking && await booking.rpc("special_activity_booking_receipts",{p_since:null,p_ids:[bookingReceipt]});
      if (!evidence || evidence.error || !Array.isArray(evidence.data) || evidence.data.length!==1) {
        return reject("療程收據待確認，請保留原交易編號",503);
      }
      const saved=await db.rpc("special_activity_record_booking_evidence",{p_org:organization,p_receipts:evidence.data,p_checked_at:checkedAt});
      if (saved.error || saved.data!==1) return reject("療程收據待確認，請保留原交易編號",503);
      result=await settle();
    }
    if (result.error) return reject("福袋交易未確認，請查核原收據，勿再次收款",409);
    return reply({transactionId:result.data});
  }
  if (body.payments !== undefined && !includesAward) return reject("一般商品收款請使用原流程", 400);
  const payments = body.payments ?? (amount > 0 ? [{ method: body.method, amount }] : []);
  // A bag product with no active designated-product activity must not settle
  // as an ordinary product (no draw would happen). Fail before the Finance
  // trigger with a short staff message; not marked rolled back, so the client
  // keeps the confirmation and staff can remove the bag.
  let designatedActivitiesCache: Record<string, unknown>[] = [];
  let memberDrawSetupRequired = false;
  try {
    const { ids: protectedIds } = await protectedBagProductIds(db, organization);
    const designated = await designatedActivities(db, organization, items.map((line) => line.productId));
    if (designated.setupRequired && items.some((line) => protectedIds.has(line.productId)))
      return reject("福袋活動未設定，先不要收款。", 409);
    designatedActivitiesCache = designated.activities;
    memberDrawSetupRequired = designated.memberDrawSetupRequired;
    const designatedIds = new Set(designated.activities.map((row) => String(row.designated_product_id)));
    const unlinked = items.filter(line => protectedIds.has(line.productId) && !designatedIds.has(line.productId));
    if (unlinked.length) {
      return reject(await designatedBagProblem(db, organization, unlinked.map((line) => line.productId)), 400);
    }
  } catch {
    console.error("[products/receipts] protected bag product lookup failed, falling back to Finance trigger");
  }
  // SQL 未執行（draw_mode／資格表不存在）時，福袋結帳前擋下：不收款、
  // 不誤發，購物車／會員／勾選保留（rolledBack）。一般商品不受影響。
  if (memberDrawSetupRequired && designatedActivitiesCache.length)
    return reply({ error: memberDrawSetupMessage, rolledBack: true }, 409);
  const preflightError = await checkoutPreflight(db, organization, locationId, body.customerId, items,
    { activities: designatedActivitiesCache }, amount,
    includesAward || body.ticketWalletEntryId !== undefined);
  if (preflightError) return reply({ error: preflightError, rolledBack: true }, 409);
  // 結帳時用票券（產品折扣券）：收款、收據折扣、扣票在同一個資料庫交易完成，
  // 一筆結帳只能用一個優惠來源，所以不能同時用舊福袋權益或付費福袋。
  if (body.ticketWalletEntryId !== undefined) {
    if (!isId(body.ticketWalletEntryId) || includesAward || body.payments !== undefined) {
      return reject("票券結帳請單獨使用一張票，不要同時用福袋優惠或分開收款", 400);
    }
    const ticketSettlement = await db.rpc("settle_standalone_product_ticket_checkout", {
      ...args, p_method: body.method, p_wallet_entry: body.ticketWalletEntryId,
    });
    if (ticketSettlement.error) {
      const missing = ticketSettlement.error.code === "PGRST202" || ticketSettlement.error.code === "42883"
        || /settle_standalone_product_ticket_checkout/.test(ticketSettlement.error.message ?? "");
      if (missing) return reply({ error: "結帳用票券的後端還沒建立。請先在 Finance SQL Editor 執行「票券結帳-商品結帳核銷函式」SQL，再回來結帳；本次沒有收款、沒有扣票。", rolledBack: true }, 409);
      console.error("[products/receipts] ticket settlement failed (step=settle_ticket):",
        ticketSettlement.error.code ?? "", ticketSettlement.error.message ?? "",
        ticketSettlement.error.details ?? "");
      return reply({ error: settlementErrorMessage(ticketSettlement.error), rolledBack: true }, 409);
    }
    const drawn = await drawDesignatedBags(db, organization, staff.userId, body.customerId,
      String(ticketSettlement.data), items);
    return reply({ transactionId: ticketSettlement.data, ticketRedeemed: true, ...drawn });
  }
  const settlement = includesAward
    ? await db.rpc("settle_standalone_product_award_checkout", { ...args, p_payments: payments })
    : await db.rpc("settle_standalone_product_checkout", { ...args, p_method: body.method });
  if (settlement.error) {
    // 單一 RPC 交易失敗即 rollback，沒有收款；保留購物車/會員/勾選讓員工修正後重按。
    console.error("[products/receipts] settlement failed (step=settle):",
      settlement.error.code ?? "", settlement.error.message ?? "", settlement.error.details ?? "");
    return reply({ error: settlementErrorMessage(settlement.error), rolledBack: true }, 409);
  }
  const drawn = await drawDesignatedBags(db, organization, staff.userId, body.customerId,
    String(settlement.data), items);
  return reply({ transactionId: settlement.data, ...drawn });
}


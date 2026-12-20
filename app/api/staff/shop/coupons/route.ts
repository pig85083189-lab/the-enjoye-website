import {
  canManageShop,
  canReadShopOrders,
} from "@/lib/staff-auth/operational-capabilities";
import {
  COUPON_SCOPE_NOT_ENABLED_MESSAGE,
  isCategoryCouponScope,
  isCouponScopeMissingError,
  isProductCouponScope,
  normalizeCouponScope,
  normalizeProductCategory,
  type CouponScopeValue,
} from "@/lib/shop/domain";
import {
  isNonNegativeInt,
  isUuid,
  sameOrigin,
  shopDbError,
  shopReject,
  shopResponse,
  shopScope,
  type ShopDb,
} from "@/lib/shop/server";

type ScopeProductRow = {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  price_minor: number;
  is_active: boolean;
  is_shop_visible: boolean;
};

const SCOPE_PRODUCT_CAP = 5000;

/**
 * Product picker source: Finance products of the same organization (the
 * category names coupons match on). Paginated so a large catalog is not
 * silently cut at the PostgREST default page size.
 */
async function loadScopeProducts(db: ShopDb, org: string) {
  const products: ScopeProductRow[] = [];
  for (let from = 0; from < SCOPE_PRODUCT_CAP; from += 1000) {
    const page = await db
      .from("products")
      .select("id,name,sku,category,price_minor,is_active,is_shop_visible")
      .eq("organization_id", org)
      .order("name")
      .order("id")
      .range(from, from + 999);
    if (page.error) return { products, error: page.error, truncated: false };
    products.push(...(page.data as ScopeProductRow[]));
    if (page.data.length < 1000) return { products, error: null, truncated: false };
  }
  return { products, error: null, truncated: true };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const context = await shopScope(params.get("organizationId"), canReadShopOrders);
  if (context instanceof Response) return context;
  const { db, org, role } = context;
  const coupons = await db
    .from("shop_coupons")
    .select(
      "id,name,code,discount_type,discount_value,min_spend_minor,max_discount_minor,starts_at,ends_at,is_active,total_limit,per_customer_limit,scope,scope_category_names,scope_product_ids,created_at,updated_at",
    )
    .eq("organization_id", org)
    .order("created_at", { ascending: false })
    .limit(200);
  if (coupons.error) {
    if (isCouponScopeMissingError(coupons.error)) {
      return shopReject(COUPON_SCOPE_NOT_ENABLED_MESSAGE, 409);
    }
    return shopDbError(coupons.error, "優惠券暫時無法讀取");
  }

  const usage = await db
    .from("shop_coupon_redemptions")
    .select("coupon_id,status")
    .eq("organization_id", org)
    .in("status", ["held", "redeemed"])
    .limit(10000);
  if (usage.error) return shopDbError(usage.error, "優惠券用量暫時無法讀取");
  const usedByCoupon = new Map<string, number>();
  for (const row of usage.data) {
    usedByCoupon.set(row.coupon_id, (usedByCoupon.get(row.coupon_id) ?? 0) + 1);
  }

  // Only coupon managers (OWNER/MANAGER, same as editing) get the picker
  // catalog; other readers still see each coupon's scope summary.
  const canManage = role === "OWNER" || role === "MANAGER";
  let scopeProducts: ScopeProductRow[] = [];
  let scopeProductsTruncated = false;
  if (canManage) {
    const loaded = await loadScopeProducts(db, org);
    if (loaded.error) return shopDbError(loaded.error, "商品清單暫時無法讀取，適用範圍無法設定");
    scopeProducts = loaded.products;
    scopeProductsTruncated = loaded.truncated;
  }
  return shopResponse({
    coupons: coupons.data.map((row) => ({
      ...row,
      scope: row.scope ?? "all",
      scope_category_names: row.scope_category_names ?? [],
      scope_product_ids: row.scope_product_ids ?? [],
      used_count: usedByCoupon.get(row.id) ?? 0,
    })),
    scopeProducts,
    scopeProductsTruncated,
  });
}

type ParsedCoupon =
  | { ok: true; columns: Record<string, unknown>; scope: CouponScopeValue }
  | { ok: false; error: string };

function parseCoupon(body: Record<string, unknown>): ParsedCoupon {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const code =
    typeof body.code === "string" && body.code.trim()
      ? body.code.trim().toUpperCase().slice(0, 50)
      : null;
  const discountType = body.discountType;
  if (
    !name ||
    name.length > 100 ||
    (discountType !== "fixed" && discountType !== "percent") ||
    !isNonNegativeInt(body.discountValue) ||
    body.discountValue === 0 ||
    (discountType === "percent" && body.discountValue > 100) ||
    !isNonNegativeInt(body.minSpendMinor ?? 0) ||
    typeof body.isActive !== "boolean"
  ) {
    return { ok: false, error: "請確認優惠券名稱、折抵與期間設定" };
  }
  const optionalInt = (value: unknown) =>
    value == null || value === "" ? null : isNonNegativeInt(value) && value > 0 ? value : undefined;
  const maxDiscount = optionalInt(body.maxDiscountMinor);
  const totalLimit = optionalInt(body.totalLimit);
  const perCustomerLimit = optionalInt(body.perCustomerLimit);
  if (maxDiscount === undefined || totalLimit === undefined || perCustomerLimit === undefined) {
    return { ok: false, error: "請確認優惠券名稱、折抵與期間設定" };
  }
  const optionalTime = (value: unknown) => {
    if (value == null || value === "") return null;
    if (typeof value !== "string") return undefined;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  };
  const startsAt = optionalTime(body.startsAt);
  const endsAt = optionalTime(body.endsAt);
  if (startsAt === undefined || endsAt === undefined) {
    return { ok: false, error: "請確認優惠券名稱、折抵與期間設定" };
  }
  if (startsAt && endsAt && endsAt <= startsAt) {
    return { ok: false, error: "結束時間要晚於開始時間" };
  }
  const scope = normalizeCouponScope({
    scope: body.scope,
    scopeCategoryNames: body.scopeCategoryNames,
    scopeProductIds: body.scopeProductIds,
  });
  if (!scope.ok) return { ok: false, error: scope.error };
  return {
    ok: true,
    scope: scope.value,
    columns: {
      name,
      code,
      discount_type: discountType,
      discount_value: body.discountValue,
      min_spend_minor: body.minSpendMinor ?? 0,
      max_discount_minor: discountType === "percent" ? maxDiscount : null,
      starts_at: startsAt,
      ends_at: endsAt,
      is_active: body.isActive,
      total_limit: totalLimit,
      per_customer_limit: perCustomerLimit,
      scope: scope.value.scope,
      scope_category_names: scope.value.scope_category_names,
      scope_product_ids: scope.value.scope_product_ids,
      updated_at: new Date().toISOString(),
    },
  };
}

/**
 * Selected categories/products must still exist in this organization.
 * A stale category in an exclude scope would silently discount everything,
 * and a stale product id would match nothing, so fail closed with a reason.
 */
async function validateScopeTargets(
  db: ShopDb,
  org: string,
  scope: CouponScopeValue,
): Promise<string | null> {
  if (isProductCouponScope(scope.scope)) {
    let foundCount = 0;
    // Chunked: 500 ids in one in() filter would make an over-long URL.
    for (let from = 0; from < scope.scope_product_ids.length; from += 100) {
      const found = await db
        .from("products")
        .select("id")
        .eq("organization_id", org)
        .in("id", scope.scope_product_ids.slice(from, from + 100));
      if (found.error) return "商品清單暫時無法確認，請稍後再儲存";
      foundCount += found.data.length;
    }
    if (foundCount !== scope.scope_product_ids.length) {
      return "有勾選的商品已不存在，請重新整理後再勾選";
    }
    return null;
  }
  if (isCategoryCouponScope(scope.scope)) {
    const loaded = await loadScopeProducts(db, org);
    if (loaded.error) return "商品分類暫時無法確認，請稍後再儲存";
    if (loaded.truncated) return "商品數量太多，分類暫時無法確認，請聯絡店家管理員";
    const existing = new Set(
      loaded.products.map((product) =>
        normalizeProductCategory(product.category).toLowerCase(),
      ),
    );
    const missing = scope.scope_category_names.filter(
      (name) => !existing.has(name.trim().toLowerCase()),
    );
    if (missing.length > 0) {
      return `分類「${missing.join("、")}」目前沒有商品，請重新勾選分類`;
    }
  }
  return null;
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return shopReject("無效的請求來源", 403);
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return shopReject("無效的請求資料", 400);
  }
  const context = await shopScope(body.organizationId, canManageShop);
  if (context instanceof Response) return context;
  const { db, org } = context;

  if (body.action === "delete") {
    if (!isUuid(body.couponId)) return shopReject("無效優惠券編號", 400);
    const removed = await db
      .from("shop_coupons")
      .delete()
      .eq("organization_id", org)
      .eq("id", body.couponId)
      .select("id")
      .maybeSingle();
    if (removed.error?.code === "23503") {
      return shopReject("這張券已有訂單使用，不能刪除，請改為停用", 409);
    }
    if (removed.error) return shopDbError(removed.error, "優惠券刪除未完成");
    if (!removed.data) return shopReject("找不到這張優惠券", 404);
    return shopResponse({ ok: true });
  }

  if (body.action !== "create" && body.action !== "edit") {
    return shopReject("無效操作", 400);
  }
  const parsed = parseCoupon(body);
  if (!parsed.ok) return shopReject(parsed.error, 400);
  const columns = parsed.columns;
  const scopeError = await validateScopeTargets(db, org, parsed.scope);
  if (scopeError) return shopReject(scopeError, 400);

  const query =
    body.action === "create"
      ? db.from("shop_coupons").insert({ ...columns, organization_id: org })
      : isUuid(body.couponId)
        ? db
            .from("shop_coupons")
            .update(columns)
            .eq("organization_id", org)
            .eq("id", body.couponId)
        : null;
  if (!query) return shopReject("無效優惠券編號", 400);
  const result = await query.select("id").maybeSingle();
  if (result.error?.code === "23505") {
    return shopReject("優惠券代碼已存在，請換一個代碼", 409);
  }
  if (result.error && isCouponScopeMissingError(result.error)) {
    return shopReject(COUPON_SCOPE_NOT_ENABLED_MESSAGE, 409);
  }
  if (result.error?.code === "23514") {
    return shopReject("適用範圍設定有誤，請重新勾選分類或商品", 400);
  }
  if (result.error) return shopDbError(result.error, "優惠券儲存未完成");
  if (!result.data) return shopReject("找不到這張優惠券", 404);
  return shopResponse({ ok: true, id: result.data.id });
}

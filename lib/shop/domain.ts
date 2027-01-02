/**
 * Member shop (cart + delivery + coupons) domain rules.
 * Pure helpers shared by staff API guards and tests. The authoritative
 * money calculation lives in Finance RPC shop_quote_internal; these mirror
 * it for display/validation only and must never be trusted for charging.
 */

export type ShopOrderStatus =
  | "pending_confirmation"
  | "confirmed"
  | "shipped"
  | "completed"
  | "cancelled";
export type ShopPaymentMethod = "cod" | "transfer";
export type ShopPaymentStatus = "unpaid" | "paid" | "refunded";
/** none = 純虛擬訂單免配送（不填地址、運費 0）。 */
export type ShopDeliveryMethod = "convenience" | "home" | "none";
export type ShopFulfillmentType = "physical" | "virtual";
export const normalizeShopFulfillmentType = (value: unknown): ShopFulfillmentType =>
  value === "virtual" ? "virtual" : "physical";
export const SHOP_FULFILLMENT_TYPE_LABEL: Record<ShopFulfillmentType, string> = {
  physical: "實體商品",
  virtual: "虛擬商品",
};
export type ShopOrderAction = "confirm" | "ship" | "complete" | "cancel" | "settle";

export const SHOP_ORDER_STATUS_LABEL: Record<ShopOrderStatus, string> = {
  pending_confirmation: "待確認",
  confirmed: "已確認",
  shipped: "已出貨",
  completed: "已完成",
  cancelled: "已取消",
};

export const SHOP_PAYMENT_METHOD_LABEL: Record<ShopPaymentMethod, string> = {
  cod: "貨到付款",
  transfer: "銀行轉帳",
};

export const SHOP_DELIVERY_METHOD_LABEL: Record<ShopDeliveryMethod, string> = {
  convenience: "超商取貨",
  home: "宅配到府",
  none: "免配送（虛擬商品）",
};

/** Coupon discount mirror of shop_quote_internal (NT$ integers). */
export function couponDiscountMinor(input: {
  discountType: "fixed" | "percent";
  discountValue: number;
  maxDiscountMinor?: number | null;
  subtotalMinor: number;
}): number {
  const subtotal = Math.max(0, Math.floor(input.subtotalMinor));
  if (subtotal === 0 || input.discountValue <= 0) return 0;
  if (input.discountType === "fixed") {
    return Math.min(Math.floor(input.discountValue), subtotal);
  }
  const percent = Math.floor((subtotal * Math.min(input.discountValue, 100)) / 100);
  const cap = input.maxDiscountMinor == null ? subtotal : Math.max(0, input.maxDiscountMinor);
  return Math.min(percent, cap, subtotal);
}

/** Shipping mirror: free when discounted subtotal reaches the threshold. */
export function shippingFeeMinor(input: {
  deliveryMethod: ShopDeliveryMethod;
  homeFeeMinor: number;
  convenienceFeeMinor: number;
  freeShippingThresholdMinor: number | null;
  subtotalMinor: number;
  discountMinor: number;
}): { feeMinor: number; amountToFreeShippingMinor: number | null } {
  // 純虛擬免配送：運費恆 0，也不顯示免運門檻進度。
  if (input.deliveryMethod === "none") {
    return { feeMinor: 0, amountToFreeShippingMinor: null };
  }
  const discounted = Math.max(0, input.subtotalMinor - input.discountMinor);
  const base =
    input.deliveryMethod === "home" ? input.homeFeeMinor : input.convenienceFeeMinor;
  if (input.freeShippingThresholdMinor == null) {
    return { feeMinor: base, amountToFreeShippingMinor: null };
  }
  const remaining = Math.max(0, input.freeShippingThresholdMinor - discounted);
  return {
    feeMinor: remaining === 0 ? 0 : base,
    amountToFreeShippingMinor: remaining,
  };
}

export interface ShopOrderGuardState {
  status: ShopOrderStatus;
  paymentMethod: ShopPaymentMethod;
  paymentStatus: ShopPaymentStatus;
  transactionId: string | null;
  /** none = 純虛擬免配送：不能出貨，確認收款後可直接完成。缺省當實體。 */
  deliveryMethod?: ShopDeliveryMethod | string | null;
}

/**
 * Staff order action guard. Returns a plain reason when blocked, else null.
 * Rules: transfer orders must be paid before shipping; COD may ship first
 * and settle on completion; settled orders cannot cancel (void flow);
 * cancelled/completed are terminal for fulfilment actions.
 */
export function shopOrderActionBlockReason(
  order: ShopOrderGuardState,
  action: ShopOrderAction,
): string | null {
  if (action === "settle") {
    if (order.transactionId || order.paymentStatus === "paid") return null; // idempotent
    if (order.status === "cancelled") return "已取消訂單不能收款";
    return null;
  }
  if (action === "cancel") {
    if (order.status === "cancelled") return null; // idempotent
    if (order.transactionId || order.paymentStatus === "paid") {
      return "已收款結算，請走交易作廢流程，不要直接取消訂單";
    }
    if (order.status === "completed") return "已完成訂單不能取消";
    return null;
  }
  if (order.status === "cancelled") return "訂單已取消";
  if (action === "confirm") {
    return order.status === "pending_confirmation" ? null : "訂單已確認過了";
  }
  if (action === "ship") {
    if (order.deliveryMethod === "none") return "虛擬商品免配送，不用出貨；確認收款後直接完成訂單";
    if (order.status === "pending_confirmation") return "請先確認訂單再出貨";
    if (order.status !== "confirmed") return "訂單目前狀態不能出貨";
    if (order.paymentMethod === "transfer" && order.paymentStatus !== "paid") {
      return "轉帳訂單尚未收款，不能出貨。請先確認收款。";
    }
    return null;
  }
  // complete
  if (order.deliveryMethod === "none") {
    // 純虛擬：確認訂單＋確認收款後直接完成，不經出貨。
    if (order.status === "pending_confirmation") return "請先確認訂單";
    if (order.status !== "confirmed") return "訂單目前狀態不能完成";
    if (order.paymentStatus !== "paid" && !order.transactionId) {
      return "虛擬商品請先確認收款，收款後就能直接完成訂單（不用出貨）";
    }
    return null;
  }
  if (order.status !== "shipped") return "訂單出貨後才能完成";
  return null;
}

/** Next status after a fulfilment action (settle does not move status). */
export function shopOrderNextStatus(
  action: Exclude<ShopOrderAction, "settle">,
): ShopOrderStatus {
  return {
    confirm: "confirmed",
    ship: "shipped",
    complete: "completed",
    cancel: "cancelled",
  }[action] as ShopOrderStatus;
}

export const SHOP_NOT_ENABLED_MESSAGE =
  "購物車尚未啟用，請先在 Finance（the-enjoye-beauty-os）執行「2026-12-17-Finance-會員購物車配送優惠券.sql」";

/** True when a Finance error means the shop SQL has not been applied yet. */
export function isShopNotEnabledError(error: {
  code?: string | null;
  message?: string | null;
} | null | undefined): boolean {
  if (!error) return false;
  // Coupon-scope columns have their own SQL/message; do not misreport them
  // as the whole cart being disabled.
  if (isCouponScopeMissingError(error)) return false;
  const message = error.message ?? "";
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    error.code === "PGRST202" ||
    /shop_(orders|coupons|delivery_settings|order_items|coupon_redemptions|stock_reservations|member_notifications)/.test(
      message,
    ) ||
    /is_shop_visible|image_url|shop_sort|shop_badge/.test(message) ||
    /Could not find the table|relation .* does not exist|schema cache/.test(message)
  );
}

/** Coupon applicable scope (Finance shop_coupons.scope). */
export type CouponScope =
  | "all"
  | "categories"
  | "products"
  | "exclude_categories"
  | "exclude_products";

export const COUPON_SCOPE_OPTIONS: {
  value: CouponScope;
  label: string;
  description: string;
}[] = [
  { value: "all", label: "全部商品", description: "商城所有商品都能用這張券折抵。" },
  {
    value: "categories",
    label: "指定分類",
    description: "只有勾選分類的商品能折抵，其他商品不算。",
  },
  {
    value: "products",
    label: "指定商品",
    description: "只有勾選的商品能折抵，其他商品不算。",
  },
  {
    value: "exclude_categories",
    label: "排除分類",
    description: "勾選分類以外的商品能折抵，勾選分類不算。",
  },
  {
    value: "exclude_products",
    label: "排除商品",
    description: "勾選商品以外的商品能折抵，勾選商品不算。",
  },
];

export const COUPON_SCOPE_LABEL: Record<CouponScope, string> = {
  all: "全部商品",
  categories: "指定分類",
  products: "指定商品",
  exclude_categories: "排除分類",
  exclude_products: "排除商品",
};

export const isCouponScope = (value: unknown): value is CouponScope =>
  value === "all" ||
  value === "categories" ||
  value === "products" ||
  value === "exclude_categories" ||
  value === "exclude_products";

export const isCategoryCouponScope = (scope: CouponScope) =>
  scope === "categories" || scope === "exclude_categories";
export const isProductCouponScope = (scope: CouponScope) =>
  scope === "products" || scope === "exclude_products";

/** Blank product category is shown/matched as 其他, same as the member shop. */
export const normalizeProductCategory = (category: unknown): string =>
  typeof category === "string" && category.trim() ? category.trim() : "其他";

export interface CouponScopeValue {
  scope: CouponScope;
  scope_category_names: string[];
  scope_product_ids: string[];
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;

/**
 * Validate/normalize a coupon scope payload to the Finance DB constraint:
 * all = both arrays empty; category scopes need categories only; product
 * scopes need product ids only (caps 200 / 500). Irrelevant arrays are
 * cleared so switching scope in the form can never send a mixed payload.
 * Missing scope (old clients) means all, matching existing coupons.
 */
export function normalizeCouponScope(input: {
  scope?: unknown;
  scopeCategoryNames?: unknown;
  scopeProductIds?: unknown;
}): { ok: true; value: CouponScopeValue } | { ok: false; error: string } {
  const scope = input.scope ?? "all";
  if (!isCouponScope(scope)) {
    return { ok: false, error: "請選擇優惠券適用範圍" };
  }
  if (scope === "all") {
    return { ok: true, value: { scope, scope_category_names: [], scope_product_ids: [] } };
  }
  if (isCategoryCouponScope(scope)) {
    const raw = input.scopeCategoryNames;
    if (!Array.isArray(raw)) {
      return { ok: false, error: "請至少勾選一個分類" };
    }
    const seen = new Set<string>();
    const names: string[] = [];
    for (const entry of raw) {
      if (typeof entry !== "string" || !entry.trim() || entry.trim().length > 150) {
        return { ok: false, error: "分類名稱格式有誤，請重新勾選分類" };
      }
      const name = entry.trim();
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        names.push(name);
      }
    }
    if (names.length === 0) return { ok: false, error: "請至少勾選一個分類" };
    if (names.length > 200) return { ok: false, error: "分類最多勾選 200 個" };
    return {
      ok: true,
      value: { scope, scope_category_names: names, scope_product_ids: [] },
    };
  }
  const raw = input.scopeProductIds;
  if (!Array.isArray(raw)) {
    return { ok: false, error: "請至少勾選一項商品" };
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || !UUID_PATTERN.test(entry)) {
      return { ok: false, error: "商品格式有誤，請重新勾選商品" };
    }
    const id = entry.toLowerCase();
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  if (ids.length === 0) return { ok: false, error: "請至少勾選一項商品" };
  if (ids.length > 500) return { ok: false, error: "商品最多勾選 500 項" };
  return {
    ok: true,
    value: { scope, scope_category_names: [], scope_product_ids: ids },
  };
}

/** One-line scope summary for coupon lists and order snapshots. */
export function couponScopeSummary(
  scope: unknown,
  categoryNames?: unknown,
  productIds?: unknown,
): string {
  if (!isCouponScope(scope) || scope === "all") return "全部商品";
  if (isCategoryCouponScope(scope)) {
    const names = Array.isArray(categoryNames)
      ? categoryNames.filter(
          (name): name is string => typeof name === "string" && name.trim() !== "",
        )
      : [];
    if (names.length === 0) return COUPON_SCOPE_LABEL[scope];
    const shown = names.slice(0, 3).join("、");
    return `${COUPON_SCOPE_LABEL[scope]}：${shown}${
      names.length > 3 ? `等 ${names.length} 個分類` : ""
    }`;
  }
  const count = Array.isArray(productIds) ? productIds.length : 0;
  return count > 0
    ? `${COUPON_SCOPE_LABEL[scope]} ${count} 項`
    : COUPON_SCOPE_LABEL[scope];
}

/**
 * Summary from shop_orders.coupon_scope_snapshot. Returns null when there
 * is no snapshot (no coupon / order before the scope SQL) so callers show
 * nothing instead of inventing a scope.
 */
export function couponScopeSnapshotSummary(snapshot: unknown): string | null {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return null;
  }
  const record = snapshot as Record<string, unknown>;
  if (!isCouponScope(record.scope)) return null;
  return couponScopeSummary(
    record.scope,
    record.scope_category_names,
    record.scope_product_ids,
  );
}

/** Distinct product categories (blank = 其他, 其他 last) with counts. */
export function deriveCouponCategories(
  products: { category?: unknown }[],
): { name: string; count: number }[] {
  const byKey = new Map<string, { name: string; count: number }>();
  for (const product of products) {
    const name = normalizeProductCategory(product.category);
    const key = name.toLowerCase();
    const existing = byKey.get(key);
    if (existing) existing.count += 1;
    else byKey.set(key, { name, count: 1 });
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.name === "其他") return 1;
    if (b.name === "其他") return -1;
    return a.name.localeCompare(b.name, "zh-Hant");
  });
}

export const COUPON_SCOPE_NOT_ENABLED_MESSAGE =
  "折扣券適用範圍尚未啟用，請先在 Finance（the-enjoye-beauty-os）執行「2026-12-20-Finance-商城折扣券適用範圍.sql」";

/** True when a Finance error means the coupon-scope SQL has not run yet. */
export function isCouponScopeMissingError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    /scope_category_names|scope_product_ids|coupon_scope_snapshot/.test(message) ||
    /'scope' column of 'shop_coupons'/.test(message) ||
    /column .*scope.* does not exist/.test(message)
  );
}

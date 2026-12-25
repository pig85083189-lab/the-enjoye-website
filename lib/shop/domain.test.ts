import { describe, expect, it } from "vitest";
import {
  couponDiscountMinor,
  couponScopeSnapshotSummary,
  couponScopeSummary,
  deriveCouponCategories,
  isCouponScopeMissingError,
  isShopNotEnabledError,
  normalizeCouponScope,
  shippingFeeMinor,
  shopOrderActionBlockReason,
  type ShopOrderGuardState,
} from "./domain";
import {
  canManageShop,
  canReadShopOrders,
  canSettleShopOrder,
} from "@/lib/staff-auth/operational-capabilities";

describe("couponDiscountMinor", () => {
  it("fixed coupon caps at subtotal", () => {
    expect(
      couponDiscountMinor({ discountType: "fixed", discountValue: 100, subtotalMinor: 1500 }),
    ).toBe(100);
    expect(
      couponDiscountMinor({ discountType: "fixed", discountValue: 100, subtotalMinor: 80 }),
    ).toBe(80);
  });
  it("percent coupon floors and respects max cap", () => {
    expect(
      couponDiscountMinor({ discountType: "percent", discountValue: 10, subtotalMinor: 1505 }),
    ).toBe(150);
    expect(
      couponDiscountMinor({
        discountType: "percent",
        discountValue: 50,
        maxDiscountMinor: 200,
        subtotalMinor: 1500,
      }),
    ).toBe(200);
  });
});

describe("shippingFeeMinor", () => {
  const base = {
    homeFeeMinor: 120,
    convenienceFeeMinor: 60,
    freeShippingThresholdMinor: 1500,
  } as const;
  it("charges convenience fee below threshold, after discount", () => {
    expect(
      shippingFeeMinor({
        ...base,
        deliveryMethod: "convenience",
        subtotalMinor: 1500,
        discountMinor: 100,
      }),
    ).toEqual({ feeMinor: 60, amountToFreeShippingMinor: 100 });
  });
  it("free shipping exactly at threshold", () => {
    expect(
      shippingFeeMinor({
        ...base,
        deliveryMethod: "home",
        subtotalMinor: 1600,
        discountMinor: 100,
      }),
    ).toEqual({ feeMinor: 0, amountToFreeShippingMinor: 0 });
  });
  it("none (pure virtual) is always free with no threshold progress", () => {
    expect(
      shippingFeeMinor({
        ...base,
        deliveryMethod: "none",
        subtotalMinor: 500,
        discountMinor: 0,
      }),
    ).toEqual({ feeMinor: 0, amountToFreeShippingMinor: null });
  });
  it("null threshold never free", () => {
    expect(
      shippingFeeMinor({
        ...base,
        freeShippingThresholdMinor: null,
        deliveryMethod: "home",
        subtotalMinor: 99999,
        discountMinor: 0,
      }),
    ).toEqual({ feeMinor: 120, amountToFreeShippingMinor: null });
  });
});

const order = (patch: Partial<ShopOrderGuardState>): ShopOrderGuardState => ({
  status: "confirmed",
  paymentMethod: "cod",
  paymentStatus: "unpaid",
  transactionId: null,
  ...patch,
});

describe("shopOrderActionBlockReason", () => {
  it("transfer unpaid cannot ship, paid can", () => {
    expect(
      shopOrderActionBlockReason(order({ paymentMethod: "transfer" }), "ship"),
    ).toContain("尚未收款");
    expect(
      shopOrderActionBlockReason(
        order({ paymentMethod: "transfer", paymentStatus: "paid", transactionId: "tx" }),
        "ship",
      ),
    ).toBeNull();
  });
  it("COD can ship before payment and settle after completion", () => {
    expect(shopOrderActionBlockReason(order({}), "ship")).toBeNull();
    expect(
      shopOrderActionBlockReason(order({ status: "completed" }), "settle"),
    ).toBeNull();
  });
  it("settled order cannot cancel; cancelled settle blocked", () => {
    expect(
      shopOrderActionBlockReason(
        order({ paymentStatus: "paid", transactionId: "tx" }),
        "cancel",
      ),
    ).toContain("作廢");
    expect(
      shopOrderActionBlockReason(order({ status: "cancelled" }), "settle"),
    ).toContain("已取消");
  });
  it("pure virtual (none) cannot ship; completes after confirm + paid", () => {
    const virtual = { deliveryMethod: "none" as const, paymentMethod: "transfer" as const };
    expect(shopOrderActionBlockReason(order(virtual), "ship")).toContain("不用出貨");
    expect(
      shopOrderActionBlockReason(order({ ...virtual, status: "pending_confirmation", paymentStatus: "paid", transactionId: "tx" }), "complete"),
    ).toContain("先確認訂單");
    expect(shopOrderActionBlockReason(order(virtual), "complete")).toContain("先確認收款");
    expect(
      shopOrderActionBlockReason(order({ ...virtual, paymentStatus: "paid", transactionId: "tx" }), "complete"),
    ).toBeNull();
  });
  it("pending must confirm before ship; complete only after shipped", () => {
    expect(
      shopOrderActionBlockReason(order({ status: "pending_confirmation" }), "ship"),
    ).toContain("先確認");
    expect(shopOrderActionBlockReason(order({}), "complete")).toContain("出貨後");
    expect(shopOrderActionBlockReason(order({ status: "shipped" }), "complete")).toBeNull();
  });
});

describe("shop role guards", () => {
  const actor = (role: string) => ({ role, isActive: true });
  it("OWNER/MANAGER/RECEPTIONIST/STAFF can read orders", () => {
    for (const role of ["OWNER", "MANAGER", "RECEPTIONIST", "STAFF"]) {
      expect(canReadShopOrders(actor(role))).toBe(true);
    }
    expect(canReadShopOrders(actor("ACCOUNTANT"))).toBe(false);
    expect(canReadShopOrders({ role: "OWNER", isActive: false })).toBe(false);
  });
  it("settle/cancel and shop management are OWNER/MANAGER only", () => {
    expect(canSettleShopOrder(actor("MANAGER"))).toBe(true);
    expect(canSettleShopOrder(actor("STAFF"))).toBe(false);
    expect(canManageShop(actor("OWNER"))).toBe(true);
    expect(canManageShop(actor("RECEPTIONIST"))).toBe(false);
  });
});

describe("isShopNotEnabledError", () => {
  it("detects missing table / column errors", () => {
    expect(isShopNotEnabledError({ code: "42P01", message: "relation shop_orders does not exist" })).toBe(true);
    expect(isShopNotEnabledError({ code: "PGRST205", message: "Could not find the table 'public.shop_coupons'" })).toBe(true);
    expect(isShopNotEnabledError({ code: "23505", message: "duplicate key" })).toBe(false);
    expect(isShopNotEnabledError(null)).toBe(false);
  });
});


describe("normalizeCouponScope", () => {
  const productId = "123e4567-e89b-12d3-a456-426614174000";
  it("missing scope and all clear both arrays", () => {
    expect(normalizeCouponScope({})).toEqual({
      ok: true,
      value: { scope: "all", scope_category_names: [], scope_product_ids: [] },
    });
    expect(
      normalizeCouponScope({
        scope: "all",
        scopeCategoryNames: ["精油"],
        scopeProductIds: [productId],
      }),
    ).toEqual({
      ok: true,
      value: { scope: "all", scope_category_names: [], scope_product_ids: [] },
    });
  });
  it("category scopes keep trimmed deduped categories only", () => {
    expect(
      normalizeCouponScope({
        scope: "exclude_categories",
        scopeCategoryNames: [" 精油 ", "精油", "福袋"],
        scopeProductIds: [productId],
      }),
    ).toEqual({
      ok: true,
      value: {
        scope: "exclude_categories",
        scope_category_names: ["精油", "福袋"],
        scope_product_ids: [],
      },
    });
  });
  it("product scopes keep deduped ids only", () => {
    expect(
      normalizeCouponScope({
        scope: "products",
        scopeCategoryNames: ["精油"],
        scopeProductIds: [productId, productId.toUpperCase()],
      }),
    ).toEqual({
      ok: true,
      value: { scope: "products", scope_category_names: [], scope_product_ids: [productId] },
    });
  });
  it("non-all without a selection is rejected with a plain reason", () => {
    expect(normalizeCouponScope({ scope: "categories", scopeCategoryNames: [] })).toEqual({
      ok: false,
      error: "請至少勾選一個分類",
    });
    expect(normalizeCouponScope({ scope: "exclude_products", scopeProductIds: [] })).toEqual({
      ok: false,
      error: "請至少勾選一項商品",
    });
    expect(normalizeCouponScope({ scope: "nope" }).ok).toBe(false);
    expect(
      normalizeCouponScope({ scope: "products", scopeProductIds: ["not-a-uuid"] }).ok,
    ).toBe(false);
  });
});

describe("coupon scope summary / categories / snapshot", () => {
  it("summarizes each scope for lists", () => {
    expect(couponScopeSummary("all", [], [])).toBe("全部商品");
    expect(couponScopeSummary(undefined)).toBe("全部商品");
    expect(couponScopeSummary("categories", ["精油", "福袋"], [])).toBe(
      "指定分類：精油、福袋",
    );
    expect(couponScopeSummary("exclude_products", [], ["a", "b", "c"])).toBe(
      "排除商品 3 項",
    );
    expect(
      couponScopeSummary("exclude_categories", ["a", "b", "c", "d"], []),
    ).toBe("排除分類：a、b、c等 4 個分類");
  });
  it("blank category becomes 其他 and sorts last", () => {
    expect(
      deriveCouponCategories([
        { category: "精油" },
        { category: " " },
        { category: null },
        { category: "精油" },
        { category: "福袋" },
      ]),
    ).toEqual([
      { name: "福袋", count: 1 },
      { name: "精油", count: 2 },
      { name: "其他", count: 2 },
    ]);
  });
  it("snapshot summary is null without a real snapshot", () => {
    expect(couponScopeSnapshotSummary({})).toBeNull();
    expect(couponScopeSnapshotSummary(null)).toBeNull();
    expect(
      couponScopeSnapshotSummary({
        scope: "categories",
        scope_category_names: ["精油"],
        scope_product_ids: [],
      }),
    ).toBe("指定分類：精油");
  });
  it("scope-column errors are not reported as cart-not-enabled", () => {
    const error = {
      code: "PGRST204",
      message:
        "Could not find the 'scope_category_names' column of 'shop_coupons' in the schema cache",
    };
    expect(isCouponScopeMissingError(error)).toBe(true);
    expect(isShopNotEnabledError(error)).toBe(false);
  });
});

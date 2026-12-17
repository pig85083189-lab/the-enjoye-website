import { describe, expect, it } from "vitest";
import {
  couponDiscountMinor,
  isShopNotEnabledError,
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

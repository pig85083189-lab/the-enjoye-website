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
export type ShopDeliveryMethod = "convenience" | "home";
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
    if (order.status === "pending_confirmation") return "請先確認訂單再出貨";
    if (order.status !== "confirmed") return "訂單目前狀態不能出貨";
    if (order.paymentMethod === "transfer" && order.paymentStatus !== "paid") {
      return "轉帳訂單尚未收款，不能出貨。請先確認收款。";
    }
    return null;
  }
  // complete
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

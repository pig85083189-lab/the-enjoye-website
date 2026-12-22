"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { ShopStyleSettings } from "./ShopStyleSettings";
import {
  COUPON_SCOPE_OPTIONS,
  SHOP_DELIVERY_METHOD_LABEL,
  SHOP_ORDER_STATUS_LABEL,
  SHOP_PAYMENT_METHOD_LABEL,
  couponScopeSnapshotSummary,
  couponScopeSummary,
  deriveCouponCategories,
  isCategoryCouponScope,
  isProductCouponScope,
  normalizeProductCategory,
  type CouponScope,
  type ShopOrderStatus,
} from "@/lib/shop/domain";
import { formatVariantSnapshot } from "@/lib/products/shop-variants";

type OrderItem = {
  id: string;
  name_snapshot: string;
  image_url: string | null;
  unit_price_minor: number;
  quantity: number;
  line_total_minor: number;
  is_designated_bag: boolean;
  variant_snapshot?: unknown;
  fulfillment_type?: string | null;
};
type Order = {
  id: string;
  order_number: string;
  status: ShopOrderStatus;
  payment_method: "cod" | "transfer";
  payment_status: "unpaid" | "paid" | "refunded";
  subtotal_minor: number;
  discount_minor: number;
  shipping_fee_minor: number;
  total_minor: number;
  coupon_name: string | null;
  coupon_code: string | null;
  coupon_scope_snapshot?: unknown;
  delivery_method: "convenience" | "home" | "none";
  recipient_name: string | null;
  recipient_phone: string | null;
  postal_code: string | null;
  address: string | null;
  store_name: string | null;
  note: string | null;
  transaction_id: string | null;
  tracking_no: string | null;
  cancel_reason: string | null;
  created_at: string;
  customer_name: string | null;
  customer_phone: string | null;
  items: OrderItem[];
};
type Coupon = {
  id: string;
  name: string;
  code: string | null;
  discount_type: "fixed" | "percent";
  discount_value: number;
  min_spend_minor: number;
  max_discount_minor: number | null;
  starts_at: string | null;
  ends_at: string | null;
  is_active: boolean;
  total_limit: number | null;
  per_customer_limit: number | null;
  scope?: CouponScope;
  scope_category_names?: string[];
  scope_product_ids?: string[];
  used_count: number;
};
type ScopeProduct = {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  price_minor: number;
  is_active: boolean;
  is_shop_visible: boolean;
};
type Settings = {
  location_id: string | null;
  is_open: boolean;
  home_shipping_fee_minor: number;
  convenience_shipping_fee_minor: number;
  free_shipping_threshold_minor: number | null;
  cod_enabled: boolean;
  transfer_enabled: boolean;
  transfer_instructions: string | null;
};
type LocationOption = { id: string; appId: string; name: string };

const fmt = (value: number) => `NT$${Number(value).toLocaleString("zh-TW")}`;
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const inputCls =
  "mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text bg-surface";
const btnCls =
  "inline-flex min-h-11 items-center justify-center rounded-full px-4 text-[13px] font-medium disabled:opacity-50";
const primaryBtn = `${btnCls} bg-[#7a1f2b] text-white`;
const outlineBtn = `${btnCls} border border-border bg-surface text-text`;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...init });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "操作未完成") as Error & {
      shopNotEnabled?: boolean;
    };
    error.shopNotEnabled = data.shopNotEnabled === true;
    throw error;
  }
  return data as T;
}

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "", label: "全部" },
  { value: "pending_confirmation", label: "待確認" },
  { value: "confirmed", label: "已確認" },
  { value: "shipped", label: "已出貨" },
  { value: "completed", label: "已完成" },
  { value: "cancelled", label: "已取消" },
];

const EMPTY_COUPON_FORM = {
  id: "",
  name: "",
  code: "",
  discountType: "fixed" as "fixed" | "percent",
  discountValue: "",
  minSpendMinor: "0",
  maxDiscountMinor: "",
  startsAt: "",
  endsAt: "",
  isActive: true,
  totalLimit: "",
  perCustomerLimit: "",
  scope: "all" as CouponScope,
  scopeCategoryNames: [] as string[],
  scopeProductIds: [] as string[],
};

export function ShopOrdersPageClient() {
  const { organization, currentLocation, locations: orgLocations, membership } =
    useOrganization();
  const organizationId = organization.id;
  const canManage = membership?.role === "OWNER" || membership?.role === "MANAGER";
  const [tab, setTab] = useState<"orders" | "coupons" | "settings" | "style">("orders");
  const [notEnabled, setNotEnabled] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);

  const [orders, setOrders] = useState<Order[]>([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [tracking, setTracking] = useState<Record<string, string>>({});
  const [cancelReason, setCancelReason] = useState<Record<string, string>>({});
  const [orderBusy, setOrderBusy] = useState<string | null>(null);
  const [orderMsg, setOrderMsg] = useState<Record<string, { ok: boolean; text: string }>>({});

  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [scopeProducts, setScopeProducts] = useState<ScopeProduct[]>([]);
  const [scopeProductsTruncated, setScopeProductsTruncated] = useState(false);
  const [couponForm, setCouponForm] = useState(EMPTY_COUPON_FORM);
  const [categorySearch, setCategorySearch] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [scopeError, setScopeError] = useState("");
  const [couponBusy, setCouponBusy] = useState(false);
  const [couponMsg, setCouponMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [settings, setSettings] = useState<Settings>({
    location_id: null,
    is_open: false,
    home_shipping_fee_minor: 120,
    convenience_shipping_fee_minor: 60,
    free_shipping_threshold_minor: 1500,
    cod_enabled: true,
    transfer_enabled: true,
    transfer_instructions: null,
  });
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!organizationId || organizationId === "ssr" || organizationId === "none") return;
    setLoading(true);
    setLoadError("");
    try {
      const query = `organizationId=${encodeURIComponent(organizationId)}`;
      const [orderData, couponData, settingsData] = await Promise.all([
        api<{ orders: Order[] }>(
          `/api/staff/shop/orders?${query}${statusFilter ? `&status=${statusFilter}` : ""}`,
        ),
        api<{
          coupons: Coupon[];
          scopeProducts?: ScopeProduct[];
          scopeProductsTruncated?: boolean;
        }>(`/api/staff/shop/coupons?${query}`),
        api<{ settings: Settings | null; locations: LocationOption[] }>(
          `/api/staff/shop/settings?${query}`,
        ),
      ]);
      setOrders(orderData.orders);
      setCoupons(couponData.coupons);
      setScopeProducts(couponData.scopeProducts ?? []);
      setScopeProductsTruncated(couponData.scopeProductsTruncated === true);
      setLocations(settingsData.locations);
      if (settingsData.settings) setSettings(settingsData.settings);
      setNotEnabled("");
    } catch (error) {
      const err = error as Error & { shopNotEnabled?: boolean };
      if (err.shopNotEnabled) setNotEnabled(err.message);
      else setLoadError(err.message || "讀取失敗");
    } finally {
      setLoading(false);
    }
  }, [organizationId, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function orderAction(order: Order, action: string) {
    const confirmText: Record<string, string> = {
      settle:
        order.payment_method === "cod"
          ? `確認已收到貨到付款 ${fmt(order.total_minor)}？會建交易並扣庫存。`
          : `確認已收到轉帳 ${fmt(order.total_minor)}？會建交易並扣庫存。`,
      cancel: `確定取消訂單 ${order.order_number}？庫存預留與優惠券會釋放。`,
      complete:
        order.payment_method === "cod" && order.payment_status !== "paid" && canManage
          ? `訂單完成並確認收到貨到付款 ${fmt(order.total_minor)}？`
          : `確定訂單 ${order.order_number} 已完成？`,
    };
    if (confirmText[action] && !window.confirm(confirmText[action])) return;
    setOrderBusy(order.id + action);
    setOrderMsg((prev) => ({ ...prev, [order.id]: { ok: true, text: "" } }));
    try {
      const post = (act: string, extra: object = {}) =>
        api(`/api/staff/shop/orders/${order.id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId, action: act, ...extra }),
        });
      if (action === "ship") await post("ship", { trackingNo: tracking[order.id] ?? "" });
      else if (action === "cancel") await post("cancel", { reason: cancelReason[order.id] ?? "" });
      else if (
        action === "complete" &&
        order.payment_method === "cod" &&
        order.payment_status !== "paid" &&
        canManage
      ) {
        await post("complete");
        await post("settle");
      } else await post(action);
      setOrderMsg((prev) => ({
        ...prev,
        [order.id]: { ok: true, text: "已更新" },
      }));
      await load();
    } catch (error) {
      setOrderMsg((prev) => ({
        ...prev,
        [order.id]: {
          ok: false,
          text: error instanceof Error ? error.message : "操作未完成",
        },
      }));
    } finally {
      setOrderBusy(null);
    }
  }


  // Categories come from Finance products.category (blank = 其他), the same
  // names the coupon matches on — not the manual shop-style categories.
  // Selected categories with no current product stay visible so an existing
  // coupon can be reviewed/unticked instead of silently losing its scope.
  const scopeCategories = useMemo(() => {
    const derived = deriveCouponCategories(scopeProducts);
    const known = new Set(derived.map((c) => c.name.toLowerCase()));
    for (const name of couponForm.scopeCategoryNames) {
      if (!known.has(name.toLowerCase())) derived.push({ name, count: 0 });
    }
    return derived;
  }, [scopeProducts, couponForm.scopeCategoryNames]);
  const filteredCategories = scopeCategories.filter((category) =>
    category.name.toLowerCase().includes(categorySearch.trim().toLowerCase()),
  );
  const scopeProductById = useMemo(
    () => new Map(scopeProducts.map((product) => [product.id, product])),
    [scopeProducts],
  );
  const filteredScopeProducts = useMemo(() => {
    const keyword = productSearch.trim().toLowerCase();
    if (!keyword) return scopeProducts;
    return scopeProducts.filter((product) =>
      [product.name, product.sku ?? "", normalizeProductCategory(product.category)]
        .join(" ")
        .toLowerCase()
        .includes(keyword),
    );
  }, [scopeProducts, productSearch]);

  function toggleScopeCategory(name: string, checked: boolean) {
    setScopeError("");
    setCouponForm((prev) => {
      const rest = prev.scopeCategoryNames.filter(
        (entry) => entry.toLowerCase() !== name.toLowerCase(),
      );
      if (!checked) return { ...prev, scopeCategoryNames: rest };
      if (rest.length >= 200) {
        setScopeError("分類最多勾選 200 個");
        return prev;
      }
      return { ...prev, scopeCategoryNames: [...rest, name] };
    });
  }

  function toggleScopeProduct(id: string, checked: boolean) {
    setScopeError("");
    setCouponForm((prev) => {
      const rest = prev.scopeProductIds.filter((entry) => entry !== id);
      if (!checked) return { ...prev, scopeProductIds: rest };
      if (rest.length >= 500) {
        setScopeError("商品最多勾選 500 項");
        return prev;
      }
      return { ...prev, scopeProductIds: [...rest, id] };
    });
  }

  function resetCouponForm() {
    setCouponForm(EMPTY_COUPON_FORM);
    setCategorySearch("");
    setProductSearch("");
    setScopeError("");
  }

  async function saveCoupon() {
    if (
      isCategoryCouponScope(couponForm.scope) &&
      couponForm.scopeCategoryNames.length === 0
    ) {
      setScopeError("請至少勾選一個分類，才能儲存");
      setCouponMsg({ ok: false, text: "請至少勾選一個分類，才能儲存" });
      return;
    }
    if (
      isProductCouponScope(couponForm.scope) &&
      couponForm.scopeProductIds.length === 0
    ) {
      setScopeError("請至少勾選一項商品，才能儲存");
      setCouponMsg({ ok: false, text: "請至少勾選一項商品，才能儲存" });
      return;
    }
    setScopeError("");
    setCouponBusy(true);
    setCouponMsg(null);
    try {
      await api("/api/staff/shop/coupons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          action: couponForm.id ? "edit" : "create",
          couponId: couponForm.id || undefined,
          name: couponForm.name,
          code: couponForm.code,
          discountType: couponForm.discountType,
          discountValue: Number(couponForm.discountValue),
          minSpendMinor: Number(couponForm.minSpendMinor || 0),
          maxDiscountMinor: couponForm.maxDiscountMinor
            ? Number(couponForm.maxDiscountMinor)
            : null,
          startsAt: couponForm.startsAt || null,
          endsAt: couponForm.endsAt || null,
          isActive: couponForm.isActive,
          totalLimit: couponForm.totalLimit ? Number(couponForm.totalLimit) : null,
          perCustomerLimit: couponForm.perCustomerLimit
            ? Number(couponForm.perCustomerLimit)
            : null,
          scope: couponForm.scope,
          // Only the array for the chosen scope is sent; the other stays
          // empty so the DB scope constraint always holds.
          scopeCategoryNames: isCategoryCouponScope(couponForm.scope)
            ? couponForm.scopeCategoryNames
            : [],
          scopeProductIds: isProductCouponScope(couponForm.scope)
            ? couponForm.scopeProductIds
            : [],
        }),
      });
      setCouponMsg({
        ok: true,
        text: `優惠券已儲存（適用範圍：${couponScopeSummary(
          couponForm.scope,
          couponForm.scopeCategoryNames,
          couponForm.scopeProductIds,
        )}）`,
      });
      resetCouponForm();
      await load();
    } catch (error) {
      setCouponMsg({
        ok: false,
        text: error instanceof Error ? error.message : "儲存未完成",
      });
    } finally {
      setCouponBusy(false);
    }
  }

  async function deleteCoupon(coupon: Coupon) {
    if (!window.confirm(`確定刪除優惠券「${coupon.name}」？`)) return;
    setCouponBusy(true);
    try {
      await api("/api/staff/shop/coupons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, action: "delete", couponId: coupon.id }),
      });
      setCouponMsg({ ok: true, text: "優惠券已刪除" });
      await load();
    } catch (error) {
      setCouponMsg({
        ok: false,
        text: error instanceof Error ? error.message : "刪除未完成",
      });
    } finally {
      setCouponBusy(false);
    }
  }

  async function saveSettings() {
    setSettingsBusy(true);
    setSettingsMsg(null);
    try {
      await api("/api/staff/shop/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          isOpen: settings.is_open,
          locationId: settings.location_id,
          homeShippingFeeMinor: Number(settings.home_shipping_fee_minor),
          convenienceShippingFeeMinor: Number(settings.convenience_shipping_fee_minor),
          freeShippingThresholdMinor:
            settings.free_shipping_threshold_minor == null ||
            String(settings.free_shipping_threshold_minor) === ""
              ? null
              : Number(settings.free_shipping_threshold_minor),
          codEnabled: settings.cod_enabled,
          transferEnabled: settings.transfer_enabled,
          transferInstructions: settings.transfer_instructions ?? "",
        }),
      });
      setSettingsMsg({ ok: true, text: "配送設定已儲存，重新整理後仍會保留" });
      await load();
    } catch (error) {
      setSettingsMsg({
        ok: false,
        text: error instanceof Error ? error.message : "儲存未完成",
      });
    } finally {
      setSettingsBusy(false);
    }
  }

  if (notEnabled) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-6">
        <h1 className="text-[18px] font-semibold text-text">商城訂單</h1>
        <div className="mt-4 rounded-2xl border border-border bg-surface p-4">
          <p className="text-[14px] leading-relaxed text-text">{notEnabled}</p>
          <p className="mt-2 text-[13px] text-secondary-text">
            SQL 執行完成前，客人不能下單，這裡也不會顯示假訂單。
          </p>
          <button type="button" className={`${outlineBtn} mt-3`} onClick={() => void load()}>
            重新讀取
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6">
      <h1 className="text-[18px] font-semibold text-text">商城訂單</h1>
      <p className="mt-1 text-[13px] text-secondary-text">
        會員購物車訂單・實體人工出貨・虛擬免配送（只能銀行轉帳）・貨到付款／銀行轉帳（未串信用卡與物流）
      </p>

      <div className="mt-4 grid grid-cols-2 gap-2 min-[480px]:grid-cols-4" role="tablist" aria-label="商城管理分頁">
        {(
          [
            ["orders", "訂單"],
            ["coupons", "優惠券"],
            ["settings", "配送設定"],
            ["style", "商城樣式"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={`${btnCls} ${
              tab === value
                ? "bg-[#7a1f2b] text-white"
                : "border border-border bg-surface text-text"
            }`}
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {loadError ? (
        <p className="mt-3 text-[13px] text-danger" role="alert">
          {loadError}
        </p>
      ) : null}
      {loading ? <p className="mt-4 text-[13px] text-secondary-text">讀取中…</p> : null}

      {tab === "orders" && !loading ? (
        <div className="mt-4">
          <div className="flex flex-wrap gap-2">
            {STATUS_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                className={`${btnCls} ${
                  statusFilter === filter.value
                    ? "bg-[#7a1f2b] text-white"
                    : "border border-border bg-surface text-text"
                }`}
                onClick={() => setStatusFilter(filter.value)}
              >
                {filter.label}
              </button>
            ))}
          </div>
          {orders.length === 0 ? (
            <p className="mt-6 text-[14px] text-secondary-text">目前沒有符合的訂單。</p>
          ) : (
            <div className="mt-4 space-y-3">
              {orders.map((order) => {
                const expanded = expandedId === order.id;
                const msg = orderMsg[order.id];
                const busy = (action: string) => orderBusy === order.id + action;
                return (
                  <article
                    key={order.id}
                    className="rounded-2xl border border-border bg-surface p-4"
                  >
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-start justify-between gap-3 text-left"
                      onClick={() => setExpandedId(expanded ? null : order.id)}
                      aria-expanded={expanded}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[14px] font-semibold text-text">
                          {order.order_number}
                        </span>
                        <span className="mt-0.5 block text-[12px] text-secondary-text">
                          {order.customer_name ?? order.recipient_name ?? "會員"}・
                          {fmtTime(order.created_at)}・
                          {SHOP_DELIVERY_METHOD_LABEL[order.delivery_method]}・
                          {SHOP_PAYMENT_METHOD_LABEL[order.payment_method]}
                          {order.payment_status === "paid" ? "（已收款）" : "（未收款）"}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-[15px] font-semibold tabular-nums text-text">
                          {fmt(order.total_minor)}
                        </span>
                        <span className="mt-0.5 inline-block rounded-full bg-[#F8F1E8] px-2 py-0.5 text-[11px] font-medium text-[#A67C3D]">
                          {SHOP_ORDER_STATUS_LABEL[order.status]}
                        </span>
                      </span>
                    </button>

                    {expanded ? (
                      <div className="mt-3 border-t border-border pt-3">
                        <ul className="space-y-1.5">
                          {order.items.map((item) => (
                            <li
                              key={item.id}
                              className="flex items-center justify-between gap-2 text-[13px] text-text"
                            >
                              <span className="min-w-0">
                                <span className="block truncate">
                                  {item.name_snapshot}
                                  {item.is_designated_bag ? "（福袋）" : ""}
                                  {item.fulfillment_type === "virtual" ? "（虛擬商品・免配送）" : ""} × {item.quantity}
                                </span>
                                {formatVariantSnapshot(item.variant_snapshot) ? (
                                  <span className="block truncate text-[12px] text-secondary-text">
                                    規格：{formatVariantSnapshot(item.variant_snapshot)}
                                  </span>
                                ) : null}
                              </span>
                              <span className="shrink-0 tabular-nums">
                                {fmt(item.line_total_minor)}
                              </span>
                            </li>
                          ))}
                        </ul>
                        <dl className="mt-3 space-y-1 text-[13px] text-secondary-text">
                          <div className="flex justify-between">
                            <dt>商品小計</dt>
                            <dd className="tabular-nums">{fmt(order.subtotal_minor)}</dd>
                          </div>
                          {order.discount_minor > 0 ? (
                            <div className="flex justify-between">
                              <dt>
                                優惠券{order.coupon_name ? `（${order.coupon_name}` : ""}
                                {order.coupon_code ? ` ${order.coupon_code}` : ""}
                                {order.coupon_name ? "）" : ""}
                              </dt>
                              <dd className="tabular-nums">-{fmt(order.discount_minor)}</dd>
                            </div>
                          ) : null}
                          {couponScopeSnapshotSummary(order.coupon_scope_snapshot) ? (
                            <div className="flex justify-between gap-3">
                              <dt className="shrink-0">券適用範圍</dt>
                              <dd className="text-right">
                                {couponScopeSnapshotSummary(order.coupon_scope_snapshot)}
                              </dd>
                            </div>
                          ) : null}
                          <div className="flex justify-between">
                            <dt>運費</dt>
                            <dd className="tabular-nums">
                              {order.shipping_fee_minor === 0
                                ? "免運"
                                : fmt(order.shipping_fee_minor)}
                            </dd>
                          </div>
                          <div className="flex justify-between font-semibold text-text">
                            <dt>應收總額</dt>
                            <dd className="tabular-nums">{fmt(order.total_minor)}</dd>
                          </div>
                        </dl>
                        <p className="mt-3 text-[13px] leading-relaxed text-text">
                          {order.delivery_method === "none" ? (
                            <>免配送（虛擬商品）：不用出貨，確認收款後直接完成訂單
                              {order.recipient_name ? <><br />會員：{order.recipient_name}{order.recipient_phone ? `・${order.recipient_phone}` : ""}</> : null}
                            </>
                          ) : (<>
                          收件：{order.recipient_name}・{order.recipient_phone}
                          <br />
                          {order.delivery_method === "home" ? (
                            `地址：${order.postal_code ?? ""} ${order.address ?? ""}`
                          ) : (
                            <>
                              取貨門市：{order.store_name ?? ""}
                              {order.address && order.address.trim() ? (
                                <>
                                  <br />
                                  門市地址：{order.address.trim()}
                                </>
                              ) : null}
                            </>
                          )}
                          </>)}
                          {order.note ? (
                            <>
                              <br />
                              備註：{order.note}
                            </>
                          ) : null}
                          {order.tracking_no ? (
                            <>
                              <br />
                              物流單號（人工出貨）：{order.tracking_no}
                            </>
                          ) : null}
                          {order.cancel_reason ? (
                            <>
                              <br />
                              取消原因：{order.cancel_reason}
                            </>
                          ) : null}
                        </p>

                        {order.status === "confirmed" && order.delivery_method !== "none" ? (
                          <label className="mt-3 block text-[12px] text-secondary-text">
                            物流單號（人工出貨，可留空）
                            <input
                              className={inputCls}
                              value={tracking[order.id] ?? ""}
                              onChange={(event) =>
                                setTracking((prev) => ({
                                  ...prev,
                                  [order.id]: event.target.value,
                                }))
                              }
                            />
                          </label>
                        ) : null}
                        {canManage &&
                        order.status !== "cancelled" &&
                        order.status !== "completed" &&
                        !order.transaction_id ? (
                          <label className="mt-3 block text-[12px] text-secondary-text">
                            取消原因（要取消時填）
                            <input
                              className={inputCls}
                              value={cancelReason[order.id] ?? ""}
                              onChange={(event) =>
                                setCancelReason((prev) => ({
                                  ...prev,
                                  [order.id]: event.target.value,
                                }))
                              }
                            />
                          </label>
                        ) : null}

                        <div className="mt-3 flex flex-wrap gap-2">
                          {order.status === "pending_confirmation" ? (
                            <button
                              type="button"
                              className={primaryBtn}
                              disabled={busy("confirm")}
                              onClick={() => void orderAction(order, "confirm")}
                            >
                              {busy("confirm") ? "處理中…" : "確認訂單"}
                            </button>
                          ) : null}
                          {order.status === "confirmed" && order.delivery_method !== "none" ? (
                            <button
                              type="button"
                              className={primaryBtn}
                              disabled={busy("ship")}
                              onClick={() => void orderAction(order, "ship")}
                            >
                              {busy("ship") ? "處理中…" : "出貨（人工）"}
                            </button>
                          ) : null}
                          {order.status === "shipped" || (order.status === "confirmed" && order.delivery_method === "none") ? (
                            <button
                              type="button"
                              className={primaryBtn}
                              disabled={busy("complete")}
                              onClick={() => void orderAction(order, "complete")}
                            >
                              {busy("complete")
                                ? "處理中…"
                                : order.payment_method === "cod" &&
                                    order.payment_status !== "paid" &&
                                    canManage
                                  ? "完成並確認收款"
                                  : "完成訂單"}
                            </button>
                          ) : null}
                          {canManage &&
                          order.payment_status !== "paid" &&
                          order.status !== "cancelled" ? (
                            <button
                              type="button"
                              className={outlineBtn}
                              disabled={busy("settle")}
                              onClick={() => void orderAction(order, "settle")}
                            >
                              {busy("settle") ? "處理中…" : "確認收款"}
                            </button>
                          ) : null}
                          {canManage &&
                          !order.transaction_id &&
                          order.status !== "cancelled" &&
                          order.status !== "completed" ? (
                            <button
                              type="button"
                              className={outlineBtn}
                              disabled={busy("cancel")}
                              onClick={() => void orderAction(order, "cancel")}
                            >
                              {busy("cancel") ? "處理中…" : "取消訂單"}
                            </button>
                          ) : null}
                        </div>
                        {!canManage && order.payment_status !== "paid" ? (
                          <p className="mt-2 text-[12px] text-secondary-text">
                            確認收款與取消訂單請主管處理。
                          </p>
                        ) : null}
                        {order.payment_method === "transfer" &&
                        order.payment_status !== "paid" &&
                        order.status === "confirmed" ? (
                          <p className="mt-2 text-[12px] text-secondary-text">
                            {order.delivery_method === "none"
                              ? "虛擬商品免配送：先確認收款，收款後按「完成訂單」即可，不用出貨。"
                              : "轉帳訂單要先確認收款才能出貨。"}
                          </p>
                        ) : null}
                        {msg?.text ? (
                          <p
                            className={`mt-2 text-[13px] ${msg.ok ? "text-[#5C7F66]" : "text-danger"}`}
                            role={msg.ok ? undefined : "alert"}
                          >
                            {msg.text}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {tab === "coupons" && !loading ? (
        <div className="mt-4 space-y-4">
          <div className="space-y-3">
            {coupons.length === 0 ? (
              <p className="text-[14px] text-secondary-text">還沒有優惠券。</p>
            ) : (
              coupons.map((coupon) => (
                <article
                  key={coupon.id}
                  className="rounded-2xl border border-border bg-surface p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-semibold text-text">
                        {coupon.name}
                        {coupon.is_active ? "" : "（停用）"}
                      </p>
                      <p className="mt-1 text-[12px] leading-relaxed text-secondary-text">
                        {coupon.code ? `代碼 ${coupon.code}` : "自動套用（客人不用輸入）"}・
                        {coupon.discount_type === "fixed"
                          ? `折 ${fmt(coupon.discount_value)}`
                          : `折 ${coupon.discount_value}%${
                              coupon.max_discount_minor
                                ? `，上限 ${fmt(coupon.max_discount_minor)}`
                                : ""
                            }`}
                        ・滿 {fmt(coupon.min_spend_minor)} 可用・已用 {coupon.used_count}
                        {coupon.total_limit ? `/${coupon.total_limit}` : ""} 張
                        {coupon.per_customer_limit
                          ? `・每人限 ${coupon.per_customer_limit} 張`
                          : ""}
                      </p>
                      <p className="mt-1 text-[12px] font-medium leading-relaxed text-[#7a1f2b]">
                        適用範圍：
                        {couponScopeSummary(
                          coupon.scope,
                          coupon.scope_category_names,
                          coupon.scope_product_ids,
                        )}
                      </p>
                    </div>
                  </div>
                  {canManage ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={outlineBtn}
                        onClick={() => {
                          setCategorySearch("");
                          setProductSearch("");
                          setScopeError("");
                          setCouponMsg(null);
                          setCouponForm({
                            id: coupon.id,
                            name: coupon.name,
                            code: coupon.code ?? "",
                            discountType: coupon.discount_type,
                            discountValue: String(coupon.discount_value),
                            minSpendMinor: String(coupon.min_spend_minor),
                            maxDiscountMinor: coupon.max_discount_minor
                              ? String(coupon.max_discount_minor)
                              : "",
                            startsAt: toLocalInput(coupon.starts_at),
                            endsAt: toLocalInput(coupon.ends_at),
                            isActive: coupon.is_active,
                            totalLimit: coupon.total_limit ? String(coupon.total_limit) : "",
                            perCustomerLimit: coupon.per_customer_limit
                              ? String(coupon.per_customer_limit)
                              : "",
                            scope: coupon.scope ?? "all",
                            scopeCategoryNames: coupon.scope_category_names ?? [],
                            scopeProductIds: coupon.scope_product_ids ?? [],
                          });
                        }}
                      >
                        編輯
                      </button>
                      <button
                        type="button"
                        className={outlineBtn}
                        disabled={couponBusy}
                        onClick={() => void deleteCoupon(coupon)}
                      >
                        刪除
                      </button>
                    </div>
                  ) : null}
                </article>
              ))
            )}
          </div>

          {canManage ? (
            <section className="rounded-2xl border border-border bg-surface p-4">
              <h2 className="text-[15px] font-semibold text-text">
                {couponForm.id ? "編輯優惠券" : "新增優惠券"}
              </h2>
              <div className="mt-3 grid gap-3">
                <label className="text-[12px] text-secondary-text">
                  名稱 *
                  <input
                    className={inputCls}
                    value={couponForm.name}
                    onChange={(e) => setCouponForm({ ...couponForm, name: e.target.value })}
                    placeholder="例：滿千折百"
                  />
                </label>
                <label className="text-[12px] text-secondary-text">
                  代碼（留空 = 自動套用，客人不用輸入）
                  <input
                    className={inputCls}
                    value={couponForm.code}
                    onChange={(e) => setCouponForm({ ...couponForm, code: e.target.value })}
                    placeholder="例：SAVE10"
                  />
                </label>
                <div className="grid gap-3 min-[480px]:grid-cols-2">
                  <label className="text-[12px] text-secondary-text">
                    折抵方式
                    <select
                      className={inputCls}
                      value={couponForm.discountType}
                      onChange={(e) =>
                        setCouponForm({
                          ...couponForm,
                          discountType: e.target.value as "fixed" | "percent",
                        })
                      }
                    >
                      <option value="fixed">折固定金額</option>
                      <option value="percent">折百分比</option>
                    </select>
                  </label>
                  <label className="text-[12px] text-secondary-text">
                    {couponForm.discountType === "fixed" ? "折抵金額（NT$）*" : "折抵百分比（%）*"}
                    <input
                      className={inputCls}
                      value={couponForm.discountValue}
                      onChange={(e) =>
                        setCouponForm({ ...couponForm, discountValue: e.target.value })
                      }
                      inputMode="numeric"
                    />
                  </label>
                  <label className="text-[12px] text-secondary-text">
                    滿額門檻（NT$，0 = 不限）
                    <input
                      className={inputCls}
                      value={couponForm.minSpendMinor}
                      onChange={(e) =>
                        setCouponForm({ ...couponForm, minSpendMinor: e.target.value })
                      }
                      inputMode="numeric"
                    />
                  </label>
                  {couponForm.discountType === "percent" ? (
                    <label className="text-[12px] text-secondary-text">
                      折抵上限（NT$，可留空）
                      <input
                        className={inputCls}
                        value={couponForm.maxDiscountMinor}
                        onChange={(e) =>
                          setCouponForm({ ...couponForm, maxDiscountMinor: e.target.value })
                        }
                        inputMode="numeric"
                      />
                    </label>
                  ) : null}
                  <label className="text-[12px] text-secondary-text">
                    開始時間（可留空）
                    <input
                      type="datetime-local"
                      className={inputCls}
                      value={couponForm.startsAt}
                      onChange={(e) =>
                        setCouponForm({ ...couponForm, startsAt: e.target.value })
                      }
                    />
                  </label>
                  <label className="text-[12px] text-secondary-text">
                    結束時間（可留空）
                    <input
                      type="datetime-local"
                      className={inputCls}
                      value={couponForm.endsAt}
                      onChange={(e) => setCouponForm({ ...couponForm, endsAt: e.target.value })}
                    />
                  </label>
                  <label className="text-[12px] text-secondary-text">
                    總量限制（可留空）
                    <input
                      className={inputCls}
                      value={couponForm.totalLimit}
                      onChange={(e) =>
                        setCouponForm({ ...couponForm, totalLimit: e.target.value })
                      }
                      inputMode="numeric"
                    />
                  </label>
                  <label className="text-[12px] text-secondary-text">
                    每人限制（可留空）
                    <input
                      className={inputCls}
                      value={couponForm.perCustomerLimit}
                      onChange={(e) =>
                        setCouponForm({ ...couponForm, perCustomerLimit: e.target.value })
                      }
                      inputMode="numeric"
                    />
                  </label>
                </div>
                <fieldset className="rounded-2xl border border-border p-3">
                  <legend className="px-1 text-[13px] font-semibold text-text">
                    適用範圍
                  </legend>
                  <p className="text-[12px] leading-relaxed text-secondary-text">
                    滿額門檻與折扣只看適用範圍內的商品金額；範圍外商品不折抵、也不算滿額。
                  </p>
                  <div className="mt-2 grid gap-2 min-[480px]:grid-cols-2">
                    {COUPON_SCOPE_OPTIONS.map((option) => (
                      <label
                        key={option.value}
                        className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border p-3 ${
                          couponForm.scope === option.value
                            ? "border-[#7a1f2b] bg-[#F8F1E8]"
                            : "border-border bg-surface"
                        }`}
                      >
                        <input
                          type="radio"
                          name="coupon-scope"
                          className="mt-0.5 shrink-0"
                          checked={couponForm.scope === option.value}
                          onChange={() => {
                            setScopeError("");
                            setCouponForm({ ...couponForm, scope: option.value });
                          }}
                        />
                        <span className="min-w-0">
                          <span className="block text-[13px] font-semibold text-text">
                            {option.label}
                          </span>
                          <span className="block text-[12px] leading-relaxed text-secondary-text">
                            {option.description}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>

                  {isCategoryCouponScope(couponForm.scope) ? (
                    <div className="mt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[13px] font-medium text-text">
                          {couponForm.scope === "categories"
                            ? "勾選可以折抵的分類"
                            : "勾選不能折抵的分類"}
                          （已選 {couponForm.scopeCategoryNames.length} 個）
                        </p>
                        <span className="flex gap-2">
                          <button
                            type="button"
                            className={outlineBtn}
                            onClick={() => {
                              setScopeError("");
                              setCouponForm((prev) => ({
                                ...prev,
                                scopeCategoryNames: [
                                  ...new Set([
                                    ...prev.scopeCategoryNames,
                                    ...filteredCategories.map((c) => c.name),
                                  ]),
                                ].slice(0, 200),
                              }));
                            }}
                          >
                            全選目前顯示
                          </button>
                          <button
                            type="button"
                            className={outlineBtn}
                            onClick={() =>
                              setCouponForm((prev) => ({
                                ...prev,
                                scopeCategoryNames: [],
                              }))
                            }
                          >
                            清除
                          </button>
                        </span>
                      </div>
                      <input
                        className={inputCls}
                        value={categorySearch}
                        onChange={(e) => setCategorySearch(e.target.value)}
                        placeholder="搜尋分類"
                        aria-label="搜尋分類"
                      />
                      {scopeCategories.length === 0 ? (
                        <p className="mt-2 text-[13px] text-secondary-text">
                          目前還沒有商品分類，請先在商品管理建立商品並填分類。
                        </p>
                      ) : filteredCategories.length === 0 ? (
                        <p className="mt-2 text-[13px] text-secondary-text">
                          找不到符合的分類。
                        </p>
                      ) : (
                        <div className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-border">
                          {filteredCategories.map((category) => (
                            <label
                              key={category.name}
                              className="flex min-h-11 items-center gap-2 border-b border-border px-3 py-2 last:border-b-0"
                            >
                              <input
                                type="checkbox"
                                className="shrink-0"
                                checked={couponForm.scopeCategoryNames.some(
                                  (name) =>
                                    name.toLowerCase() === category.name.toLowerCase(),
                                )}
                                onChange={(e) =>
                                  toggleScopeCategory(category.name, e.target.checked)
                                }
                              />
                              <span className="min-w-0 flex-1 truncate text-[13px] text-text">
                                {category.name}
                              </span>
                              <span className="shrink-0 text-[12px] text-secondary-text">
                                {category.count > 0
                                  ? `${category.count} 項商品`
                                  : "目前沒有商品"}
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}

                  {isProductCouponScope(couponForm.scope) ? (
                    <div className="mt-3">
                      <p className="text-[13px] font-medium text-text">
                        {couponForm.scope === "products"
                          ? "勾選可以折抵的商品"
                          : "勾選不能折抵的商品"}
                        （已選 {couponForm.scopeProductIds.length} 項）
                      </p>
                      {couponForm.scopeProductIds.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {couponForm.scopeProductIds.map((id) => (
                            <span
                              key={id}
                              className="inline-flex max-w-full items-center gap-1 rounded-full bg-[#F8F1E8] py-1 pl-3 pr-1 text-[12px] text-text"
                            >
                              <span className="truncate">
                                {scopeProductById.get(id)?.name ?? "已不存在的商品"}
                              </span>
                              <button
                                type="button"
                                aria-label={`移除 ${scopeProductById.get(id)?.name ?? "已不存在的商品"}`}
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[14px] text-[#7a1f2b]"
                                onClick={() => toggleScopeProduct(id, false)}
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      ) : null}
                      <input
                        className={inputCls}
                        value={productSearch}
                        onChange={(e) => setProductSearch(e.target.value)}
                        placeholder="搜尋商品名稱、SKU 或分類"
                        aria-label="搜尋商品"
                      />
                      {scopeProducts.length === 0 ? (
                        <p className="mt-2 text-[13px] text-secondary-text">
                          目前還沒有商品，請先在商品管理建立商品。
                        </p>
                      ) : filteredScopeProducts.length === 0 ? (
                        <p className="mt-2 text-[13px] text-secondary-text">
                          找不到符合的商品。
                        </p>
                      ) : (
                        <>
                          <div className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-border">
                            {filteredScopeProducts.slice(0, 100).map((product) => (
                              <label
                                key={product.id}
                                className="flex min-h-11 items-center gap-2 border-b border-border px-3 py-2 last:border-b-0"
                              >
                                <input
                                  type="checkbox"
                                  className="shrink-0"
                                  checked={couponForm.scopeProductIds.includes(product.id)}
                                  onChange={(e) =>
                                    toggleScopeProduct(product.id, e.target.checked)
                                  }
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-[13px] text-text">
                                    {product.name}
                                  </span>
                                  <span className="block truncate text-[12px] text-secondary-text">
                                    {normalizeProductCategory(product.category)}
                                    {product.sku ? `・SKU ${product.sku}` : ""}・
                                    {fmt(product.price_minor)}・
                                    {!product.is_active
                                      ? "已停用"
                                      : product.is_shop_visible
                                        ? "商城上架中"
                                        : "未上架商城"}
                                  </span>
                                </span>
                              </label>
                            ))}
                          </div>
                          {filteredScopeProducts.length > 100 ? (
                            <p className="mt-1 text-[12px] text-secondary-text">
                              符合 {filteredScopeProducts.length}{" "}
                              項，先顯示前 100 項，請用搜尋縮小範圍。
                            </p>
                          ) : null}
                        </>
                      )}
                      {scopeProductsTruncated ? (
                        <p className="mt-1 text-[12px] text-danger" role="alert">
                          商品數量太多，清單只載入前 5000 項，搜尋可能不完整。
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {scopeError ? (
                    <p className="mt-2 text-[13px] text-danger" role="alert">
                      {scopeError}
                    </p>
                  ) : null}
                </fieldset>
                <label className="flex min-h-11 items-center gap-2 text-[13px] text-text">
                  <input
                    type="checkbox"
                    checked={couponForm.isActive}
                    onChange={(e) =>
                      setCouponForm({ ...couponForm, isActive: e.target.checked })
                    }
                  />
                  啟用這張優惠券
                </label>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={primaryBtn}
                  disabled={couponBusy}
                  onClick={() => void saveCoupon()}
                >
                  {couponBusy ? "儲存中…" : "儲存優惠券"}
                </button>
                {couponForm.id ? (
                  <button
                    type="button"
                    className={outlineBtn}
                    onClick={resetCouponForm}
                  >
                    取消編輯
                  </button>
                ) : null}
                {couponMsg ? (
                  <span
                    className={`text-[13px] ${couponMsg.ok ? "text-[#5C7F66]" : "text-danger"}`}
                    role={couponMsg.ok ? undefined : "alert"}
                  >
                    {couponMsg.text}
                  </span>
                ) : null}
              </div>
            </section>
          ) : (
            <p className="text-[13px] text-secondary-text">優惠券新增與編輯請主管處理。</p>
          )}
        </div>
      ) : null}

      {tab === "settings" && !loading ? (
        <section className="mt-4 rounded-2xl border border-border bg-surface p-4">
          <h2 className="text-[15px] font-semibold text-text">配送設定</h2>
          <p className="mt-1 text-[12px] text-secondary-text">
            設定一次就好。免運看折扣後的商品金額；門檻留空表示不免運。
          </p>
          <div className="mt-3 grid gap-3">
            <label className="flex min-h-11 items-center gap-2 text-[14px] font-medium text-text">
              <input
                type="checkbox"
                checked={settings.is_open}
                disabled={!canManage}
                onChange={(e) => setSettings({ ...settings, is_open: e.target.checked })}
              />
              開放會員下單
            </label>
            <label className="text-[12px] text-secondary-text">
              出貨分店（庫存從這家店扣）
              <select
                className={inputCls}
                value={settings.location_id ?? ""}
                disabled={!canManage}
                onChange={(e) =>
                  setSettings({ ...settings, location_id: e.target.value || null })
                }
              >
                <option value="">請選擇分店</option>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid gap-3 min-[480px]:grid-cols-2">
              <label className="text-[12px] text-secondary-text">
                宅配運費（NT$）
                <input
                  className={inputCls}
                  value={settings.home_shipping_fee_minor}
                  disabled={!canManage}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      home_shipping_fee_minor: Number(e.target.value),
                    })
                  }
                  inputMode="numeric"
                />
              </label>
              <label className="text-[12px] text-secondary-text">
                超商運費（NT$）
                <input
                  className={inputCls}
                  value={settings.convenience_shipping_fee_minor}
                  disabled={!canManage}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      convenience_shipping_fee_minor: Number(e.target.value),
                    })
                  }
                  inputMode="numeric"
                />
              </label>
              <label className="text-[12px] text-secondary-text">
                免運門檻（NT$，留空 = 不免運）
                <input
                  className={inputCls}
                  value={settings.free_shipping_threshold_minor ?? ""}
                  disabled={!canManage}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      free_shipping_threshold_minor:
                        e.target.value === "" ? null : Number(e.target.value),
                    })
                  }
                  inputMode="numeric"
                />
              </label>
            </div>
            <label className="flex min-h-11 items-center gap-2 text-[13px] text-text">
              <input
                type="checkbox"
                checked={settings.cod_enabled}
                disabled={!canManage}
                onChange={(e) =>
                  setSettings({ ...settings, cod_enabled: e.target.checked })
                }
              />
              開放貨到付款
            </label>
            <label className="flex min-h-11 items-center gap-2 text-[13px] text-text">
              <input
                type="checkbox"
                checked={settings.transfer_enabled}
                disabled={!canManage}
                onChange={(e) =>
                  setSettings({ ...settings, transfer_enabled: e.target.checked })
                }
              />
              開放銀行轉帳
            </label>
            <label className="text-[12px] text-secondary-text">
              轉帳說明（客人下單後看到，例：銀行與帳號末五碼）
              <textarea
                className="mt-1 min-h-20 w-full rounded-xl border border-border bg-surface px-3 py-2 text-[14px] text-text"
                value={settings.transfer_instructions ?? ""}
                disabled={!canManage}
                onChange={(e) =>
                  setSettings({ ...settings, transfer_instructions: e.target.value })
                }
              />
            </label>
          </div>
          {canManage ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={primaryBtn}
                disabled={settingsBusy}
                onClick={() => void saveSettings()}
              >
                {settingsBusy ? "儲存中…" : "儲存配送設定"}
              </button>
              {settingsMsg ? (
                <span
                  className={`text-[13px] ${settingsMsg.ok ? "text-[#5C7F66]" : "text-danger"}`}
                  role={settingsMsg.ok ? undefined : "alert"}
                >
                  {settingsMsg.text}
                </span>
              ) : null}
            </div>
          ) : (
            <p className="mt-3 text-[13px] text-secondary-text">配送設定請主管處理。</p>
          )}
        </section>
      ) : null}

      {tab === "style" && !loading ? (
        <ShopStyleSettings
          organizationId={organizationId}
          locationId={currentLocation?.id ?? orgLocations[0]?.id ?? ""}
          locationName={currentLocation?.name ?? orgLocations[0]?.name ?? ""}
          canManage={canManage}
        />
      ) : null}
    </div>
  );
}

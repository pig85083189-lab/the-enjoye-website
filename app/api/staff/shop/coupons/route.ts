import {
  canManageShop,
  canReadShopOrders,
} from "@/lib/staff-auth/operational-capabilities";
import {
  isNonNegativeInt,
  isUuid,
  sameOrigin,
  shopDbError,
  shopReject,
  shopResponse,
  shopScope,
} from "@/lib/shop/server";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const context = await shopScope(params.get("organizationId"), canReadShopOrders);
  if (context instanceof Response) return context;
  const { db, org } = context;
  const coupons = await db
    .from("shop_coupons")
    .select(
      "id,name,code,discount_type,discount_value,min_spend_minor,max_discount_minor,starts_at,ends_at,is_active,total_limit,per_customer_limit,created_at,updated_at",
    )
    .eq("organization_id", org)
    .order("created_at", { ascending: false })
    .limit(200);
  if (coupons.error) return shopDbError(coupons.error, "優惠券暫時無法讀取");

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
  return shopResponse({
    coupons: coupons.data.map((row) => ({
      ...row,
      used_count: usedByCoupon.get(row.id) ?? 0,
    })),
  });
}

function parseCoupon(body: Record<string, unknown>) {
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
    return null;
  }
  const optionalInt = (value: unknown) =>
    value == null || value === "" ? null : isNonNegativeInt(value) && value > 0 ? value : undefined;
  const maxDiscount = optionalInt(body.maxDiscountMinor);
  const totalLimit = optionalInt(body.totalLimit);
  const perCustomerLimit = optionalInt(body.perCustomerLimit);
  if (maxDiscount === undefined || totalLimit === undefined || perCustomerLimit === undefined) {
    return null;
  }
  const optionalTime = (value: unknown) => {
    if (value == null || value === "") return null;
    if (typeof value !== "string") return undefined;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  };
  const startsAt = optionalTime(body.startsAt);
  const endsAt = optionalTime(body.endsAt);
  if (startsAt === undefined || endsAt === undefined) return null;
  if (startsAt && endsAt && endsAt <= startsAt) return null;
  return {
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
    updated_at: new Date().toISOString(),
  };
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
  const columns = parseCoupon(body);
  if (!columns) return shopReject("請確認優惠券名稱、折抵與期間設定", 400);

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
  if (result.error) return shopDbError(result.error, "優惠券儲存未完成");
  if (!result.data) return shopReject("找不到這張優惠券", 404);
  return shopResponse({ ok: true, id: result.data.id });
}

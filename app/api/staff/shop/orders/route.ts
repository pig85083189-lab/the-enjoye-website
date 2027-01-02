import { canReadShopOrders } from "@/lib/staff-auth/operational-capabilities";
import { shopDbError, shopResponse, shopScope } from "@/lib/shop/server";
import { isShopVariantsMissingError } from "@/lib/products/shop-variants";
import { isCouponScopeMissingError, normalizeShopFulfillmentType } from "@/lib/shop/domain";
import { isFulfillmentTypeMissingError } from "@/lib/products/domain";

const STATUSES = ["pending_confirmation", "confirmed", "shipped", "completed", "cancelled"];

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const context = await shopScope(params.get("organizationId"), canReadShopOrders);
  if (context instanceof Response) return context;
  const { db, org } = context;
  const status = params.get("status");

  const orderColumns =
    "id,order_number,status,payment_method,payment_status,subtotal_minor,discount_minor,shipping_fee_minor,total_minor,coupon_name,coupon_code,delivery_method,recipient_name,recipient_phone,postal_code,address,store_name,note,transaction_id,tracking_no,cancel_reason,created_at,confirmed_at,shipped_at,completed_at,cancelled_at,paid_at,customer_id,location_id";
  const loadOrders = (select: string) => {
    let query = db
      .from("shop_orders")
      .select(select)
      .eq("organization_id", org)
      .order("created_at", { ascending: false })
      .limit(200);
    if (status && STATUSES.includes(status)) query = query.eq("status", status);
    return query;
  };
  let ordersResult = await loadOrders(`${orderColumns},coupon_scope_snapshot`);
  // Before the coupon-scope SQL runs the snapshot column does not exist;
  // orders stay readable and simply show no scope summary.
  if (ordersResult.error && isCouponScopeMissingError(ordersResult.error)) {
    ordersResult = await loadOrders(orderColumns);
  }
  if (ordersResult.error) return shopDbError(ordersResult.error, "訂單暫時無法讀取");
  type OrderRow = {
    id: string; customer_id: string;
    coupon_scope_snapshot?: unknown;
    [key: string]: unknown;
  };
  const orders = {
    data: (ordersResult.data ?? []) as unknown as OrderRow[],
  };

  const orderIds = orders.data.map((row) => row.id);
  const customerIds = [...new Set(orders.data.map((row) => row.customer_id))];
  type ItemRow = {
    id: string; order_id: string; product_id: string; name_snapshot: string;
    image_url: string | null; unit_price_minor: number; quantity: number;
    line_subtotal_minor: number; line_discount_minor: number;
    line_total_minor: number; is_designated_bag: boolean;
    variant_snapshot?: unknown;
    fulfillment_type?: string | null;
  };
  type CustomerRow = { id: string; full_name: string | null; phone: string | null };
  const loadItems = async (): Promise<{ data: ItemRow[]; error: unknown }> => {
    if (!orderIds.length) return { data: [], error: null };
    const columns =
      "id,order_id,product_id,name_snapshot,image_url,unit_price_minor,quantity,line_subtotal_minor,line_discount_minor,line_total_minor,is_designated_bag";
    const query = (select: string) =>
      db
        .from("shop_order_items")
        .select(select)
        .eq("organization_id", org)
        .in("order_id", orderIds);
    let result = await query(`${columns},variant_snapshot,fulfillment_type`);
    // Before the fulfillment SQL runs the snapshot column does not exist;
    // orders stay readable and every item reads as physical.
    if (result.error && isFulfillmentTypeMissingError(result.error)) {
      result = await query(`${columns},variant_snapshot`);
    }
    // Before the variants SQL runs the snapshot column does not exist;
    // orders stay readable and simply show no variant line.
    if (result.error && isShopVariantsMissingError(result.error)) {
      result = await query(columns);
    }
    return {
      data: (result.data ?? []) as unknown as ItemRow[],
      error: result.error,
    };
  };
  const [items, customers] = await Promise.all([
    loadItems(),
    customerIds.length
      ? db
          .from("customers")
          .select("id,full_name,phone")
          .eq("organization_id", org)
          .in("id", customerIds)
      : Promise.resolve({ data: [] as CustomerRow[], error: null }),
  ]);
  if (items.error) return shopDbError(items.error, "訂單明細暫時無法讀取");
  if (customers.error) return shopDbError(customers.error, "客人資料暫時無法讀取");

  const customerById = new Map(customers.data.map((row) => [row.id, row]));
  const itemsByOrder = new Map<string, ItemRow[]>();
  for (const item of items.data) {
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push({
      ...item,
      variant_snapshot: Array.isArray(item.variant_snapshot)
        ? item.variant_snapshot
        : [],
      fulfillment_type: normalizeShopFulfillmentType(item.fulfillment_type),
    });
    itemsByOrder.set(item.order_id, list);
  }
  return shopResponse({
    orders: orders.data.map((row) => ({
      ...row,
      coupon_scope_snapshot:
        row.coupon_scope_snapshot &&
        typeof row.coupon_scope_snapshot === "object" &&
        !Array.isArray(row.coupon_scope_snapshot)
          ? row.coupon_scope_snapshot
          : {},
      customer_name: customerById.get(row.customer_id)?.full_name ?? null,
      customer_phone: customerById.get(row.customer_id)?.phone ?? null,
      items: itemsByOrder.get(row.id) ?? [],
    })),
  });
}

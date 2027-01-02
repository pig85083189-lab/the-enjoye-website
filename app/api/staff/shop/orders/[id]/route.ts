import {
  canReadShopOrders,
  canSettleShopOrder,
} from "@/lib/staff-auth/operational-capabilities";
import {
  SHOP_ORDER_STATUS_LABEL,
  shopOrderActionBlockReason,
  shopOrderNextStatus,
  type ShopOrderAction,
} from "@/lib/shop/domain";
import {
  isUuid,
  sameOrigin,
  shopDbError,
  shopReject,
  shopResponse,
  shopScope,
} from "@/lib/shop/server";

const ACTIONS: ShopOrderAction[] = ["confirm", "ship", "complete", "cancel", "settle"];

const NOTIFY: Record<string, { title: string; body: (orderNumber: string, extra?: string) => string }> = {
  confirmed: {
    title: "訂單已確認",
    body: (n) => `訂單 ${n} 店家已確認，正在為您準備。`,
  },
  shipped: {
    title: "訂單已出貨",
    body: (n, extra) =>
      `訂單 ${n} 已出貨（人工出貨）。${extra ? `物流單號：${extra}。` : ""}`,
  },
  completed: {
    title: "訂單已完成",
    body: (n) => `訂單 ${n} 已完成，謝謝您的購買。`,
  },
};

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!sameOrigin(request)) return shopReject("無效的請求來源", 403);
  const { id } = await params;
  if (!isUuid(id)) return shopReject("無效訂單編號", 400);
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return shopReject("無效的請求資料", 400);
  }
  const action = body.action as ShopOrderAction;
  if (!ACTIONS.includes(action)) return shopReject("無效操作", 400);

  // Confirm/ship/complete: front-line roles. Settle/cancel: managers only.
  const context = await shopScope(
    body.organizationId,
    action === "settle" || action === "cancel" ? canSettleShopOrder : canReadShopOrders,
  );
  if (context instanceof Response) return context;
  const { db, org, actor } = context;

  const found = await db
    .from("shop_orders")
    .select(
      "id,order_number,status,payment_method,payment_status,transaction_id,customer_id,total_minor,delivery_method",
    )
    .eq("organization_id", org)
    .eq("id", id)
    .maybeSingle();
  if (found.error) {
    return shopDbError(found.error, "訂單暫時無法讀取", {
      operation: "shop_orders.read",
      orderId: id,
    });
  }
  if (!found.data) return shopReject("找不到這筆訂單", 404);
  const order = found.data;

  const blocked = shopOrderActionBlockReason(
    {
      status: order.status,
      paymentMethod: order.payment_method,
      paymentStatus: order.payment_status,
      transactionId: order.transaction_id,
      deliveryMethod: order.delivery_method,
    },
    action,
  );
  if (blocked) return shopReject(blocked, 409);

  if (action === "settle") {
    // COD may settle after shipping/completion; transfer settles when the
    // manager confirms the bank transfer arrived. RPC is idempotent and
    // creates the transaction, deducts stock and issues bag qualifications.
    const result = await db.rpc("shop_settle_order", {
      p_organization_id: org,
      p_order_id: id,
      p_actor: actor,
    });
    if (result.error) {
      return shopDbError(
        result.error,
        "收款結算未完成，本次沒有建交易、沒有扣庫存，請核對後再試",
        { operation: "shop_settle_order", orderId: id },
      );
    }
    return shopResponse({ ok: true, settle: result.data });
  }

  if (action === "cancel") {
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    const result = await db.rpc("shop_cancel_order", {
      p_organization_id: org,
      p_order_id: id,
      p_actor: actor,
      p_reason: reason || null,
    });
    if (result.error) {
      return shopDbError(result.error, "取消未完成，請核對訂單狀態後再試", {
        operation: "shop_cancel_order",
        orderId: id,
      });
    }
    return shopResponse({ ok: true, cancel: result.data });
  }

  // confirm / ship / complete: guarded status transition + member notice.
  const next = shopOrderNextStatus(action);
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { status: next, updated_at: now };
  if (action === "confirm") Object.assign(patch, { confirmed_at: now, confirmed_by: actor });
  if (action === "ship") {
    const trackingNo =
      typeof body.trackingNo === "string" ? body.trackingNo.trim().slice(0, 100) : "";
    Object.assign(patch, {
      shipped_at: now,
      shipped_by: actor,
      tracking_no: trackingNo || null,
    });
  }
  if (action === "complete") Object.assign(patch, { completed_at: now, completed_by: actor });

  const updated = await db
    .from("shop_orders")
    .update(patch)
    .eq("organization_id", org)
    .eq("id", id)
    .eq("status", order.status)
    .select("id,status,tracking_no")
    .maybeSingle();
  if (updated.error) {
    return shopDbError(updated.error, "訂單狀態更新未完成", {
      operation: "shop_orders.update_status",
      orderId: id,
    });
  }
  if (!updated.data) return shopReject("訂單狀態已被其他人更新，請重新整理", 409);

  const notice = next === "confirmed" && order.delivery_method === "none"
    ? { title: "訂單已確認", body: (n: string) => `訂單 ${n} 店家已確認。虛擬商品免配送，確認收款後即可使用。` }
    : NOTIFY[next];
  if (notice) {
    await db.from("shop_member_notifications").insert({
      organization_id: org,
      customer_id: order.customer_id,
      order_id: id,
      title: notice.title,
      body: notice.body(order.order_number, updated.data.tracking_no ?? undefined),
    });
  }
  return shopResponse({
    ok: true,
    status: next,
    statusLabel: SHOP_ORDER_STATUS_LABEL[next],
    tracking_no: updated.data.tracking_no,
  });
}

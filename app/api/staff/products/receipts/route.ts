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

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const scope = await authorize(params.get("organizationId"));
  if (scope instanceof Response) return scope;
  if (params.has("memberQuery")) {
    const name = (params.get("memberQuery") ?? "").trim();
    if (!/^[\p{L}\p{N} .·・'-]{2,60}$/u.test(name)) return reject("請輸入至少兩個姓名字元", 400);
    const result = await scope.db.from("customers").select("id,full_name")
      .eq("organization_id", scope.organization).eq("status", "ACTIVE")
      .ilike("full_name", "%" + name + "%").order("full_name").order("id").limit(20);
    if (result.error) return reject("正式會員暫時無法查詢", 503);
    return reply({ members: result.data.map(row => ({ id: row.id, name: row.full_name })) });
  }
  const customerId = params.get("customerId");
  const page = Number(params.get("page") ?? 0);
  if (!isId(customerId) || !Number.isInteger(page) || page < 0 || page > 1000) {
    return reject("無效的會員或頁碼", 400);
  }
  const records = await scope.db.from("transactions")
    .select("id,app_id,transaction_number,status,completed_at,voided_at,total_minor,transaction_items!inner(id,reference_id,name_snapshot,quantity,unit_price_minor,line_total_minor)")
    .eq("organization_id", scope.organization).eq("customer_id", customerId)
    .eq("transaction_items.organization_id", scope.organization).eq("transaction_items.type", "PRODUCT")
    .order("completed_at", { ascending: false }).order("id", { ascending: false })
    .range(page * 25, page * 25 + 25);
  if (records.error) return reject("商品購買紀錄暫時無法查詢", 503);
  return reply({ receipts: records.data.slice(0, 25).map(({ app_id, ...row }) => ({ ...row, standalone: typeof app_id === "string" && app_id.startsWith("product-sale-") })), hasMore: records.data.length === 26 });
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
  const amount = body.amountMinor;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0 || amount > 100000000) {
    return reject("請核對交易金額", 400);
  }

  if (body.action === "void") {
    if (!["OWNER", "MANAGER"].includes(staff.role)) return reject("沒有商品退款登錄權限", 403);
    if (!isId(body.transactionId) || typeof body.reason !== "string" || !body.reason.trim() ||
        body.reason.length > 500 || body.refundConfirmed !== true) {
      return reject("請確認已完成整筆退款並填寫原因", 400);
    }
    const reversal = await db.rpc("void_standalone_product_checkout", {
      p_org: organization, p_transaction: body.transactionId, p_actor: staff.userId,
      p_reason: body.reason, p_refunded_minor: amount,
    });
    return reversal.error ? reject("退款回補未完成，請核對正式交易", 409) : reply({ transactionId: reversal.data });
  }

  if (body.action !== "settle" || body.paymentConfirmed !== true || !isId(body.requestId)
    || !isId(body.customerId) || typeof body.locationId !== "string" || body.locationId.length > 100
    || typeof body.method !== "string" || !methods.has(body.method)
    || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30) {
    return reject("請核對商品、分店、會員與收款紀錄", 400);
  }
  const items = [];
  for (const line of body.items) {
    if (!line || !isId(line.productId) || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 999) {
      return reject("請核對商品及數量", 400);
    }
    items.push({ productId: line.productId.toLowerCase(), quantity: line.quantity });
  }
  const location = await db.from("locations").select("id").eq("organization_id", organization)
    .eq("app_id", body.locationId).eq("is_active", true).maybeSingle();
  if (location.error || !location.data) return reject("無法確認正式分店", 409);

  const settlement = await db.rpc("settle_standalone_product_checkout", {
    p_org: organization, p_location: location.data.id, p_customer: body.customerId,
    p_actor: staff.userId, p_request: body.requestId, p_items: items,
    p_method: body.method, p_received_minor: amount,
  });
  if (settlement.error?.code === "23514" || settlement.error?.code === "22023") {
    return reply({ error: "商品結帳已取消，請核對價格、商品庫存與會員狀態", rolledBack: true }, 409);
  }
  return settlement.error
    ? reject("商品交易未確認，請核對庫存、價格與交易紀錄，重試時請使用同一筆交易編號", 409)
    : reply({ transactionId: settlement.data });
}

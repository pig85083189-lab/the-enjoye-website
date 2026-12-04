import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { idPattern } from "@/lib/special-activities/qualification";

const response = (data: unknown, status = 200) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store" },
});
const reject = (message: string, status: number) => response({ error: message }, status);

async function scope(organizationId: string, write: boolean) {
  if (!organizationId || organizationId.length > 100) return reject("請選擇組織", 400);
  const auth = await getAuthenticatedStaffMembership({ organizationId });
  if (auth.status !== "ok") return reject("無操作權限", 403);
  if (write && !["OWNER", "MANAGER"].includes(auth.membership.role)) return reject("無商品管理權限", 403);
  const db = createBeautyOsFinanceClient();
  if (!db) return reject("正式商品資料庫暫時無法使用", 503);
  const org = await db.from("organizations").select("id").eq("app_id", organizationId).maybeSingle();
  if (org.error || !org.data) return reject("無法確認正式組織", 409);
  return { db, org: org.data.id, actor: auth.membership.userId };
}

export async function GET(request: Request) {
  const organizationId = new URL(request.url).searchParams.get("organizationId") ?? "";
  const context = await scope(organizationId, false);
  if (context instanceof Response) return context;
  const { db, org } = context;
  const [catalog, branches] = await Promise.all([
    db.from("products").select("id,name,description,sku,barcode,category,price_minor,currency,is_active,tracks_inventory,created_at,updated_at")
      .eq("organization_id", org).order("name").order("id").limit(500),
    db.from("locations").select("id,app_id").eq("organization_id", org).limit(500),
  ]);
  if (catalog.error || catalog.data.length === 500 || branches.error || branches.data.length === 500) {
    return reject("正式商品清單暫時無法完整讀取", 503);
  }
  const locations = new Map(branches.data.map(row => [row.id, row.app_id ?? row.id]));
  const movements = [];
  // Read the complete append-only ledger. A partial ledger would misstate stock.
  let cursor: string | undefined;
  for (;;) {
    const ledger = db.from("inventory_movements")
      .select("id,location_id,product_id,type,quantity_delta,reason,created_at,created_by_staff_id")
      .eq("organization_id", org).order("id").limit(500);
    const page = await (cursor ? ledger.gt("id", cursor) : ledger);
    if (page.error) return reject("庫存紀錄暫時無法讀取", 503);
    movements.push(...page.data.map(row => ({
      id: row.id, organizationId, locationId: locations.get(row.location_id) ?? row.location_id,
      productId: row.product_id, type: row.type, quantityDelta: row.quantity_delta,
      reason: row.reason ?? undefined, createdAt: row.created_at, createdByStaffId: row.created_by_staff_id,
    })));
    if (page.data.length < 500) break;
    cursor = page.data.at(-1)?.id;
  }
  return response({ products: catalog.data.map(row => ({
    id: row.id, organizationId, name: row.name, priceMinor: Number(row.price_minor), currency: row.currency,
    isActive: row.is_active, tracksInventory: row.tracks_inventory, createdAt: row.created_at, updatedAt: row.updated_at,
    description: row.description ?? undefined, sku: row.sku ?? undefined,
    barcode: row.barcode ?? undefined, category: row.category ?? undefined,
  })), movements });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reject("無效的請求來源", 403);
  let body;
  try { body = await request.json(); } catch { return reject("無效的商品資料", 400); }
  if (!body || typeof body.organizationId !== "string") return reject("請選擇組織", 400);
  const context = await scope(body.organizationId, true);
  if (context instanceof Response) return context;
  const { db, org, actor } = context;

  if (body.action === "receive" || body.action === "stocktake") {
    if (typeof body.productId !== "string" || !idPattern.test(body.productId) ||
        typeof body.locationId !== "string" || body.locationId.length > 100 ||
        typeof body.reason !== "string" || typeof body.effectKey !== "string" ||
        !Number.isSafeInteger(body.quantity)) return reject("請確認庫存調整資料", 400);
    const location = await db.from("locations").select("id").eq("organization_id", org)
      .eq("app_id", body.locationId).eq("is_active", true).maybeSingle();
    if (location.error || !location.data) return reject("無法確認正式分店", 409);
    const result = await db.rpc("record_product_stock", {
      p_organization_id: org, p_location_id: location.data.id, p_product_id: body.productId,
      p_actor_id: actor, p_operation: body.action, p_quantity: body.quantity,
      p_reason: body.reason, p_effect_key: body.effectKey,
    });
    return result.error ? reject("庫存異動未完成，請核對庫存、盤點數量及原因", 409) : response({ stock: result.data });
  }

  if (body.action !== "create" && body.action !== "edit") return reject("無效操作", 400);
  const { product } = body;
  if (!product || typeof product.name !== "string" || !product.name.trim() || product.name.length > 200 ||
      !Number.isSafeInteger(product.priceMinor) || product.priceMinor < 0 || product.priceMinor > 100000000 ||
      typeof product.isActive !== "boolean" || typeof product.tracksInventory !== "boolean") {
    return reject("請確認商品名稱、售價與庫存設定", 400);
  }
  for (const key of ["description", "category", "sku", "barcode"] as const) {
    if (typeof product[key] !== "string" || product[key].length > (key === "description" ? 1000 : 150)) {
      return reject("商品文字資料格式有誤", 400);
    }
  }
  const columns = {
    name: product.name.trim(), description: product.description.trim() || null,
    sku: product.sku.trim() || null, barcode: product.barcode.trim() || null,
    category: product.category.trim() || null, price_minor: product.priceMinor,
    tracks_inventory: product.tracksInventory, is_active: product.isActive,
  };
  if (typeof body.productId !== "string" || !idPattern.test(body.productId)) return reject("無效商品編號", 400);
  const query = body.action === "create"
    ? db.from("products").insert({ ...columns, id: body.productId, organization_id: org, currency: "TWD" })
    : db.from("products").update(columns).eq("organization_id", org).eq("id", body.productId);
  const result = await query.select("id").maybeSingle();
  if (result.error?.code === "23505" && body.action === "create") {
    return reject("商品可能已儲存，請關閉表單後重新整理清單", 409);
  }
  return result.error || !result.data ? reject("商品儲存未完成", 409) : response({ id: result.data.id });
}

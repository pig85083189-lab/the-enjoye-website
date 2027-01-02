import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { idPattern } from "@/lib/special-activities/qualification";
import { isShopNotEnabledError, SHOP_NOT_ENABLED_MESSAGE } from "@/lib/shop/domain";
import {
  FULFILLMENT_TYPE_NOT_ENABLED_MESSAGE,
  isFulfillmentTypeMissingError,
  normalizeFulfillmentType,
  type FulfillmentType,
} from "@/lib/products/domain";
import { normalizeShopProductImageUrl } from "@/lib/shop/product-image-url";
import {
  SHOP_VARIANTS_NOT_ENABLED_MESSAGE,
  isShopVariantsMissingError,
  validateShopVariantsValue,
  type ShopVariantGroup,
} from "@/lib/products/shop-variants";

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
  type CatalogRow = {
    id: string; name: string; description: string | null; sku: string | null;
    barcode: string | null; category: string | null; price_minor: number;
    currency: string; is_active: boolean; tracks_inventory: boolean;
    image_url?: string | null; is_shop_visible?: boolean;
    shop_sort?: number; shop_badge?: string | null;
    shop_variants?: ShopVariantGroup[] | null;
    fulfillment_type?: string | null;
    created_at: string; updated_at: string;
  };
  const catalogQuery = async (columns: string) => {
    const result = await db.from("products").select(columns)
      .eq("organization_id", org).order("name").order("id").limit(500);
    return {
      data: (result.data ?? []) as unknown as CatalogRow[],
      error: result.error,
    };
  };
  let [catalog, branches] = await Promise.all([
    catalogQuery("id,name,description,sku,barcode,category,price_minor,currency,is_active,tracks_inventory,image_url,is_shop_visible,shop_sort,shop_badge,shop_variants,fulfillment_type,created_at,updated_at"),
    db.from("locations").select("id,app_id").eq("organization_id", org).limit(500),
  ]);
  // Before the shop SQL runs the new columns do not exist; keep the existing
  // catalog readable and report shop fields as unavailable instead of failing.
  let shopFieldsAvailable = true;
  // Before the variants SQL runs shop_variants does not exist; keep the
  // catalog (and shop fields) readable with variants reported as none.
  // Before the fulfillment SQL runs fulfillment_type does not exist; keep
  // the catalog readable and report every product as physical.
  if (catalog.error && isFulfillmentTypeMissingError(catalog.error)) {
    catalog = await catalogQuery("id,name,description,sku,barcode,category,price_minor,currency,is_active,tracks_inventory,image_url,is_shop_visible,shop_sort,shop_badge,shop_variants,created_at,updated_at");
  }
  if (catalog.error && isShopVariantsMissingError(catalog.error)) {
    catalog = await catalogQuery("id,name,description,sku,barcode,category,price_minor,currency,is_active,tracks_inventory,image_url,is_shop_visible,shop_sort,shop_badge,created_at,updated_at");
  }
  if (catalog.error && isShopNotEnabledError(catalog.error)) {
    shopFieldsAvailable = false;
    catalog = await catalogQuery("id,name,description,sku,barcode,category,price_minor,currency,is_active,tracks_inventory,created_at,updated_at");
  }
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
  return response({ shopFieldsAvailable, products: catalog.data.map(row => ({
    id: row.id, organizationId, name: row.name, priceMinor: Number(row.price_minor), currency: row.currency,
    isActive: row.is_active, tracksInventory: row.tracks_inventory, createdAt: row.created_at, updatedAt: row.updated_at,
    description: row.description ?? undefined, sku: row.sku ?? undefined,
    barcode: row.barcode ?? undefined, category: row.category ?? undefined,
    imageUrl: row.image_url ?? undefined, isShopVisible: row.is_shop_visible === true,
    shopSort: Number(row.shop_sort ?? 0), shopBadge: row.shop_badge ?? undefined,
    shopVariants: Array.isArray(row.shop_variants) ? row.shop_variants : [],
    fulfillmentType: normalizeFulfillmentType(row.fulfillment_type),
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
  // 商品規格： absent = keep each product's own variants untouched (bulk
  // apply relies on this); present = strict contract validation, and any
  // malformed group/option rejects the whole save (no partial variants).
  let shopVariants: ShopVariantGroup[] | undefined;
  if (product.shopVariants !== undefined) {
    const check = validateShopVariantsValue(product.shopVariants);
    if (!check.ok) return reject(check.error, 400);
    shopVariants = check.value;
  }
  // 商品類型： absent = keep each product's own type untouched (bulk apply
  // unticked relies on this); present must be physical/virtual exactly.
  let fulfillmentType: FulfillmentType | undefined;
  if (product.fulfillmentType !== undefined) {
    if (product.fulfillmentType !== "physical" && product.fulfillmentType !== "virtual") {
      return reject("商品類型請選實體商品或虛擬商品", 400);
    }
    fulfillmentType = product.fulfillmentType;
  }
  const shop = {
    // Deployment/preview-domain product image URLs are SSO-protected
    // and break in the member shop; store the public alias instead.
    imageUrl: typeof product.imageUrl === "string"
      ? normalizeShopProductImageUrl(product.imageUrl)
      : "",
    isShopVisible: product.isShopVisible === true,
    shopSort: Number.isSafeInteger(product.shopSort) ? product.shopSort : 0,
    shopBadge: typeof product.shopBadge === "string" ? product.shopBadge.trim() : "",
  };
  if (shop.imageUrl.length > 1000 || shop.shopBadge.length > 30 ||
      shop.shopSort < -10000 || shop.shopSort > 10000 ||
      (shop.imageUrl && !/^https?:\/\//.test(shop.imageUrl))) {
    return reject("請確認商城圖片網址、排序與標籤", 400);
  }
  const columns = {
    name: product.name.trim(), description: product.description.trim() || null,
    sku: product.sku.trim() || null, barcode: product.barcode.trim() || null,
    category: product.category.trim() || null, price_minor: product.priceMinor,
    tracks_inventory: product.tracksInventory, is_active: product.isActive,
  };
  const shopColumns = {
    image_url: shop.imageUrl || null, is_shop_visible: shop.isShopVisible,
    shop_sort: shop.shopSort, shop_badge: shop.shopBadge || null,
  };
  const shopTouched = shop.isShopVisible || shop.imageUrl !== "" ||
    shop.shopBadge !== "" || shop.shopSort !== 0;
  const variantsTouched = shopVariants !== undefined && shopVariants.length > 0;
  if (typeof body.productId !== "string" || !idPattern.test(body.productId)) return reject("無效商品編號", 400);
  const save = (withShop: boolean, withVariants = true, withFulfillment = true) => {
    const payload = {
      ...(withShop ? { ...columns, ...shopColumns } : columns),
      ...(withVariants && shopVariants !== undefined
        ? { shop_variants: shopVariants }
        : {}),
      ...(withFulfillment && fulfillmentType !== undefined
        ? { fulfillment_type: fulfillmentType }
        : {}),
    };
    const query = body.action === "create"
      ? db.from("products").insert({ ...payload, id: body.productId, organization_id: org, currency: "TWD" })
      : db.from("products").update(payload).eq("organization_id", org).eq("id", body.productId);
    return query.select("id").maybeSingle();
  };
  let result = await save(true);
  if (result.error && isFulfillmentTypeMissingError(result.error)) {
    // Fulfillment SQL not applied yet: never pretend virtual saved. Plain
    // physical edits still work (physical is the pre-SQL default).
    if (fulfillmentType === "virtual") {
      return reject(FULFILLMENT_TYPE_NOT_ENABLED_MESSAGE, 409);
    }
    result = await save(true, true, false);
  }
  if (result.error && isShopVariantsMissingError(result.error)) {
    // Variants SQL not applied yet: never pretend variants saved. Plain
    // edits (no variants, or variants untouched) still work without them.
    if (variantsTouched) return reject(SHOP_VARIANTS_NOT_ENABLED_MESSAGE, 409);
    result = await save(true, false);
    if (result.error && isFulfillmentTypeMissingError(result.error)) {
      if (fulfillmentType === "virtual") {
        return reject(FULFILLMENT_TYPE_NOT_ENABLED_MESSAGE, 409);
      }
      result = await save(true, false, false);
    }
  }
  if (result.error && isShopNotEnabledError(result.error)) {
    // SQL not applied yet: never pretend shop fields saved. Plain product
    // edits still work when no shop field was touched.
    if (shopTouched) return reject(SHOP_NOT_ENABLED_MESSAGE, 409);
    result = await save(false, false);
    if (result.error && isFulfillmentTypeMissingError(result.error)) {
      if (fulfillmentType === "virtual") {
        return reject(FULFILLMENT_TYPE_NOT_ENABLED_MESSAGE, 409);
      }
      result = await save(false, false, false);
    }
  }
  if (result.error?.code === "23505" && body.action === "create") {
    return reject("商品可能已儲存，請關閉表單後重新整理清單", 409);
  }
  return result.error || !result.data ? reject("商品儲存未完成", 409) : response({ id: result.data.id });
}

import { canManageShop } from "@/lib/staff-auth/operational-capabilities";
import {
  SHOP_CATEGORY_NAME_MAX_LENGTH,
  effectiveShopStyle,
  mergeProductCategories,
  readShopStyle,
} from "@/lib/shop/shop-style";
import {
  isUuid,
  sameOrigin,
  shopDbError,
  shopReject,
  shopResponse,
  shopScope,
  type ShopDb,
} from "@/lib/shop/server";

export const dynamic = "force-dynamic";

/**
 * 商品分類管理 support (OWNER/MANAGER).
 *
 * The managed category list itself (name/icon/order/visibility) lives in
 * shopStyle.categories in Finance `finance_settings.settings`, saved
 * through the existing 商城樣式 saveSettings path — no new SQL. This
 * route only handles the product side, because a category `name` is the
 * value stored on Finance `products.category`:
 *
 *   GET  ?organizationId=&locationId=
 *        -> { categories, products } where categories is the store's
 *           managed list merged with categories existing products already
 *           use (so nothing is lost), and products is the shop-visible
 *           product list for per-product category assignment.
 *   POST { action: "assign", productId, category }
 *        Set one product's category ("" = 未分類). Only the category
 *        column is touched — never price, stock or shop visibility.
 *   POST { action: "rename", from, to }
 *        Rename a category on every product that uses it, so renaming in
 *        the managed list never makes products disappear.
 *   POST { action: "clear", name }
 *        Clear the category from products using it (category deleted in
 *        the managed list; products become 未分類, never deleted).
 */

async function storeCategories(
  db: ShopDb,
  org: string,
  locationAppId: string,
) {
  const [settings, locations] = await Promise.all([
    db
      .from("finance_settings")
      .select("location_id, settings")
      .eq("organization_id", org)
      .order("updated_at", { ascending: false }),
    db
      .from("locations")
      .select("id, app_id")
      .eq("organization_id", org)
      .limit(100),
  ]);
  if (settings.error || locations.error) return null;
  const location = locations.data.find(
    (row) => (row.app_id ?? row.id) === locationAppId,
  );
  const rows = settings.data as Array<{
    location_id: string | null;
    settings: Record<string, unknown> | null;
  }>;
  const locationStyle = location
    ? readShopStyle(rows.find((row) => row.location_id === location.id)?.settings)
    : null;
  if (locationStyle) return locationStyle.categories;
  const organizationStyle = readShopStyle(
    rows.find((row) => row.location_id == null)?.settings,
  );
  if (organizationStyle) return organizationStyle.categories;
  return effectiveShopStyle(null).categories;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const context = await shopScope(params.get("organizationId"), canManageShop);
  if (context instanceof Response) return context;
  const { db, org } = context;
  const locationId = params.get("locationId")?.trim() ?? "";
  if (locationId.length > 100) return shopReject("分店資料有誤", 400);

  const [categories, catalog] = await Promise.all([
    storeCategories(db, org, locationId),
    db
      .from("products")
      .select("id,name,category,image_url,is_shop_visible,shop_sort,is_active")
      .eq("organization_id", org)
      .eq("is_active", true)
      .order("shop_sort")
      .order("name")
      .limit(500),
  ]);
  if (!categories) return shopReject("商城分類暫時讀取不到", 503);
  if (catalog.error) return shopDbError(catalog.error, "商品清單暫時讀取不到");
  if (catalog.data.length === 500) {
    return shopReject("商品清單暫時無法完整讀取", 503);
  }

  return shopResponse({
    categories: mergeProductCategories(
      categories,
      catalog.data.map((row) => row.category),
    ),
    products: catalog.data
      .filter((row) => row.is_shop_visible === true)
      .map((row) => ({
        id: row.id,
        name: row.name,
        category: row.category ?? "",
        imageUrl: row.image_url ?? "",
      })),
  });
}

function cleanName(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name && name.length <= maxLength ? name : null;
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

  if (body.action === "assign") {
    if (!isUuid(body.productId)) return shopReject("無效商品編號", 400);
    const category =
      body.category === ""
        ? null
        : cleanName(body.category, 150);
    if (body.category !== "" && !category) {
      return shopReject("請選擇分類", 400);
    }
    const result = await db
      .from("products")
      .update({ category })
      .eq("organization_id", org)
      .eq("id", body.productId)
      .select("id, category")
      .maybeSingle();
    if (result.error || !result.data) {
      return shopReject("商品分類儲存未完成，請重新整理後再試", 409);
    }
    return shopResponse({ ok: true, product: result.data });
  }

  if (body.action === "rename") {
    const from = cleanName(body.from, 150);
    const to = cleanName(body.to, SHOP_CATEGORY_NAME_MAX_LENGTH);
    if (!from || !to) return shopReject("分類名稱請填 1–20 個字", 400);
    if (from === to) return shopResponse({ ok: true, updated: 0 });
    const result = await db
      .from("products")
      .update({ category: to })
      .eq("organization_id", org)
      .eq("category", from)
      .select("id");
    if (result.error) {
      return shopReject("商品分類改名同步未完成，請稍後再儲存一次", 409);
    }
    return shopResponse({ ok: true, updated: result.data.length });
  }

  if (body.action === "clear") {
    const name = cleanName(body.name, 150);
    if (!name) return shopReject("分類名稱有誤", 400);
    const result = await db
      .from("products")
      .update({ category: null })
      .eq("organization_id", org)
      .eq("category", name)
      .select("id");
    if (result.error) {
      return shopReject("商品分類清除未完成，請稍後再儲存一次", 409);
    }
    return shopResponse({ ok: true, updated: result.data.length });
  }

  return shopReject("無效操作", 400);
}

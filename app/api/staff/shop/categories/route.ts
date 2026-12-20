import { canManageShop } from "@/lib/staff-auth/operational-capabilities";
import {
  DEFAULT_SHOP_CATEGORIES,
  SHOP_CATEGORY_NAME_MAX_LENGTH,
  deriveAutoShopCategories,
  readShopStyle,
  type ShopCategory,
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
 * 商品分類 / 一鍵上架 support (OWNER/MANAGER, canManageShop).
 *
 * Categories are AUTO: derived from shop-visible products' Finance
 * `products.category` values, so listing a product with a category is
 * enough — no manual category setup. shopStyle.categories in Finance
 * `finance_settings.settings` are only advanced overrides
 * (icon/order/hidden), saved through the existing 商城樣式 saveSettings
 * path — no new SQL. This route handles the product side:
 *
 *   GET  ?organizationId=&locationId=
 *        -> { categories, autoCategories, manualCategories,
 *             categoryOptions, products }
 *           autoCategories: from is_active + is_shop_visible + TWD
 *             products (deduped, empty excluded, manual icon/order/
 *             hidden applied) — exactly what members see besides 全部.
 *           categories: autoCategories plus manual-only overrides
 *             (尚無上架商品，不顯示） for the advanced editor, so saving
 *             never drops an override.
 *           categoryOptions: names for dropdowns (auto, every product
 *             category, manual, defaults) — or type a new name.
 *           products: shop-visible list for category assignment.
 *   POST { action: "set-shop-visible", productId, isShopVisible, category? }
 *        One-click list/unlist. Listing sets is_shop_visible (and
 *        is_active, so it can actually sell) and, when `category` is
 *        provided, that category ("" = 未分類； a new name becomes a
 *        new auto category). Unlisting only clears is_shop_visible.
 *        Price/stock/image/badge/sort are never touched; ordering
 *        （訂購開關） is not touched either.
 *   POST { action: "assign", productId, category }
 *        Set one product's category ("" = 未分類； new names allowed).
 *   POST { action: "rename", from, to }
 *        Rename a category on every product that uses it.
 *   POST { action: "clear", name }
 *        Clear the category from products using it (products become
 *        未分類， never deleted).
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
  // Unset: no manual overrides. Auto categories come from products;
  // the five defaults are only dropdown suggestions, never shown empty.
  return [] as ShopCategory[];
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const context = await shopScope(params.get("organizationId"), canManageShop);
  if (context instanceof Response) return context;
  const { db, org } = context;
  const locationId = params.get("locationId")?.trim() ?? "";
  if (locationId.length > 100) return shopReject("分店資料有誤", 400);

  const [manualCategories, catalog] = await Promise.all([
    storeCategories(db, org, locationId),
    db
      .from("products")
      .select("id,name,category,image_url,is_shop_visible,shop_sort,is_active,price_minor,currency")
      .eq("organization_id", org)
      .eq("is_active", true)
      .order("shop_sort")
      .order("name")
      .limit(500),
  ]);
  if (!manualCategories) return shopReject("商城分類暫時讀取不到", 503);
  if (catalog.error) return shopDbError(catalog.error, "商品清單暫時讀取不到");
  if (catalog.data.length === 500) {
    return shopReject("商品清單暫時無法完整讀取", 503);
  }

  const shopVisible = catalog.data.filter(
    (row) => row.is_shop_visible === true && row.currency === "TWD",
  );
  const autoCategories = deriveAutoShopCategories(
    shopVisible.map((row) => row.category),
    manualCategories,
  );
  const autoNames = new Set(autoCategories.map((category) => category.name));
  const categories = [
    ...autoCategories,
    ...manualCategories.filter((category) => !autoNames.has(category.name)),
  ];
  const categoryOptions = [
    ...new Set(
      [
        ...autoCategories.map((category) => category.name),
        ...catalog.data.map((row) => row.category?.trim() ?? ""),
        ...manualCategories.map((category) => category.name),
        ...DEFAULT_SHOP_CATEGORIES.map((category) => category.name),
      ].filter(Boolean),
    ),
  ];

  return shopResponse({
    categories,
    autoCategories,
    manualCategories,
    categoryOptions,
    products: shopVisible.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category ?? "",
      imageUrl: row.image_url ?? "",
      priceMinor: Number(row.price_minor ?? 0),
      isShopVisible: true,
      isActive: row.is_active === true,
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

  if (body.action === "set-shop-visible") {
    if (!isUuid(body.productId) || typeof body.isShopVisible !== "boolean") {
      return shopReject("無效商品編號", 400);
    }
    const hasCategory = "category" in body;
    const category =
      body.category === "" ? null : cleanName(body.category, 150);
    if (hasCategory && body.category !== "" && !category) {
      return shopReject("分類名稱請填 1–20 個字", 400);
    }
    // New category names follow the shop category limit; an unchanged
    // longer legacy category may stay so listing is never blocked by it.
    if (category && category.length > SHOP_CATEGORY_NAME_MAX_LENGTH) {
      const existing = await db
        .from("products")
        .select("category")
        .eq("organization_id", org)
        .eq("id", body.productId)
        .maybeSingle();
      if (existing.error || existing.data?.category?.trim() !== category) {
        return shopReject("分類名稱請填 1–20 個字", 400);
      }
    }
    const patch: Record<string, unknown> = body.isShopVisible
      ? { is_shop_visible: true, is_active: true }
      : { is_shop_visible: false };
    if (hasCategory) patch.category = category;
    const result = await db
      .from("products")
      .update(patch)
      .eq("organization_id", org)
      .eq("id", body.productId)
      .select("id,name,category,image_url,is_shop_visible,is_active,price_minor")
      .maybeSingle();
    if (result.error || !result.data) {
      return shopReject(
        body.isShopVisible
          ? "上架未完成，請重新整理後再試"
          : "下架未完成，請重新整理後再試",
        409,
      );
    }
    return shopResponse({
      ok: true,
      product: {
        id: result.data.id,
        name: result.data.name,
        category: result.data.category ?? "",
        imageUrl: result.data.image_url ?? "",
        isShopVisible: result.data.is_shop_visible === true,
        isActive: result.data.is_active === true,
        priceMinor: Number(result.data.price_minor ?? 0),
      },
    });
  }

  if (body.action === "assign") {
    if (!isUuid(body.productId)) return shopReject("無效商品編號", 400);
    const category =
      body.category === ""
        ? null
        : cleanName(body.category, SHOP_CATEGORY_NAME_MAX_LENGTH);
    if (body.category !== "" && !category) {
      return shopReject("分類名稱請填 1–20 個字", 400);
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

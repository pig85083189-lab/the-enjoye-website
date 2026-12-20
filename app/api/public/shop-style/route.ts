import {
  createBeautyOsFinanceClient,
  getBeautyOsFinanceConfigStatus,
} from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import {
  DEFAULT_SHOP_STYLE,
  deriveAutoShopCategories,
  normalizeShopStyle,
  readShopStyle,
  resolveShopBannerImageUrl,
  resolveShopCategoryIconImageUrl,
  type ShopCategory,
  type ShopStyle,
} from "@/lib/shop/shop-style";

/**
 * Public read-only member-shop （商城） style for the member site.
 *
 * The style is stored per location in the Finance project's
 * `finance_settings.settings` jsonb (`shopStyle` key), written from the
 * backend 商城訂單「商城樣式」tab (OWNER/MANAGER) through the same
 * saveSettings path as the price-list store name. The member browser
 * client connects to Booking and cannot read Finance tables
 * (service_role only), so the member site reads the style here instead.
 * Only the style object is exposed — no other settings leave the server.
 *
 *   GET /api/public/shop-style?organizationId=<org app id>&locationId=<location app id>
 *   -> 200 { shopStyle, source, autoCategories, categories }
 *
 * Categories are AUTO: derived here from shop-visible products
 * (Finance products: is_active + is_shop_visible + currency TWD, in
 * shop_sort/name order), deduped by `category`, empty excluded. Listing
 * a product with a category is enough for the category to appear — the
 * stored shopStyle.categories are only advanced overrides (manual icon
 * wins, manual order first, visible=false hides). A stored category
 * with no shop-visible product is NOT returned, and a new product
 * category is never blocked by the stored list. `shopStyle.categories`,
 * `autoCategories` and top-level `categories` all carry this same auto
 * list; the member site shows 全部 plus these (visible only). Icons
 * auto-map （精油🌿 保養🧴 福袋🎁 沐浴🛁 新品✨, other 🛍️). Each
 * category is { id, name, icon, iconImageUrl, visible }: `icon` is a
 * single emoji and a non-empty `iconImageUrl` (uploaded icon image,
 * absolute URL on this origin) takes precedence over the emoji; empty
 * iconImageUrl means show the emoji. The fixed 「全部」 tile is
 * `shopStyle.allIcon` (single emoji, "" = unset) /
 * `shopStyle.allIconImageUrl` (uploaded image, absolute URL on this
 * origin, takes precedence; "" = use the emoji); both empty means the
 * member site shows the default 🛍️. The same two fields are mirrored
 * at the top level (allIcon / allIconImageUrl).
 * No cache: a one-click listing shows its category on next refresh.
 *
 * `locationId` may be omitted when the organization has a single
 * location. Unset/unknown style falls back to the default style (with
 * auto categories still derived when the organization resolves) so the
 * member shop home never breaks; `source` says which happened. The
 * free-shipping threshold is not part of the style — the member site
 * combines bannerSubtitle with the delivery settings.
 */
const headers = {
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function reply(
  request: Request,
  style: ShopStyle,
  source: "location" | "organization" | "default",
  autoCategories: ShopCategory[],
) {
  const origin = new URL(request.url).origin;
  const categories = autoCategories.map((category) => ({
    ...category,
    iconImageUrl: resolveShopCategoryIconImageUrl(
      category.iconImageUrl ?? "",
      origin,
    ),
  }));
  const allIconImageUrl = resolveShopCategoryIconImageUrl(
    style.allIconImageUrl ?? "",
    origin,
  );
  const shopStyle: ShopStyle = {
    ...style,
    allIcon: style.allIcon ?? "",
    allIconImageUrl,
    banners: style.banners.map((banner) => ({
      ...banner,
      imageUrl: resolveShopBannerImageUrl(banner.imageUrl, origin),
    })),
    categories,
  };
  return Response.json(
    {
      shopStyle,
      source,
      autoCategories: categories,
      categories,
      allIcon: shopStyle.allIcon,
      allIconImageUrl,
    },
    { headers },
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId")?.trim() ?? "";
  const locationId = params.get("locationId")?.trim() ?? "";
  const fallback = normalizeShopStyle(DEFAULT_SHOP_STYLE);
  if (
    !organizationId ||
    organizationId.length > 100 ||
    locationId.length > 100
  ) {
    return reply(request, fallback, "default", []);
  }

  const finance = createBeautyOsFinanceClient();
  if (!finance || !getBeautyOsFinanceConfigStatus().configured) {
    return reply(request, fallback, "default", []);
  }

  try {
    const scope = await resolveHistoryScope(
      finance,
      organizationId,
      locationId ? [locationId] : [],
    );
    const location =
      scope.locations.find((row) => row.app_id === locationId) ??
      (!locationId && scope.locations.length === 1 ? scope.locations[0] : null);

    const [settingsResult, productsResult] = await Promise.all([
      finance
        .from("finance_settings")
        .select("location_id, settings")
        .eq("organization_id", scope.organizationId)
        .order("updated_at", { ascending: false }),
      finance
        .from("products")
        .select("category")
        .eq("organization_id", scope.organizationId)
        .eq("is_active", true)
        .eq("is_shop_visible", true)
        .eq("currency", "TWD")
        .order("shop_sort")
        .order("name")
        .limit(500),
    ]);

    let style = fallback;
    let source: "location" | "organization" | "default" = "default";
    if (!settingsResult.error && settingsResult.data) {
      const rows = settingsResult.data as Array<{
        location_id: string | null;
        settings: Record<string, unknown> | null;
      }>;
      const locationStyle = location
        ? readShopStyle(
            rows.find((row) => row.location_id === location.id)?.settings,
          )
        : null;
      const organizationStyle = readShopStyle(
        rows.find((row) => row.location_id == null)?.settings,
      );
      if (locationStyle) {
        style = locationStyle;
        source = "location";
      } else if (organizationStyle) {
        style = organizationStyle;
        source = "organization";
      }
    }

    // Products unreadable (e.g. shop SQL not applied): no auto
    // categories rather than showing empty stored categories.
    const autoCategories = productsResult.error
      ? []
      : deriveAutoShopCategories(
          (productsResult.data ?? []).map((row) => row.category),
          source === "default" ? [] : style.categories,
        );
    return reply(request, style, source, autoCategories);
  } catch {
    return reply(request, fallback, "default", []);
  }
}

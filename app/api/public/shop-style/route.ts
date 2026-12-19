import {
  createBeautyOsFinanceClient,
  getBeautyOsFinanceConfigStatus,
} from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import {
  DEFAULT_SHOP_STYLE,
  normalizeShopStyle,
  readShopStyle,
  resolveShopBannerImageUrl,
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
 *   -> 200 { shopStyle, source: "location" | "organization" | "default" }
 *
 * `locationId` may be omitted when the organization has a single
 * location. Unset, unknown, or unavailable all fall back to the default
 * style so the member shop home never breaks; `source` says which
 * happened. The free-shipping threshold is not part of the style — the
 * member site combines bannerSubtitle with the delivery settings.
 *
 * The style always carries `banners` ([{id,imageUrl,linkUrl}], display
 * order; empty = member site shows the text banner) and `categories`
 * ([{id,name,icon,visible}], display order; defaults when unset).
 * Uploaded banner images are rewritten onto this backend's origin
 * (/api/public/shop-banner-image?path=...) so the member site can render
 * imageUrl directly.
 */
const headers = {
  "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function reply(
  request: Request,
  style: ShopStyle,
  source: "location" | "organization" | "default",
) {
  const origin = new URL(request.url).origin;
  const shopStyle: ShopStyle = {
    ...style,
    banners: style.banners.map((banner) => ({
      ...banner,
      imageUrl: resolveShopBannerImageUrl(banner.imageUrl, origin),
    })),
    categories: style.categories.map((category) => ({ ...category })),
  };
  return Response.json({ shopStyle, source }, { headers });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId")?.trim() ?? "";
  const locationId = params.get("locationId")?.trim() ?? "";
  if (
    !organizationId ||
    organizationId.length > 100 ||
    locationId.length > 100
  ) {
    return reply(request, normalizeShopStyle(DEFAULT_SHOP_STYLE), "default");
  }

  const finance = createBeautyOsFinanceClient();
  if (!finance || !getBeautyOsFinanceConfigStatus().configured) {
    return reply(request, normalizeShopStyle(DEFAULT_SHOP_STYLE), "default");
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

    const { data, error } = await finance
      .from("finance_settings")
      .select("location_id, settings")
      .eq("organization_id", scope.organizationId)
      .order("updated_at", { ascending: false });
    if (error || !data) {
      return reply(request, normalizeShopStyle(DEFAULT_SHOP_STYLE), "default");
    }

    const rows = data as Array<{
      location_id: string | null;
      settings: Record<string, unknown> | null;
    }>;
    const locationStyle = location
      ? readShopStyle(
          rows.find((row) => row.location_id === location.id)?.settings,
        )
      : null;
    if (locationStyle) return reply(request, locationStyle, "location");

    const organizationStyle = readShopStyle(
      rows.find((row) => row.location_id == null)?.settings,
    );
    if (organizationStyle) return reply(request, organizationStyle, "organization");

    return reply(request, normalizeShopStyle(DEFAULT_SHOP_STYLE), "default");
  } catch {
    return reply(request, normalizeShopStyle(DEFAULT_SHOP_STYLE), "default");
  }
}

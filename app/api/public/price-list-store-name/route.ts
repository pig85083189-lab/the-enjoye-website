import {
  createBeautyOsFinanceClient,
  getBeautyOsFinanceConfigStatus,
} from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import {
  DEFAULT_PRICE_LIST_STORE_NAME,
  readPriceListStoreName,
} from "@/lib/finance/price-list-store-name";

/**
 * Public read-only price-list （價目表） store name for the member site.
 *
 * The name is stored per location in the Finance project's
 * `finance_settings.settings` jsonb (`priceListStoreName` key), written
 * from the backend 營運總覽「價目表店名」setting (OWNER/MANAGER). The member
 * browser client connects to Booking and cannot read Finance tables
 * (service_role only), so the member site reads the name here instead.
 * Only the display name is exposed — no other settings leave the server.
 *
 *   GET /api/public/price-list-store-name?organizationId=<org app id>&locationId=<location app id>
 *   -> 200 { storeName, source: "location" | "organization" | "default" }
 *
 * `locationId` may be omitted when the organization has a single
 * location. Unset, unknown, or unavailable all fall back to the default
 * name so the member receipt never breaks; `source` says which happened.
 */
const headers = {
  "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function reply(storeName: string, source: "location" | "organization" | "default") {
  return Response.json({ storeName, source }, { headers });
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
    return reply(DEFAULT_PRICE_LIST_STORE_NAME, "default");
  }

  const finance = createBeautyOsFinanceClient();
  if (!finance || !getBeautyOsFinanceConfigStatus().configured) {
    return reply(DEFAULT_PRICE_LIST_STORE_NAME, "default");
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
    if (error || !data) return reply(DEFAULT_PRICE_LIST_STORE_NAME, "default");

    const rows = data as Array<{
      location_id: string | null;
      settings: Record<string, unknown> | null;
    }>;
    const locationName = location
      ? readPriceListStoreName(
          rows.find((row) => row.location_id === location.id)?.settings,
        )
      : null;
    if (locationName) return reply(locationName, "location");

    const organizationName = readPriceListStoreName(
      rows.find((row) => row.location_id == null)?.settings,
    );
    if (organizationName) return reply(organizationName, "organization");

    return reply(DEFAULT_PRICE_LIST_STORE_NAME, "default");
  } catch {
    return reply(DEFAULT_PRICE_LIST_STORE_NAME, "default");
  }
}

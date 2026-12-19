import {
  canManageShop,
  canReadShopOrders,
} from "@/lib/staff-auth/operational-capabilities";
import {
  isNonNegativeInt,
  isUuid,
  sameOrigin,
  shopDbError,
  shopReject,
  shopResponse,
  shopScope,
} from "@/lib/shop/server";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const context = await shopScope(params.get("organizationId"), canReadShopOrders);
  if (context instanceof Response) return context;
  const { db, org } = context;
  const [settings, locations] = await Promise.all([
    db
      .from("shop_delivery_settings")
      .select(
        "organization_id,location_id,is_open,home_shipping_fee_minor,convenience_shipping_fee_minor,free_shipping_threshold_minor,cod_enabled,transfer_enabled,transfer_instructions,updated_at,updated_by",
      )
      .eq("organization_id", org)
      .maybeSingle(),
    db
      .from("locations")
      .select("id,app_id,name,is_active")
      .eq("organization_id", org)
      .eq("is_active", true)
      .limit(100),
  ]);
  if (settings.error) return shopDbError(settings.error, "配送設定暫時無法讀取");
  if (locations.error) return shopDbError(locations.error, "分店清單暫時無法讀取");
  return shopResponse({
    settings: settings.data,
    locations: locations.data.map((row) => ({
      id: row.id,
      appId: row.app_id ?? row.id,
      name: row.name ?? row.app_id ?? "分店",
    })),
  });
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
  const { db, org, actor } = context;

  const threshold =
    body.freeShippingThresholdMinor == null || body.freeShippingThresholdMinor === ""
      ? null
      : body.freeShippingThresholdMinor;
  if (
    typeof body.isOpen !== "boolean" ||
    typeof body.codEnabled !== "boolean" ||
    typeof body.transferEnabled !== "boolean" ||
    !isNonNegativeInt(body.homeShippingFeeMinor) ||
    !isNonNegativeInt(body.convenienceShippingFeeMinor) ||
    (threshold !== null && !isNonNegativeInt(threshold)) ||
    (body.locationId != null && body.locationId !== "" && !isUuid(body.locationId)) ||
    (body.isOpen && !isUuid(body.locationId))
  ) {
    return shopReject(
      body.isOpen && !isUuid(body.locationId)
        ? "開放下單前請先選擇出貨分店"
        : "請確認配送設定金額與開關",
      400,
    );
  }
  if (isUuid(body.locationId)) {
    const location = await db
      .from("locations")
      .select("id")
      .eq("organization_id", org)
      .eq("id", body.locationId)
      .eq("is_active", true)
      .maybeSingle();
    if (location.error || !location.data) return shopReject("無法確認出貨分店", 409);
  }

  const result = await db
    .from("shop_delivery_settings")
    .upsert(
      {
        organization_id: org,
        location_id: isUuid(body.locationId) ? body.locationId : null,
        is_open: body.isOpen,
        home_shipping_fee_minor: body.homeShippingFeeMinor,
        convenience_shipping_fee_minor: body.convenienceShippingFeeMinor,
        free_shipping_threshold_minor: threshold,
        cod_enabled: body.codEnabled,
        transfer_enabled: body.transferEnabled,
        transfer_instructions:
          typeof body.transferInstructions === "string"
            ? body.transferInstructions.trim().slice(0, 1000) || null
            : null,
        updated_at: new Date().toISOString(),
        updated_by: actor,
      },
      { onConflict: "organization_id" },
    )
    .select("organization_id,is_open,updated_at")
    .maybeSingle();
  if (result.error) return shopDbError(result.error, "配送設定儲存未完成");
  return shopResponse({ ok: true, settings: result.data });
}

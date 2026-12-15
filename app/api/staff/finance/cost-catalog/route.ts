import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import { FINANCE_SETTINGS_READERS } from "@/lib/finance/smart-settings";
import { unavailableCostCatalog } from "@/lib/finance/cost-catalog";
import {
  loadCostCatalog,
  type CostCatalogDb,
} from "@/lib/finance/cost-catalog-server";

const headers = { "Cache-Control": "private, no-store" };

/**
 * Read-only catalog for cost settings: existing 課程/療程 + 加購 (Booking)
 * and 產品 + 套票 (Finance), organization-scoped, so the cost form can offer
 * a dropdown instead of hand-typed names/codes. Same read permission as the
 * finance settings list (OWNER/MANAGER/ACCOUNTANT; non-OWNER limited to
 * their locations). Writes still go through /api/staff/finance/settings
 * saveCost (OWNER/MANAGER) — this route never writes.
 *
 * Body: { organizationId, locationId }
 * Each catalog section reports its own availability + real failure reason;
 * a failed section is never disguised as an empty list.
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { ...unavailableCostCatalog("請求格式不正確"), code: "COST_CATALOG_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const organizationId =
    typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const locationId =
    typeof body.locationId === "string" ? body.locationId.trim() : "";
  if (!organizationId || organizationId.length > 100 || !locationId || locationId.length > 100) {
    return Response.json(
      { ...unavailableCostCatalog("請選擇組織與門市"), code: "COST_CATALOG_BAD_REQUEST" },
      { status: 400, headers },
    );
  }

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  const role =
    identity.status === "ok" ? identity.membership.role.trim().toUpperCase() : null;
  if (
    identity.status !== "ok" ||
    !identity.membership.isActive ||
    !role ||
    !FINANCE_SETTINGS_READERS.has(role)
  ) {
    return Response.json(
      {
        ...unavailableCostCatalog(
          "目前登入角色不符合權限（讀取限 OWNER / MANAGER / ACCOUNTANT），不顯示項目清單。",
        ),
        code: "COST_CATALOG_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }
  if (role !== "OWNER" && !identity.membership.locationIds.includes(locationId)) {
    return Response.json(
      {
        ...unavailableCostCatalog("目前帳號沒有這個門市的權限，不顯示項目清單。"),
        code: "COST_CATALOG_LOCATION_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }

  const finance = createBeautyOsFinanceClient();
  const booking = createServiceRoleClient();

  // Verify the location belongs to this organization (same scope check as
  // the settings route) before returning any catalog rows.
  try {
    if (finance) {
      const scope = await resolveHistoryScope(
        finance,
        organizationId,
        identity.membership.locationIds,
      );
      if (!scope.locations.some((row) => row.app_id === locationId)) {
        return Response.json(
          {
            ...unavailableCostCatalog(
              "這個門市不屬於目前組織，或帳號沒有這個門市的權限，不顯示項目清單。",
            ),
            code: "COST_CATALOG_LOCATION_FORBIDDEN",
          },
          { status: 403, headers },
        );
      }
    } else if (booking) {
      const org = await booking
        .from("organizations")
        .select("id")
        .eq("app_id", organizationId)
        .limit(2);
      const location =
        org.data?.length === 1
          ? await booking
              .from("locations")
              .select("id,app_id")
              .eq("organization_id", org.data[0]!.id)
              .eq("app_id", locationId)
              .limit(2)
          : null;
      if (!location || location.error || location.data?.length !== 1) {
        return Response.json(
          {
            ...unavailableCostCatalog(
              "這個門市不屬於目前組織，或帳號沒有這個門市的權限，不顯示項目清單。",
            ),
            code: "COST_CATALOG_LOCATION_FORBIDDEN",
          },
          { status: 403, headers },
        );
      }
    } else {
      return Response.json(
        {
          ...unavailableCostCatalog(
            "Booking 與 Finance 資料庫連線都尚未設定，讀不到現有項目；可先手動輸入。",
          ),
          code: "COST_CATALOG_DB_CONFIG_MISSING",
        },
        { status: 503, headers },
      );
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    console.error("[staff-finance-cost-catalog]", detail);
    return Response.json(
      {
        ...unavailableCostCatalog(
          `門市範圍確認失敗${detail ? `：${detail}` : ""}，不顯示項目清單；可先手動輸入。`,
        ),
        code: "COST_CATALOG_SCOPE_FAILED",
      },
      { status: 503, headers },
    );
  }

  const catalog = await loadCostCatalog({
    organizationId,
    booking: booking as unknown as CostCatalogDb | null,
    finance: finance as unknown as CostCatalogDb | null,
  });
  return Response.json(catalog, { headers });
}

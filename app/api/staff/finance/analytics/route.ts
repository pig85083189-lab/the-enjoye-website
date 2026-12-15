import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import {
  createBeautyOsFinanceClient,
  getBeautyOsFinanceConfigStatus,
} from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import { readSmartAnalytics } from "@/lib/finance/smart-analytics";

const headers = { "Cache-Control": "private, no-store" };
const readers = new Set(["OWNER", "MANAGER", "ACCOUNTANT"]);
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PERIOD_DAYS = 732;

function isRealYmd(ymd: string): boolean {
  if (!YMD.test(ymd)) return false;
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m! - 1 && date.getUTCDate() === d;
}

/**
 * POST /api/staff/finance/analytics
 * Body: { organizationId, locationId, startYmd, endYmd } (app ids;
 * Asia/Taipei business dates, inclusive).
 *
 * Read-only Finance analytics. The browser client connects to
 * Booking/auth, so Finance tables are read here with the dedicated
 * Finance server client after validating role (OWNER/MANAGER/ACCOUNTANT),
 * organisation and location on the server — that validation is the
 * permission boundary because the Finance client bypasses RLS.
 * Organisation/location app ids are resolved to DB uuids server-side via
 * resolveHistoryScope; non-owners are limited to their locationIds.
 * Sections fail closed individually (see lib/finance/smart-analytics.ts).
 */
export async function POST(request: Request) {
  let body: {
    organizationId?: unknown;
    locationId?: unknown;
    startYmd?: unknown;
    endYmd?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json(
      { error: "財務分析讀取失敗：請檢查組織、門市與期間", code: "FINANCE_ANALYTICS_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const organizationId = typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const locationId = typeof body.locationId === "string" ? body.locationId.trim() : "";
  const startYmd = typeof body.startYmd === "string" ? body.startYmd.trim() : "";
  const endYmd = typeof body.endYmd === "string" ? body.endYmd.trim() : "";
  const periodDays =
    isRealYmd(startYmd) && isRealYmd(endYmd)
      ? (Date.parse(`${endYmd}T00:00:00Z`) - Date.parse(`${startYmd}T00:00:00Z`)) / 86400000 + 1
      : 0;
  if (
    !organizationId || organizationId.length > 100 ||
    !locationId || locationId.length > 100 ||
    periodDays < 1 || periodDays > MAX_PERIOD_DAYS
  ) {
    return Response.json(
      {
        error: `財務分析讀取失敗：請選擇組織與門市，期間需為有效日期且不超過 ${MAX_PERIOD_DAYS} 天。目前不顯示分析數字（不是 0）。`,
        code: "FINANCE_ANALYTICS_BAD_REQUEST",
      },
      { status: 400, headers },
    );
  }

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  const role = identity.status === "ok" ? identity.membership.role.trim().toUpperCase() : null;
  if (identity.status !== "ok" || !identity.membership.isActive || !role || !readers.has(role)) {
    return Response.json(
      {
        error: "財務分析讀取失敗：目前登入角色不符合財務分析讀取權限（讀取限 OWNER / MANAGER / ACCOUNTANT）。目前不顯示分析數字（不是 0）。",
        code: "FINANCE_ANALYTICS_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }
  if (role !== "OWNER" && !identity.membership.locationIds.includes(locationId)) {
    return Response.json(
      {
        error: "財務分析讀取失敗：目前帳號沒有這個門市的權限。目前不顯示分析數字（不是 0）。",
        code: "FINANCE_ANALYTICS_LOCATION_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }

  const config = getBeautyOsFinanceConfigStatus();
  const finance = createBeautyOsFinanceClient();
  if (!finance || !config.configured || config.keyRole === "anon" || config.keyRole === "authenticated") {
    return Response.json(
      {
        error: "財務分析讀取失敗：Finance 資料庫連線尚未設定完整（需 BEAUTY_OS_SUPABASE_URL 指向 Finance 專案與 service_role 金鑰，設定後重新部署；不要把金鑰貼到聊天）。目前不顯示分析數字（不是 0）。",
        code: "FINANCE_DB_CONFIG_MISSING",
      },
      { status: 503, headers },
    );
  }

  try {
    const scope = await resolveHistoryScope(
      finance,
      organizationId,
      role === "OWNER" ? [] : identity.membership.locationIds,
    );
    const location = scope.locations.find((row) => row.app_id === locationId);
    if (!location) {
      return Response.json(
        {
          error: "財務分析讀取失敗：這個門市不屬於目前組織，或帳號沒有這個門市的權限。目前不顯示分析數字（不是 0）。",
          code: "FINANCE_ANALYTICS_LOCATION_FORBIDDEN",
        },
        { status: 403, headers },
      );
    }
    const result = await readSmartAnalytics(finance, {
      organizationDbId: scope.organizationId,
      locationDbId: location.id,
      locationId,
      startYmd,
      endYmd,
    });
    return Response.json(result, { headers });
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    console.error("[staff-finance-analytics]", code || (error instanceof Error ? error.message : ""));
    return Response.json(
      {
        error: `財務分析讀取失敗：無法解析組織與門市${code ? `（錯誤代碼 ${code}）` : ""}。目前不顯示分析數字（不是 0）。`,
        code: code || "FINANCE_ANALYTICS_FAILED",
      },
      { status: 503, headers },
    );
  }
}

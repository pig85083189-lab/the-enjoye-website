import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import {
  createBeautyOsFinanceClient,
  getBeautyOsFinanceConfigStatus,
} from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import { readFinanceStoredValue } from "@/lib/finance/stored-value-server";

const headers = { "Cache-Control": "private, no-store" };
const readers = new Set(["OWNER", "MANAGER", "ACCOUNTANT"]);
const NOT_COUNTED =
  "一般儲值與儲值票購買未計入目前金額，實收可能少計（不是 NT$0）。";

/**
 * General top-ups and stored-value ticket purchases collect money in
 * the Finance Supabase project without a Booking transaction, while
 * the browser client is connected to Booking/auth. This route
 * validates the staff membership (role + organization + location) on
 * the server, then reads Finance with the dedicated server client and
 * the validated uuids. Permissions are not widened: STAFF and other
 * locations stay blocked, and location-less history is only attributed
 * for a single-location organization (see stored-value-server.ts).
 */
export async function POST(request: Request) {
  let body: { organizationId?: unknown; locationId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json(
      { error: `儲值入帳讀取失敗：請檢查組織與門市。${NOT_COUNTED}`, code: "FINANCE_STORED_VALUE_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const organizationId = typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const locationId = typeof body.locationId === "string" ? body.locationId.trim() : "";
  if (!organizationId || organizationId.length > 100 || !locationId || locationId.length > 100) {
    return Response.json(
      { error: `儲值入帳讀取失敗：請選擇組織與門市。${NOT_COUNTED}`, code: "FINANCE_STORED_VALUE_BAD_REQUEST" },
      { status: 400, headers },
    );
  }

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  const role = identity.status === "ok" ? identity.membership.role.trim().toUpperCase() : null;
  if (identity.status !== "ok" || !identity.membership.isActive || !role || !readers.has(role)) {
    return Response.json(
      {
        error: `儲值入帳讀取失敗：目前登入角色不符合財務讀取權限（限 OWNER / MANAGER / ACCOUNTANT）。${NOT_COUNTED}`,
        code: "FINANCE_STORED_VALUE_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }
  if (role !== "OWNER" && !identity.membership.locationIds.includes(locationId)) {
    return Response.json(
      {
        error: `儲值入帳讀取失敗：目前帳號沒有這個門市的權限。${NOT_COUNTED}`,
        code: "FINANCE_STORED_VALUE_LOCATION_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }

  const config = getBeautyOsFinanceConfigStatus();
  const finance = createBeautyOsFinanceClient();
  if (!finance || !config.configured) {
    const missing = config.missing.length
      ? `缺少 ${config.missing.join("、")}`
      : "BEAUTY_OS_SUPABASE_URL 不是 Finance 專案 bfzquejrtgqzzarhkiya";
    return Response.json(
      {
        error:
          `儲值入帳讀取失敗：Finance 資料庫連線尚未設定完整（${missing}）。` +
          "請在 Vercel Production 設定 BEAUTY_OS_SUPABASE_URL（指向 Finance 專案）與 " +
          `BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY 後重新部署；不要把金鑰貼到聊天。${NOT_COUNTED}`,
        code: "FINANCE_DB_CONFIG_MISSING",
      },
      { status: 503, headers },
    );
  }
  if (config.keyRole === "anon" || config.keyRole === "authenticated") {
    return Response.json(
      {
        error:
          `儲值入帳讀取失敗：Vercel 的 BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY 目前放的是 ${config.keyRole} 金鑰，` +
          "不是 Finance 專案的 service_role（或 sb_secret_）金鑰，所以 Finance 會回 42501。" +
          `請在 Vercel 改放 Finance 專案的 service_role 金鑰後重新部署；不要把金鑰貼到聊天。${NOT_COUNTED}`,
        code: "FINANCE_DB_KEY_ROLE",
      },
      { status: 503, headers },
    );
  }

  try {
    const scope = await resolveHistoryScope(finance, organizationId, identity.membership.locationIds);
    const location = scope.locations.find((row) => row.app_id === locationId);
    if (!location) {
      return Response.json(
        {
          error: `儲值入帳讀取失敗：這個門市不屬於目前組織，或帳號沒有這個門市的權限。${NOT_COUNTED}`,
          code: "FINANCE_STORED_VALUE_LOCATION_FORBIDDEN",
        },
        { status: 403, headers },
      );
    }
    const result = await readFinanceStoredValue(finance, {
      organizationDbId: scope.organizationId,
      locationId,
    });
    return Response.json(result, { headers });
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    const detail = error instanceof Error ? error.message : "";
    console.error("[staff-finance-stored-value]", code || detail);
    const hint =
      code === "42501"
        ? "登入角色與門市已在伺服器驗證通過，這是 Finance 端權限：多半是 Finance 的 stored_value_ledger_entries / ticket_stored_value_purchases 尚未放行 service_role SELECT，或 Vercel 的 BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY 不是 Finance 的 service_role 金鑰。"
        : code === "PGRST205" || code === "42P01"
          ? "Finance 專案找不到儲值資料表，請確認讀的是 Finance（bfzquejrtgqzzarhkiya）、不是 Booking。"
          : "";
    return Response.json(
      {
        error:
          `儲值入帳讀取失敗：Finance 資料庫讀取錯誤${code ? `（錯誤代碼 ${code}）` : ""}` +
          `${detail ? ` ${detail}` : ""}。${hint}${NOT_COUNTED}`,
        code: code || "FINANCE_STORED_VALUE_READ_FAILED",
      },
      { status: 503, headers },
    );
  }
}

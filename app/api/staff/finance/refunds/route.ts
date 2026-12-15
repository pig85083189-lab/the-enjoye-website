import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import {
  createBeautyOsFinanceClient,
  getBeautyOsFinanceConfigStatus,
} from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import { readFinanceRefundEvents } from "@/lib/finance/refund-events-server";

const headers = { "Cache-Control": "private, no-store" };
const readers = new Set(["OWNER", "MANAGER", "ACCOUNTANT"]);
const NOT_NET = "目前金額是未扣退款的收款，不是淨實收。";

/**
 * Finance refunds live in the Finance Supabase project, while the browser
 * client is connected to Booking/auth. This route validates the staff
 * membership (role + organization + location) on the server, then reads
 * refunds from Finance with the dedicated server client. Permissions are
 * not widened: STAFF and other locations stay blocked.
 */
export async function POST(request: Request) {
  let body: { organizationId?: unknown; locationId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "請檢查組織與門市", code: "FINANCE_REFUND_BAD_REQUEST" }, { status: 400, headers });
  }
  const organizationId = typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const locationId = typeof body.locationId === "string" ? body.locationId.trim() : "";
  if (!organizationId || organizationId.length > 100 || !locationId || locationId.length > 100) {
    return Response.json({ error: "請選擇組織與門市", code: "FINANCE_REFUND_BAD_REQUEST" }, { status: 400, headers });
  }

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  const role = identity.status === "ok" ? identity.membership.role.trim().toUpperCase() : null;
  if (identity.status !== "ok" || !identity.membership.isActive || !role || !readers.has(role)) {
    return Response.json(
      {
        error: `退款資料讀取失敗：目前登入角色不符合退款讀取權限（限 OWNER / MANAGER / ACCOUNTANT）。${NOT_NET}`,
        code: "FINANCE_REFUND_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }
  if (role !== "OWNER" && !identity.membership.locationIds.includes(locationId)) {
    return Response.json(
      {
        error: `退款資料讀取失敗：目前帳號沒有這個門市的權限。${NOT_NET}`,
        code: "FINANCE_REFUND_LOCATION_FORBIDDEN",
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
          `退款資料讀取失敗：Finance 資料庫連線尚未設定完整（${missing}）。` +
          "請在 Vercel Production 設定 BEAUTY_OS_SUPABASE_URL（指向 Finance 專案）與 " +
          `BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY 後重新部署；不要把金鑰貼到聊天。${NOT_NET}`,
        code: "FINANCE_DB_CONFIG_MISSING",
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
          error: `退款資料讀取失敗：這個門市不屬於目前組織，或帳號沒有這個門市的權限。${NOT_NET}`,
          code: "FINANCE_REFUND_LOCATION_FORBIDDEN",
        },
        { status: 403, headers },
      );
    }
    const result = await readFinanceRefundEvents(finance, scope.organizationId, location.id);
    return Response.json(result, { headers });
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    const detail = error instanceof Error ? error.message : "";
    console.error("[staff-finance-refunds]", code || detail);
    return Response.json(
      {
        error:
          `退款資料讀取失敗：Finance 資料庫讀取錯誤${code ? `（錯誤代碼 ${code}）` : ""}` +
          `${detail ? ` ${detail}` : ""}。${NOT_NET}`,
        code: code || "FINANCE_REFUND_READ_FAILED",
      },
      { status: 503, headers },
    );
  }
}

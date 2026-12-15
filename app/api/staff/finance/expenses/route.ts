import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { assertOperationalStaffId } from "@/lib/staff-auth/staff-id";
import {
  createBeautyOsFinanceClient,
  getBeautyOsFinanceConfigStatus,
} from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import {
  createFinanceExpense,
  listFinanceExpenses,
  parseFinanceExpenseCreateInput,
} from "@/lib/finance/expense-server";
import { isExpenseRemoteWritePilotEnabled } from "@/lib/finance/expense-remote-write-flag";

const headers = { "Cache-Control": "private, no-store" };
const readers = new Set(["OWNER", "MANAGER", "ACCOUNTANT"]);
const writers = new Set(["OWNER", "MANAGER"]);
const NOT_SHOWN = "目前不顯示支出金額（不是 NT$0）。";

/**
 * Finance expenses live in the Finance Supabase project
 * (bfzquejrtgqzzarhkiya), while the browser client is connected to
 * Booking/auth (knccefcxncglgpmvgqlp), so browser select/insert on
 * public.expenses can never reach the table. This route validates the
 * staff membership (role + organization + location, plus the expense
 * write pilot for creates) on the server, then reads/writes Finance
 * with the dedicated server client and the validated uuids.
 * created_by_staff_id always comes from the authenticated membership's
 * operational staff id, never from the request body. Permissions are
 * not widened: STAFF/RECEPTIONIST cannot read, only OWNER/MANAGER can
 * create, and other locations stay blocked.
 */
export async function POST(request: Request) {
  let body: {
    action?: unknown;
    organizationId?: unknown;
    locationId?: unknown;
    expense?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json(
      { error: "支出資料處理失敗：請檢查組織與門市", code: "FINANCE_EXPENSE_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const action = body.action === "create" ? "create" : body.action === "list" ? "list" : "";
  const organizationId = typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const locationId = typeof body.locationId === "string" ? body.locationId.trim() : "";
  if (!action || !organizationId || organizationId.length > 100 || !locationId || locationId.length > 100) {
    return Response.json(
      { error: "支出資料處理失敗：請選擇組織與門市", code: "FINANCE_EXPENSE_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const verb = action === "create" ? "新增" : "讀取";

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  const role = identity.status === "ok" ? identity.membership.role.trim().toUpperCase() : null;
  const allowed = action === "create" ? writers : readers;
  if (identity.status !== "ok" || !identity.membership.isActive || !role || !allowed.has(role)) {
    return Response.json(
      {
        error:
          `支出${verb}失敗：目前登入角色不符合支出${verb}權限` +
          `（${action === "create" ? "新增限 OWNER / MANAGER" : "讀取限 OWNER / MANAGER / ACCOUNTANT"}）。` +
          (action === "list" ? NOT_SHOWN : "未寫入任何支出。"),
        code: "FINANCE_EXPENSE_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }
  if (role !== "OWNER" && !identity.membership.locationIds.includes(locationId)) {
    return Response.json(
      {
        error:
          `支出${verb}失敗：目前帳號沒有這個門市的權限。` +
          (action === "list" ? NOT_SHOWN : "未寫入任何支出。"),
        code: "FINANCE_EXPENSE_LOCATION_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }
  if (action === "create" && !isExpenseRemoteWritePilotEnabled()) {
    return Response.json(
      {
        error:
          "支出新增失敗：支出新增開關未開啟。需在 Vercel Production 設定 " +
          "BEAUTY_OS_EXPENSE_REMOTE_WRITE_PILOT=1（且 BEAUTY_OS_FINANCE_REMOTE_READ_PILOT=1）" +
          "並重新部署後才會開放。未寫入任何支出。",
        code: "FINANCE_EXPENSE_WRITE_PILOT_OFF",
      },
      { status: 403, headers },
    );
  }

  let createInput: ReturnType<typeof parseFinanceExpenseCreateInput> | null = null;
  let createdByStaffId = "";
  if (action === "create") {
    try {
      createInput = parseFinanceExpenseCreateInput(body.expense);
      createdByStaffId = identity.membership.userId.trim();
      assertOperationalStaffId(createdByStaffId);
      if (!createdByStaffId) throw new Error("登入帳號沒有 operational staff id");
    } catch (error) {
      return Response.json(
        {
          error: `支出新增失敗：${error instanceof Error ? error.message : "支出內容不正確"}。未寫入任何支出。`,
          code: "FINANCE_EXPENSE_BAD_REQUEST",
        },
        { status: 400, headers },
      );
    }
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
          `支出${verb}失敗：Finance 資料庫連線尚未設定完整（${missing}）。` +
          "請在 Vercel Production 設定 BEAUTY_OS_SUPABASE_URL（指向 Finance 專案）與 " +
          "BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY 後重新部署；不要把金鑰貼到聊天。" +
          (action === "list" ? NOT_SHOWN : "未寫入任何支出。"),
        code: "FINANCE_DB_CONFIG_MISSING",
      },
      { status: 503, headers },
    );
  }
  if (config.keyRole === "anon" || config.keyRole === "authenticated") {
    return Response.json(
      {
        error:
          `支出${verb}失敗：Vercel 的 BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY 目前放的是 ${config.keyRole} 金鑰，` +
          "不是 Finance 專案的 service_role（或 sb_secret_）金鑰，所以 Finance 會回 42501。" +
          "請在 Vercel 改放 Finance 專案的 service_role 金鑰後重新部署；不要把金鑰貼到聊天。" +
          (action === "list" ? NOT_SHOWN : "未寫入任何支出。"),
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
          error:
            `支出${verb}失敗：這個門市不屬於目前組織，或帳號沒有這個門市的權限。` +
            (action === "list" ? NOT_SHOWN : "未寫入任何支出。"),
          code: "FINANCE_EXPENSE_LOCATION_FORBIDDEN",
        },
        { status: 403, headers },
      );
    }
    const dbScope = {
      organizationDbId: scope.organizationId,
      locationDbId: location.id,
      organizationId,
      locationId,
    };
    if (action === "list") {
      const result = await listFinanceExpenses(finance, dbScope);
      return Response.json(result, { headers });
    }
    const expense = await createFinanceExpense(
      finance,
      { ...dbScope, createdByStaffId },
      createInput!,
    );
    return Response.json({ expense }, { headers });
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    const detail = error instanceof Error ? error.message : "";
    console.error("[staff-finance-expenses]", code || detail);
    const hint =
      code === "42501"
        ? "登入角色與門市已在伺服器驗證通過，這是 Finance 端權限：多半是 Finance 尚未執行「支出表放行 service_role」SQL，或 Vercel 的 BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY 不是 Finance 的 service_role 金鑰。"
        : code === "PGRST205" || code === "42P01"
          ? "Finance 專案找不到 public.expenses 表，請確認支出表 SQL 是在 Finance（bfzquejrtgqzzarhkiya）執行、不是 Booking。"
          : "";
    return Response.json(
      {
        error:
          `支出${verb}失敗：Finance 資料庫錯誤${code ? `（錯誤代碼 ${code}）` : ""}` +
          `${detail ? ` ${detail}` : ""}。${hint}` +
          (action === "list" ? NOT_SHOWN : "未寫入任何支出。"),
        code: code || "FINANCE_EXPENSE_FAILED",
      },
      { status: 503, headers },
    );
  }
}

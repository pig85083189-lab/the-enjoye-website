import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { assertOperationalStaffId } from "@/lib/staff-auth/staff-id";
import {
  createBeautyOsFinanceClient,
  getBeautyOsFinanceConfigStatus,
} from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import {
  FINANCE_SETTINGS_READERS,
  FINANCE_SETTINGS_SQL_FILE,
  FINANCE_SETTINGS_WRITERS,
  FinanceSettingsError,
  isFinanceSettingsAction,
  parseCloseMonthInput,
  parsePeriodMonth,
  parsePostRecurringInput,
  parseReopenMonthInput,
  parseSaveBudgetInput,
  parseSaveCategoryInput,
  parseSaveCostInput,
  parseSaveRecurringInput,
  parseSaveSettingsInput,
  parseSaveTargetInput,
  parseSkipRecurringInput,
  type FinanceSettingsAction,
} from "@/lib/finance/smart-settings";
import {
  closeFinanceMonth,
  listFinanceSettings,
  postFinanceRecurring,
  reopenFinanceMonth,
  saveFinanceBudget,
  saveFinanceCategory,
  saveFinanceCostVersion,
  saveFinanceRecurring,
  saveFinanceSettings,
  saveFinanceTarget,
  skipFinanceRecurring,
  type FinanceSettingsScope,
} from "@/lib/finance/smart-settings-server";

const headers = { "Cache-Control": "private, no-store" };

/**
 * Finance smart-center settings (targets / budgets / recurring expenses /
 * cost versions / categories / month close). Tables live in the Finance
 * Supabase project (bfzquejrtgqzzarhkiya) while the browser client is on
 * Booking/auth, so this route validates membership on the server — read
 * OWNER/MANAGER/ACCOUNTANT, write OWNER/MANAGER, non-OWNER limited to
 * their locations, organization-shared rows OWNER-only — then uses the
 * Finance service_role client with validated uuids. The actor staff id
 * always comes from the membership, never the body. If the finance_*
 * tables do not exist yet, list returns availability:"unavailable" (no
 * fake zeros) and writes fail closed with the SQL file to run. No delete.
 *
 * Body: { action, organizationId, locationId, payload?, periodMonth? }
 * Payload fields may also be sent at the top level or under an
 * action-named key (target/budget/recurring/category/settings/cost).
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "財務設定處理失敗：請檢查組織與門市", code: "FINANCE_SETTINGS_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const action = isFinanceSettingsAction(body.action) ? body.action : null;
  const organizationId = typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const locationId = typeof body.locationId === "string" ? body.locationId.trim() : "";
  if (!action || !organizationId || organizationId.length > 100 || !locationId || locationId.length > 100) {
    return Response.json(
      { error: "財務設定處理失敗：請選擇組織與門市", code: "FINANCE_SETTINGS_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const isWrite = action !== "list";
  const payload = extractPayload(body, action);

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  const role = identity.status === "ok" ? identity.membership.role.trim().toUpperCase() : null;
  const allowed = isWrite ? FINANCE_SETTINGS_WRITERS : FINANCE_SETTINGS_READERS;
  if (identity.status !== "ok" || !identity.membership.isActive || !role || !allowed.has(role)) {
    return Response.json(
      {
        error:
          `財務設定${isWrite ? "寫入" : "讀取"}失敗：目前登入角色不符合權限` +
          `（${isWrite ? "寫入限 OWNER / MANAGER" : "讀取限 OWNER / MANAGER / ACCOUNTANT"}）。` +
          (isWrite ? "未寫入任何資料。" : "目前不顯示設定金額（不是 NT$0）。"),
        code: "FINANCE_SETTINGS_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }
  if (role !== "OWNER" && !identity.membership.locationIds.includes(locationId)) {
    return Response.json(
      {
        error:
          "財務設定處理失敗：目前帳號沒有這個門市的權限。" +
          (isWrite ? "未寫入任何資料。" : "目前不顯示設定金額（不是 NT$0）。"),
        code: "FINANCE_SETTINGS_LOCATION_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }

  let actorStaffId = "";
  if (isWrite) {
    try {
      actorStaffId = identity.membership.userId.trim();
      assertOperationalStaffId(actorStaffId);
      if (!actorStaffId) throw new Error("登入帳號沒有 operational staff id");
    } catch (error) {
      return Response.json(
        {
          error: `財務設定寫入失敗：${error instanceof Error ? error.message : "登入身分不正確"}。未寫入任何資料。`,
          code: "FINANCE_SETTINGS_BAD_REQUEST",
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
    return unavailableResponse(
      action,
      `Finance 資料庫連線尚未設定完整（${missing}）。請在 Vercel Production 設定 ` +
        "BEAUTY_OS_SUPABASE_URL（指向 Finance 專案）與 BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY " +
        "後重新部署；不要把金鑰貼到聊天。",
      "FINANCE_DB_CONFIG_MISSING",
    );
  }
  if (config.keyRole === "anon" || config.keyRole === "authenticated") {
    return unavailableResponse(
      action,
      `Vercel 的 BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY 目前放的是 ${config.keyRole} 金鑰，` +
        "不是 Finance 專案的 service_role（或 sb_secret_）金鑰，所以 Finance 會回 42501。" +
        "請在 Vercel 改放 Finance 專案的 service_role 金鑰後重新部署；不要把金鑰貼到聊天。",
      "FINANCE_DB_KEY_ROLE",
    );
  }

  try {
    const scope = await resolveHistoryScope(finance, organizationId, identity.membership.locationIds);
    const location = scope.locations.find((row) => row.app_id === locationId);
    if (!location) {
      return Response.json(
        {
          error:
            "財務設定處理失敗：這個門市不屬於目前組織，或帳號沒有這個門市的權限。" +
            (isWrite ? "未寫入任何資料。" : "目前不顯示設定金額（不是 NT$0）。"),
          code: "FINANCE_SETTINGS_LOCATION_FORBIDDEN",
        },
        { status: 403, headers },
      );
    }
    const dbScope: FinanceSettingsScope = {
      organizationDbId: scope.organizationId,
      locationDbId: location.id,
      organizationId,
      locationId,
      role,
      actorStaffId,
    };
    const result = await dispatch(finance, dbScope, action, payload, body);
    return Response.json({ availability: "ready", action, ...result }, { headers });
  } catch (error) {
    if (error instanceof FinanceSettingsError) {
      if (error.code === "FINANCE_SETTINGS_TABLES_MISSING") {
        return unavailableResponse(action, error.message, error.code);
      }
      return Response.json(
        {
          error: `財務設定處理失敗：${error.message}${isWrite ? "。未寫入任何資料（若已入帳/封存成功不會重複執行，請重新讀取確認）" : ""}`,
          code: error.code,
        },
        { status: error.status, headers },
      );
    }
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    const detail = error instanceof Error ? error.message : "";
    console.error("[staff-finance-settings]", action, code || detail);
    const hint =
      code === "42501"
        ? "登入角色與門市已在伺服器驗證通過，這是 Finance 端權限：請確認設定 SQL 已在 Finance 執行，且 Vercel 的 BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY 是 Finance 的 service_role 金鑰。"
        : "";
    return Response.json(
      {
        error:
          `財務設定處理失敗：Finance 資料庫錯誤${code ? `（錯誤代碼 ${code}）` : ""}` +
          `${detail ? ` ${detail}` : ""}。${hint}` +
          (isWrite ? "未確認寫入結果，請重新讀取確認，不要重複送出。" : "目前不顯示設定金額（不是 NT$0）。"),
        code: code || "FINANCE_SETTINGS_FAILED",
      },
      { status: 503, headers },
    );
  }
}

function unavailableResponse(action: FinanceSettingsAction, message: string, code: string) {
  // list: 200 with availability unavailable so the UI can show "run the SQL"
  // instead of zeros. Writes fail closed with 503.
  return Response.json(
    {
      availability: "unavailable",
      action,
      message,
      error: message,
      code,
      sqlFile: FINANCE_SETTINGS_SQL_FILE,
    },
    { status: action === "list" ? 200 : 503, headers },
  );
}

const PAYLOAD_KEYS: Partial<Record<FinanceSettingsAction, string>> = {
  saveTarget: "target",
  saveBudget: "budget",
  saveRecurring: "recurring",
  postRecurring: "posting",
  skipRecurring: "posting",
  saveCost: "cost",
  saveCategory: "category",
  saveSettings: "settings",
  closeMonth: "close",
  reopenMonth: "close",
};

function extractPayload(
  body: Record<string, unknown>,
  action: FinanceSettingsAction,
): Record<string, unknown> {
  const nested =
    body.payload ?? body.data ?? (PAYLOAD_KEYS[action] ? body[PAYLOAD_KEYS[action]!] : undefined);
  const base =
    nested && typeof nested === "object" && !Array.isArray(nested)
      ? { ...(nested as Record<string, unknown>) }
      : { ...body };
  // Top-level convenience fields fill gaps in a nested payload.
  for (const key of ["id", "idempotencyKey", "rowVersion", "periodMonth", "scope"]) {
    if (base[key] == null && body[key] != null) base[key] = body[key];
  }
  delete base.action;
  delete base.organizationId;
  delete base.locationId;
  return base;
}

async function dispatch(
  finance: NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>,
  scope: FinanceSettingsScope,
  action: FinanceSettingsAction,
  payload: Record<string, unknown>,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  switch (action) {
    case "list": {
      const rawPeriod = body.periodMonth ?? payload.periodMonth;
      const periodMonth =
        rawPeriod == null || rawPeriod === "" ? null : parsePeriodMonth(rawPeriod);
      return listFinanceSettings(finance, scope, { periodMonth });
    }
    case "saveSettings":
      return saveFinanceSettings(finance, scope, parseSaveSettingsInput(payload));
    case "saveCategory":
      return saveFinanceCategory(finance, scope, parseSaveCategoryInput(payload));
    case "saveTarget":
      return saveFinanceTarget(finance, scope, parseSaveTargetInput(payload));
    case "saveBudget":
      return saveFinanceBudget(finance, scope, parseSaveBudgetInput(payload));
    case "saveRecurring":
      return saveFinanceRecurring(finance, scope, parseSaveRecurringInput(payload));
    case "postRecurring":
      return postFinanceRecurring(finance, scope, parsePostRecurringInput(payload));
    case "skipRecurring":
      return skipFinanceRecurring(finance, scope, parseSkipRecurringInput(payload));
    case "saveCost":
      return saveFinanceCostVersion(finance, scope, parseSaveCostInput(payload));
    case "closeMonth":
      return closeFinanceMonth(finance, scope, parseCloseMonthInput(payload));
    case "reopenMonth":
      return reopenFinanceMonth(finance, scope, parseReopenMonthInput(payload));
  }
}

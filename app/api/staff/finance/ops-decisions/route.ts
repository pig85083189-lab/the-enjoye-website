import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { assertOperationalStaffId } from "@/lib/staff-auth/staff-id";
import {
  createBeautyOsFinanceClient,
  getBeautyOsFinanceConfigStatus,
} from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import {
  OPS_DECISIONS_SQL_FILE,
  parseSaveDecisionInput,
  unavailableDecisions,
} from "@/lib/finance/ops-decisions";
import {
  listOpsDecisions,
  saveOpsDecision,
  type OpsDecisionsScope,
} from "@/lib/finance/ops-decisions-server";

const headers = { "Cache-Control": "private, no-store" };
const READERS = new Set(["OWNER", "MANAGER", "ACCOUNTANT"]);
const WRITERS = new Set(["OWNER", "MANAGER"]);

/**
 * POST /api/staff/finance/ops-decisions
 * Body: { action: "list" | "save", organizationId, locationId, decision? }
 *
 * 營運報表 2.0 決策追蹤. Tables live in the Finance project; membership,
 * role (read OWNER/MANAGER/ACCOUNTANT, write OWNER/MANAGER) and location
 * scope are validated on the server before the Finance service_role
 * client is used. Actor staff id always comes from the membership.
 * Until Jun runs OPS_DECISIONS_SQL_FILE in Finance, list/save fail closed
 * with availability:"unavailable" + needsSql (no fake rows, no writes).
 * Export of report data stays client-side from already-authorized reads;
 * this route is the only new write surface and never touches transactions,
 * balances or ledgers.
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "決策追蹤處理失敗：請檢查組織與門市", code: "OPS_DECISION_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const action = body.action === "save" ? "save" : body.action === "list" ? "list" : null;
  const organizationId = typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const locationId = typeof body.locationId === "string" ? body.locationId.trim() : "";
  if (!action || !organizationId || organizationId.length > 100 || !locationId || locationId.length > 100) {
    return Response.json(
      { error: "決策追蹤處理失敗：請選擇組織與門市", code: "OPS_DECISION_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const isWrite = action === "save";

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  const role = identity.status === "ok" ? identity.membership.role.trim().toUpperCase() : null;
  const allowed = isWrite ? WRITERS : READERS;
  if (identity.status !== "ok" || !identity.membership.isActive || !role || !allowed.has(role)) {
    return Response.json(
      {
        error:
          `決策追蹤${isWrite ? "寫入" : "讀取"}失敗：目前登入角色不符合權限` +
          `（${isWrite ? "寫入限 OWNER / MANAGER" : "讀取限 OWNER / MANAGER / ACCOUNTANT"}）。` +
          (isWrite ? "未寫入任何資料。" : "目前不顯示決策資料。"),
        code: "OPS_DECISION_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }
  if (role !== "OWNER" && !identity.membership.locationIds.includes(locationId)) {
    return Response.json(
      {
        error: "決策追蹤處理失敗：目前帳號沒有這個門市的權限。" + (isWrite ? "未寫入任何資料。" : ""),
        code: "OPS_DECISION_LOCATION_FORBIDDEN",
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
          error: `決策追蹤寫入失敗：${error instanceof Error ? error.message : "登入身分不正確"}。未寫入任何資料。`,
          code: "OPS_DECISION_BAD_REQUEST",
        },
        { status: 400, headers },
      );
    }
  }

  const config = getBeautyOsFinanceConfigStatus();
  const finance = createBeautyOsFinanceClient();
  if (!finance || !config.configured || config.keyRole === "anon" || config.keyRole === "authenticated") {
    return Response.json(
      unavailableDecisions(
        "決策追蹤尚未啟用：Finance 資料庫連線尚未設定完整（需 BEAUTY_OS_SUPABASE_URL 指向 Finance 專案與 service_role 金鑰，設定後重新部署；不要把金鑰貼到聊天）。目前不顯示假資料，也不會寫入。",
      ),
      { headers },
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
          error: "決策追蹤處理失敗：這個門市不屬於目前組織，或帳號沒有這個門市的權限。" + (isWrite ? "未寫入任何資料。" : ""),
          code: "OPS_DECISION_LOCATION_FORBIDDEN",
        },
        { status: 403, headers },
      );
    }
    const dbScope: OpsDecisionsScope = {
      organizationDbId: scope.organizationId,
      locationDbId: location.id,
      actorStaffId,
    };
    if (!isWrite) {
      return Response.json(await listOpsDecisions(finance, dbScope), { headers });
    }
    let input;
    try {
      input = parseSaveDecisionInput(body.decision ?? body.payload ?? body);
    } catch (error) {
      return Response.json(
        {
          error: `決策追蹤寫入失敗：${error instanceof Error ? error.message : "欄位不正確"}。未寫入任何資料。`,
          code: "OPS_DECISION_BAD_REQUEST",
        },
        { status: 400, headers },
      );
    }
    const result = await saveOpsDecision(finance, dbScope, input);
    return Response.json(result, { headers });
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    const status =
      error && typeof error === "object" && "status" in error
        ? Number((error as { status?: unknown }).status ?? 503)
        : 503;
    console.error("[staff-finance-ops-decisions]", action, code || (error instanceof Error ? error.message : ""));
    return Response.json(
      {
        error:
          `決策追蹤處理失敗：${error instanceof Error ? error.message : "Finance 資料庫錯誤"}` +
          `${code ? `（錯誤代碼 ${code}）` : ""}` +
          (code === "42501"
            ? ` 請確認 ${OPS_DECISIONS_SQL_FILE} 已在 Finance 執行，且 service_role 已放行。`
            : ""),
        code: code || "OPS_DECISION_FAILED",
      },
      { status: status >= 400 && status < 600 ? status : 503, headers },
    );
  }
}

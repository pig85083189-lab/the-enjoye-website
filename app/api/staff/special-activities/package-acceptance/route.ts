import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { idPattern } from "@/lib/special-activities/qualification";

const response = (data: object, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

async function authorize() {
  const member = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (member.status !== "ok" || !member.membership.isActive || !["OWNER", "MANAGER"].includes(member.membership.role)) {
    return response({ error: "僅主管可操作此測試。" }, 403);
  }
  const db = createBeautyOsFinanceClient();
  if (!db) return response({ error: "測試帳本暫時無法連線。" }, 503);
  return { db, actor: member.membership.id };
}

export async function GET() {
  const scope = await authorize();
  if (scope instanceof Response) return scope;
  const { data, error } = await scope.db.rpc("course_bag_package_acceptance_read", { p_customer: null });
  if (error) return response({ error: "暫時無法讀取測試帳本。" }, 503);
  return data ? response(data) : response({ error: "指定會員測試資格目前無效。" }, 404);
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return response({ error: "無法驗證請求來源。" }, 403);
  const scope = await authorize();
  if (scope instanceof Response) return scope;
  const invalid = () => response({ error: "測試交易資料無效。", rejected: true }, 400);

  const raw = await request.text();
  if (raw.length > 1024) return invalid();
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalid();
    body = parsed as Record<string, unknown>;
  } catch { return invalid(); }

  const { requestId, kind, sessions, packageId } = body;
  if (Object.keys(body).some(key => !["requestId", "kind", "sessions", "packageId"].includes(key)) ||
      typeof requestId !== "string" || !idPattern.test(requestId) ||
      typeof sessions !== "number" || !Number.isInteger(sessions) || sessions < 1 || sessions > 20 ||
      !((kind === "buy" && packageId === null) ||
        (kind === "use" && sessions === 1 && typeof packageId === "string" && idPattern.test(packageId)))) {
    return invalid();
  }

  const { data, error } = await scope.db.rpc("course_bag_package_acceptance_apply", {
    p_request: requestId, p_actor: scope.actor, p_kind: kind, p_sessions: sessions, p_package: packageId,
  });
  if (error) {
    const reasons: Record<string, string> = {
      acceptance_unavailable: "指定會員測試資格目前無效。",
      acceptance_invalid: "測試交易資料無效。",
      acceptance_quota_exceeded: "無法購買。累計上限為 20 堂。",
      acceptance_package_unavailable: "這份測試套票無可扣堂數。",
    };
    if (error.code === "P0001" && Object.hasOwn(reasons, error.message)) {
      return response({ error: reasons[error.message], rejected: true }, 409);
    }
    if (error.code === "P0001" && error.message === "acceptance_request_conflict") {
      return response({ error: "此交易編號已有不同紀錄，請重新登入原操作帳號後查核。" }, 409);
    }
    return response({ error: "測試交易結果待確認，請以原編號重送。" }, 503);
  }
  return response(data);
}

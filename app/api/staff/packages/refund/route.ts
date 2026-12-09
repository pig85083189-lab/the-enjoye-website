import { getAuthenticatedStaffMembership, getServerStaffAuthUser } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

const reply = (payload: object, status = 200) => Response.json(payload, {
  status, headers: { "Cache-Control": "private, no-store" },
});
const errors: Record<string, [number, string]> = {
  package_refund_forbidden: [403, "沒有此分店的套票退款權限"],
  package_refund_not_found: [404, "找不到可用此流程處理的正式套票交易"],
  package_refund_requires_review: [409, "本套票有使用紀錄、待確認扣堂或尚未申請退款，請核對後交由主管審查"],
  package_refund_draft_requires_review: [409, "付款結果尚待確認，請先核對收款紀錄"],
  package_refund_evidence_required: [400, "請為每筆非儲值金款項填入實際退款證明編號"],
  package_refund_evidence_conflict: [409, "退款已入帳，重送資料須與原證明一致"],
};

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "無效請求來源" }, 403);
  if (process.env.BEAUTY_OS_PACKAGE_FINANCE_BRIDGE_ENABLED !== "1") return reply({ error: "正式套票交易尚未開放" }, 503);

  let body: Record<string, unknown>;
  try {
    const input: unknown = await request.json();
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
    body = input as Record<string, unknown>;
  } catch { return reply({ error: "資料格式不正確" }, 400); }
  const { organizationId, target, action, reason, evidence } = body;
  if (typeof organizationId !== "string" || !organizationId || organizationId.length > 100 ||
      typeof target !== "string" || !target.trim() || target.length > 128 ||
      typeof action !== "string" || !["lookup","request","record_proof","complete","cancel_draft"].includes(action) ||
      (["request","cancel_draft"].includes(action) && (typeof reason !== "string" || !reason.trim() || reason.length > 500)) ||
      (action === "complete" && body.confirmed !== true) ||
      (["record_proof","complete"].includes(action) && (!evidence || typeof evidence !== "object" || Array.isArray(evidence) ||
        Object.keys(evidence).length > 5 || Object.entries(evidence).some(([key,value]) =>
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key) || typeof value !== "string" || value.trim().length < 6 || value.length > 200)))) {
    return reply({ error: "請核對套票交易、退款原因及證明編號" }, 400);
  }

  const authorization = await getAuthenticatedStaffMembership({ organizationId });
  if (authorization.status !== "ok" || !authorization.membership.isActive ||
      !["OWNER","MANAGER"].includes(authorization.membership.role)) return reply({ error: "需要主管權限" }, 403);
  const actor = await getServerStaffAuthUser();
  if (!actor) return reply({ error: "需要員工登入" }, 401);
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "正式交易資料庫暫時無法使用" }, 503);
  const org = await db.from("organizations").select("id").eq("app_id",organizationId).maybeSingle();
  if (org.error || !org.data) return reply({ error: "無法確認組織" }, 409);
  const proofs = ["record_proof","complete"].includes(action)
    ? Object.fromEntries(Object.entries(evidence as Record<string,string>).map(([id, reference]) => [id, reference.trim()]))
    : null;
  const result = await db.rpc("finance_package_purchase_refund", {
    p_org: org.data.id, p_actor: actor.id, p_target: target.trim(), p_action: action,
    p_reason: reason ?? null, p_evidence: action === "cancel_draft" ? { confirmedUnpaid: body.confirmedUnpaid === true }
      : proofs,
    p_locations: authorization.membership.locationIds,
  });
  if (result.error) {
    if (result.error.code === "23505") return reply({ error: "退款證明已用於其他款項，請先對帳" }, 409);
    const [status, error] = errors[result.error.message] ?? [409,"交易狀態待確認，請以原收據或結帳識別碼重新查詢"];
    return reply({ error },status);
  }
  return reply(result.data);
}

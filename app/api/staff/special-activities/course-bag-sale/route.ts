import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { idPattern } from "@/lib/special-activities/qualification";

const reply = (data: object, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

async function scope() {
  const auth = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (auth.status !== "ok" || !auth.membership.isActive || !["OWNER", "MANAGER"].includes(auth.membership.role))
    return reply({ error: "無販售管理權限" }, 403);
  const db = createBeautyOsFinanceClient();
  return db ? { db, actor: auth.membership.id } : reply({ error: "無法連線財務庫" }, 503);
}

export async function GET() {
  const access = await scope();
  if (access instanceof Response) return access;
  const { data, error } = await access.db.rpc("course_bag_sale_status");
  return error || !data ? reply({ error: "無法確認販售狀態" }, 503) : reply(data);
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "來源驗證失敗" }, 403);
  const access = await scope();
  if (access instanceof Response) return access;
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 1024) return reply({ error: "資料過大" }, 400);
    body = JSON.parse(raw);
  } catch { return reply({ error: "資料格式錯誤" }, 400); }
  if (typeof body?.open !== "boolean" || (body.revision !== null &&
      (typeof body.revision !== "string" || !idPattern.test(body.revision)))) return reply({ error: "販售狀態格式錯誤" }, 400);
  const current = await access.db.rpc("course_bag_sale_status");
  if (current.error || !current.data?.releaseId) return reply({ error: "無法確認正式版本" }, 409);
  const { data, error } = await access.db.rpc("course_bag_set_sale", {
    p_open: body.open, p_release: current.data.releaseId, p_revision: body.revision, p_actor: access.actor,
  });
  return error ? reply({ error: error.message === "sale_stale"
    ? "販售狀態已變更，請重新讀取。" : "狀態切換未完成，請核對正式版本與獎池。" }, 409) : reply(data);
}

import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

export const dynamic = "force-dynamic";
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const reply = (data: object, status = 200) => NextResponse.json(data, {
  status, headers: { "Cache-Control": "private, no-store" },
});
async function manager() {
  const staff = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  return staff.status === "ok" && staff.membership.isActive &&
    ["OWNER", "MANAGER"].includes(staff.membership.role) ? staff.membership : null;
}

export async function GET(request: Request) {
  if (!await manager()) return reply({ error: "無操作權限" }, 403);
  const params = new URL(request.url).searchParams;
  const activity = params.get("activity");
  const member = params.get("member") || null;
  const page = Number(params.get("page") ?? 0);
  if (!activity || !uuid.test(activity) || (member && !uuid.test(member)) ||
      !Number.isInteger(page) || page < 0 || page > 1000) return reply({ error: "查詢條件無效" }, 400);
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const result = await db.rpc("special_activity_prize_records", {
    p_org: org, p_activity: activity, p_member: member, p_offset: page * 25,
  });
  if (result.error) return reply({ error: "無法讀取得獎紀錄" }, 503);
  const rows = result.data ?? [];
  const count = await db.rpc("special_activity_award_details", { p_org: org, p_activity: activity, p_member: member });
  if (count.error) return reply({ error: "無法讀取核銷次數" }, 503);
  const snapshots = new Map<string, { award_snapshot: { type: string; uses: number }; uses_used: number }>(
    (count.data ?? []).map((record: { id: string }) => [record.id, record]));
  return reply({ rows: rows.slice(0, 25).map((row: { id: string }) => {
    const snapshot = snapshots.get(row.id);
    return snapshot ? { ...row, award_type: snapshot.award_snapshot.type,
      uses_allowed: snapshot.award_snapshot.uses, uses_used: snapshot.uses_used } : row;
  }), hasMore: rows.length > 25 });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "來源驗證失敗" }, 403);
  const staff = await manager();
  if (!staff) return reply({ error: "無操作權限" }, 403);
  const raw = await request.text();
  if (raw.length > 4096) return reply({ error: "資料過多" }, 413);
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return reply({ error: "格式錯誤" }, 400); }
  if (!payload || typeof payload !== "object") return reply({ error: "格式錯誤" }, 400);
  const { id, reason, requestId, expectedUses } = payload as Record<string, unknown>;
  if (typeof id !== "string" || !uuid.test(id) || typeof reason !== "string" ||
      reason.trim().length < 1 || reason.trim().length > 500) return reply({ error: "請填寫核銷原因" }, 400);
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  if (requestId !== undefined && (typeof requestId !== "string" || !uuid.test(requestId) ||
      typeof expectedUses !== "number" || !Number.isInteger(expectedUses) || expectedUses < 0 || expectedUses >= 100)) {
    return reply({ error: "核銷請求無效" }, 400);
  }
  const args = { p_org: org, p_draw: id, p_actor: staff.id, p_reason: reason.trim() };
  const result = requestId === undefined ? await db.rpc("special_activity_redeem_manual_review", args)
    : await db.rpc("special_activity_claim_pickup", { ...args, p_request: requestId, p_expected_uses: expectedUses });
  if (result.error) return reply({ error: "核銷結果無法確認，請重新查詢" }, 503);
  return result.data === true ? reply({ ok: true }) : reply({ error: "此獎品已核銷或不符合核銷條件" }, 409);
}

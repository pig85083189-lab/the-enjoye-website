import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

export const dynamic = "force-dynamic";
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const headers = { "Cache-Control": "private, no-store" };
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers });

export async function GET(request: Request) {
  const staff = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (staff.status !== "ok" || !staff.membership.isActive || !["OWNER", "MANAGER"].includes(staff.membership.role)) {
    return reply({ error: "無操作權限" }, 403);
  }
  const id = new URL(request.url).searchParams.get("activity");
  if (!id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    return reply({ error: "請選擇活動" }, 400);
  }
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "資料庫無法使用" }, 503);
  const result = await db.rpc("special_activity_operations_summary", { p_org: org, p_activity: id });
  if (result.error) return reply({ error: "無法取得活動統計" }, 503);
  if (!result.data) return reply({ error: "找不到活動" }, 404);
  const [checkout,history] = await Promise.all([
    db.rpc("special_activity_checkout_summary", {p_org:org,p_activity:id}),
    db.rpc("special_activity_grant_history", {p_org:org,p_activity:id}),
  ]);
  if (history.error) return reply({error:"無法取得資格核發紀錄"},503);
  return reply({ summary: result.data, checkout:checkout.error ? null : checkout.data,history:history.data });
}

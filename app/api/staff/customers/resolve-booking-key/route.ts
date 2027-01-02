import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

export const dynamic = "force-dynamic";

const reply = (data: object, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READ_ROLES = ["OWNER", "MANAGER", "RECEPTIONIST", "STAFF", "ACCOUNTANT"];

/**
 * 客人資料頁預約／療程分頁讀的是 Booking 紀錄，客人編號卻可能是
 * Finance 會員編號（cust-line-*）。這支 API 用主管確認的客人連結
 * （booking_source_customer_links ACTIVE）反查店內／預約來源編號，
 * 讓前端以正確編號重讀。同組織、唯一一筆才回傳，不寫資料。
 */
export async function GET(request: Request) {
  const customerId = new URL(request.url).searchParams.get("customerId")?.trim() ?? "";
  if (!customerId || customerId.length > 120) {
    return reply({ error: "缺少客人編號，無法讀取紀錄。" }, 400);
  }
  const auth = await getAuthenticatedStaffMembership();
  if (auth.status !== "ok" || !auth.membership.isActive || !READ_ROLES.includes(auth.membership.role)) {
    return reply({ error: "沒有權限讀取這位客人的紀錄。" }, 403);
  }
  const db = createBeautyOsFinanceClient();
  if (!db) return reply({ error: "系統連線尚未設定，暫時無法讀取紀錄。" }, 503);

  const orgKey = auth.membership.organizationId;
  let orgId = uuidPattern.test(orgKey) ? orgKey : "";
  if (!orgId) {
    const org = await db.from("organizations").select("id").eq("app_id", orgKey).limit(2);
    if (!org.error && org.data?.length === 1) orgId = String(org.data[0].id);
  }
  if (!orgId) return reply({ error: "找不到店家資料，暫時無法讀取紀錄。" }, 503);

  // 先確認這是 Finance 會員紀錄（app_id 或 uuid 兩種都查，唯一才用）。
  let financeCustomerId = "";
  const byAppId = await db
    .from("customers").select("id")
    .eq("organization_id", orgId).eq("app_id", customerId).limit(2);
  if (!byAppId.error && byAppId.data?.length === 1) financeCustomerId = String(byAppId.data[0].id);
  if (!financeCustomerId && uuidPattern.test(customerId)) {
    const byId = await db
      .from("customers").select("id")
      .eq("organization_id", orgId).eq("id", customerId).limit(2);
    if (!byId.error && byId.data?.length === 1) financeCustomerId = String(byId.data[0].id);
  }
  if (!financeCustomerId) {
    return reply({ bookingCustomerKey: null, message: "這位客人尚未與預約紀錄連結，暫時看不到紀錄。" });
  }

  const link = await db
    .from("booking_source_customer_links")
    .select("source_customer_key")
    .eq("organization_id", orgId)
    .eq("finance_booking_customer_id", financeCustomerId)
    .eq("status", "ACTIVE")
    .limit(2);
  if (link.error || link.data?.length !== 1) {
    return reply({ bookingCustomerKey: null, message: "這位客人尚未與預約紀錄連結，暫時看不到紀錄。請主管在結帳票券區完成客人連結後再試。" });
  }
  return reply({ bookingCustomerKey: String(link.data[0].source_customer_key) });
}

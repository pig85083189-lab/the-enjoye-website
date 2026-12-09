import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { getProductionTransactionHistory, resolveHistoryScope } from "@/lib/commerce/production-transaction-history";

const headers = { "Cache-Control": "private, no-store" };
const readers = new Set(["OWNER","MANAGER","RECEPTIONIST","ACCOUNTANT"]);

export async function GET(request: Request) {
  const organizationId = new URL(request.url).searchParams.get("organizationId")?.trim();
  if (!organizationId || organizationId.length>100) return Response.json({error:"請選擇組織"},{status:400,headers});
  const identity = await getAuthenticatedStaffMembership({organizationId});
  if (identity.status!=="ok" || !identity.membership.isActive || !readers.has(identity.membership.role)) {
    return Response.json({error:"沒有查閱交易紀錄的權限"},{status:403,headers});
  }
  const booking = createServiceRoleClient();
  const finance = createBeautyOsFinanceClient();
  if (!booking || !finance) return Response.json({error:"正式交易資料庫暫時無法使用"},{status:503,headers});
  try {
    const [bookingScope,financeScope] = await Promise.all([
      resolveHistoryScope(booking,organizationId,identity.membership.locationIds),
      resolveHistoryScope(finance,organizationId,identity.membership.locationIds),
    ]);
    return Response.json(await getProductionTransactionHistory(organizationId,bookingScope,financeScope),{headers});
  } catch (error) {
    const code = error && typeof error==="object" && "code" in error ? error.code : "history_read";
    console.error("[staff-transactions]",code);
    return Response.json({error:"正式交易紀錄讀取失敗，請重新載入。"},
      {status:503,headers});
  }
}

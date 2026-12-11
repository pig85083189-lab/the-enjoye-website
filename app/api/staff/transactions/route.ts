import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { getProductionTransactionHistory, resolveHistoryScope } from "@/lib/commerce/production-transaction-history";

import { parseReceiptSearch, readReceiptSearch, readBookingWalletOrigins, readCombinedReceiptSearch, readFinanceEvents } from "@/lib/commerce/receipt-search";

const headers = { "Cache-Control": "private, no-store" };
const readers = new Set(["OWNER","MANAGER","RECEPTIONIST","ACCOUNTANT"]);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId")?.trim();
  if (!organizationId || organizationId.length>100) return Response.json({error:"請選擇組織"},{status:400,headers});
  const identity = await getAuthenticatedStaffMembership({organizationId});
  if (identity.status!=="ok" || !identity.membership.isActive || !readers.has(identity.membership.role)) {
    return Response.json({error:"沒有查閱交易紀錄的權限"},{status:403,headers});
  }
  if (identity.membership.role !== "OWNER" && !identity.membership.locationIds.length) {
    return Response.json({error:"沒有查閱分店交易紀錄的權限"},{status:403,headers});
  }
  const booking = createServiceRoleClient();
  const finance = createBeautyOsFinanceClient();
  if (!booking || !finance) return Response.json({error:"正式交易資料庫暫時無法使用"},{status:503,headers});
  try {
    if (params.get("view") === "receipts") {
      let filters: ReturnType<typeof parseReceiptSearch>;
      try {
        filters = parseReceiptSearch(params);
      } catch {
        return Response.json({ error: "請檢查搜尋條件。" }, {status:400,headers});
      }
      if (filters.source === "all" && !filters.detail) {
        const [bookingScope,financeScope] = await Promise.all([
          resolveHistoryScope(booking,organizationId,identity.membership.locationIds),
          resolveHistoryScope(finance,organizationId,identity.membership.locationIds),
        ]);
        return Response.json(await readCombinedReceiptSearch(bookingScope,financeScope,filters),{headers});
      }
      if (filters.source === "all" && filters.detail &&
          (filters.detailSource === "wallet" || filters.detailSource === "package")) {
        const scope = await resolveHistoryScope(finance,organizationId,identity.membership.locationIds);
        const result=await readFinanceEvents(scope,filters,filters.detailSource);
        return Response.json({...result, locations:scope.locations},{headers});
      }
      const source = filters.source === "all" ? filters.detailSource : filters.source;
      const db = source === "booking" ? booking : finance;
      const scope = await resolveHistoryScope(db, organizationId, identity.membership.locationIds);
      const result = await readReceiptSearch(scope, filters);
      const publicReceipt = ({ app_id, customer_id: _customerId, ...row }: (typeof result.receipts)[number]) => ({
        ...row,
        managementKey: filters.detail ? (source==="finance" ? "finance:"+row.id : app_id ?? row.id) : undefined,
      });
      if (source === "booking" || !result.receipts.length) {
        return Response.json({...result, receipts: result.receipts.map(publicReceipt)}, {headers});
      }
      let proof: Awaited<ReturnType<typeof readBookingWalletOrigins>> | null = null;
      try {
        const bookingScope = await resolveHistoryScope(booking, organizationId, identity.membership.locationIds);
        proof = await readBookingWalletOrigins(scope, bookingScope, result.receipts);
      } catch {
        // A receipt still needs to be visible when the other database is unavailable.
        console.error("[staff-transactions] wallet_evidence_unavailable");
      }
      const receipt = filters.detail ? result.receipts[0] : undefined;
      let refunds: unknown[] | undefined;
      let refundUnavailable=false;
      if (receipt && ["OWNER","MANAGER"].includes(identity.membership.role)) {
        const lookup=await finance.rpc("staff_transaction_refunds",{
          p_org:scope.organizationId,p_actor:identity.membership.userId,p_role:identity.membership.role,
          p_locations:identity.membership.locationIds,p_receipt:receipt.id,p_member:receipt.customer_id,
        });
        if (!lookup.error && Array.isArray(lookup.data)) refunds=lookup.data;
        else refundUnavailable=true;
      }
      return Response.json({
        ...result,
        refunds,
        refundUnavailable,
        evidenceUnavailable: proof === null,
        receipts: result.receipts.map(row=>({
          ...publicReceipt(row),
          bookingWalletOrigin: proof?.origins.get(row.id),
          bookingWalletPending: proof?.evidence.has(row.id) && !proof.origins.has(row.id),
        })),
      }, {headers});
    }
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





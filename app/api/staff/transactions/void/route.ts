import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import {
  evaluateTransactionVoid,
  parseTransactionVoidTarget,
} from "@/lib/commerce/transaction-void";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };

function fail(status: number, error: string, code: string) {
  return Response.json({ error, code }, { status, headers });
}

type VoidReceiptRow = {
  id: string;
  app_id: string | null;
  location_id: string;
  transaction_number: string;
  status: string;
  total_minor: number;
  discount_total_minor: number;
  package_redemption: unknown;
  items: { type: string }[] | null;
  payments: { method: string; amount_minor: number }[] | null;
};

/**
 * Void one completed receipt from the transaction workspace detail panel.
 *
 * OWNER/MANAGER only, scoped to the actor's locations (OWNER: all).
 * Plain external-payment receipts only — evaluateTransactionVoid is
 * fail-closed for package/stored-value/discount effects so a status flip
 * never orphans a balance, session or ticket. Finance product receipts go
 * through the existing void_standalone_product_checkout RPC; Booking
 * therapy receipts update the Booking transactions row the workspace
 * already reads (status/voided_at/void_reason/voided_by), so the list,
 * summary, settled-appointment check and customer confirmation all see
 * the void on next read. External money (cash/card) is handled by the
 * store outside the system, as the confirm copy states.
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "請重新操作一次", "TX_VOID_BAD_REQUEST");
  }
  const organizationId =
    typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const transactionId =
    typeof body.transactionId === "string" ? body.transactionId.trim() : "";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!organizationId || organizationId.length > 100 || !transactionId || transactionId.length > 200) {
    return fail(400, "請重新操作一次", "TX_VOID_BAD_REQUEST");
  }
  if (!reason || reason.length > 500) {
    return fail(400, "請填作廢原因", "TX_VOID_REASON_REQUIRED");
  }
  const target = parseTransactionVoidTarget(transactionId);
  if (!target) {
    return fail(409, "這是帳務紀錄，不能直接作廢，請作廢原交易", "TX_VOID_LEDGER_ONLY");
  }

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  const role =
    identity.status === "ok" ? identity.membership.role.trim().toUpperCase() : null;
  if (
    identity.status !== "ok" ||
    !identity.membership.isActive ||
    (role !== "OWNER" && role !== "MANAGER")
  ) {
    return fail(403, "只有店主／店長可以作廢交易", "TX_VOID_ROLE_NOT_ALLOWED");
  }
  if (role !== "OWNER" && !identity.membership.locationIds.length) {
    return fail(403, "員工帳號尚未設定門市，請管理員在員工設定補上門市", "TX_VOID_NO_LOCATION");
  }

  const db =
    target.source === "finance"
      ? createBeautyOsFinanceClient()
      : createServiceRoleClient();
  if (!db) {
    return fail(503, "正式交易資料庫暫時無法使用，請稍後再試", "TX_VOID_DB_UNAVAILABLE");
  }

  try {
    const scope = await resolveHistoryScope(
      db,
      organizationId,
      identity.membership.locationIds,
    );
    if (!scope.locations.length) {
      return fail(403, "沒有這間門市的交易權限", "TX_VOID_NO_LOCATION");
    }
    const uuidPattern =
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    let query = db
      .from("transactions")
      .select(
        "id,app_id,location_id,transaction_number,status,total_minor,discount_total_minor,package_redemption," +
          "items:transaction_items(type),payments:transaction_payments(method,amount_minor)",
      )
      .eq("organization_id", scope.organizationId)
      .in(
        "location_id",
        scope.locations.map((location) => location.id),
      );
    query =
      target.source === "finance" || uuidPattern.test(target.id)
        ? query.eq("id", target.id)
        : query.eq("app_id", target.id);
    const found = await query.maybeSingle();
    if (found.error) {
      console.error("[staff-transactions-void] read_failed", found.error.code ?? "unknown");
      return fail(503, "作廢失敗，請重新載入後再試", "TX_VOID_READ_FAILED");
    }
    const receipt = found.data as VoidReceiptRow | null;
    if (!receipt) {
      return fail(404, "找不到這筆交易，請重新載入", "TX_VOID_NOT_FOUND");
    }
    if (receipt.status === "VOIDED") {
      return Response.json(
        { ok: true, alreadyVoided: true, transactionNumber: receipt.transaction_number },
        { headers },
      );
    }
    const decision = evaluateTransactionVoid(target.source, {
      status: receipt.status,
      totalMinor: receipt.total_minor,
      discountTotalMinor: receipt.discount_total_minor,
      packageRedemption: receipt.package_redemption,
      itemTypes: (receipt.items ?? []).map((item) => item.type),
      paymentMethods: (receipt.payments ?? []).map((payment) => payment.method),
    });
    if (!decision.ok) {
      return fail(409, decision.message, "TX_VOID_BLOCKED");
    }

    if (target.source === "finance") {
      const reversal = await db.rpc("void_standalone_product_checkout", {
        p_org: scope.organizationId,
        p_transaction: receipt.id,
        p_actor: identity.membership.userId,
        p_reason: reason,
        p_refunded_minor: receipt.total_minor,
      });
      if (reversal.error) {
        console.error("[staff-transactions-void] finance_rpc_failed", reversal.error.code ?? "unknown");
        return fail(
          409,
          "這筆商品交易無法在這裡作廢，請到下方「商品及福袋交易管理」處理",
          "TX_VOID_FINANCE_BLOCKED",
        );
      }
    } else {
      const updated = await db
        .from("transactions")
        .update({
          status: "VOIDED",
          voided_at: new Date().toISOString(),
          void_reason: reason,
          voided_by: identity.membership.userId,
        })
        .eq("id", receipt.id)
        .eq("organization_id", scope.organizationId)
        .eq("status", "COMPLETED")
        .select("id");
      if (updated.error) {
        console.error("[staff-transactions-void] update_failed", updated.error.code ?? "unknown");
        return fail(
          503,
          updated.error.code === "42501"
            ? "作廢權限尚未開通（42501），請先跑作廢唯讀診斷 SQL 確認"
            : "作廢失敗，請重新載入後再試",
          "TX_VOID_UPDATE_FAILED",
        );
      }
      if (!updated.data?.length) {
        return fail(409, "這筆交易狀態已變更，請重新載入確認", "TX_VOID_STATE_CHANGED");
      }
    }
    return Response.json(
      { ok: true, alreadyVoided: false, transactionNumber: receipt.transaction_number },
      { headers },
    );
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code: unknown }).code)
        : "void_failed";
    console.error("[staff-transactions-void]", code);
    return fail(503, "作廢失敗，請重新載入後再試", "TX_VOID_FAILED");
  }
}

import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { customerFromRemoteRow } from "@/lib/persistence/customer-mapping";
import { dbCustomerFromUnknown } from "@/lib/persistence/authenticated-customer-read-store";

/**
 * Read a stored-value customer's profile from the same dedicated Beauty OS
 * database as the stored-value overview. Never creates or links identities.
 */
export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const fail = (status: number, message: string, code = "CUSTOMER_DETAIL_FAILED") =>
    NextResponse.json({ error: message, code }, { status, headers });

  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId")?.trim() ?? "";
  const customerId = params.get("customerId")?.trim() ?? "";
  if (!organizationId || organizationId.length > 120 || !customerId || customerId.length > 120 || !/^[A-Za-z0-9._-]+$/.test(customerId) || !/^[A-Za-z0-9._-]+$/.test(organizationId)) {
    return fail(400, "無效的顧客查詢");
  }

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  if (identity.status === "unauthenticated") return fail(401, "請先登入員工帳號");
  if (identity.status !== "ok" || !canCheckout(identity.membership)) {
    return fail(403, "沒有查看儲值顧客的權限", "CUSTOMER_DETAIL_ROLE_NOT_ALLOWED");
  }

  const db = createBeautyOsFinanceClient();
  if (!db) return fail(503, "儲值資料來源無法使用");

  const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  // Organization may arrive as app_id or Finance uuid depending on entry point.
  let orgQuery = db.from("organizations").select("id,app_id");
  orgQuery = isUuid(organizationId) ? orgQuery.eq("id", organizationId) : orgQuery.eq("app_id", organizationId);
  const { data: organization, error: orgError } = await orgQuery.limit(2);
  if (orgError) return fail(503, "無法讀取店家資料", "CUSTOMER_DETAIL_ORG_FAILED");
  if (organization?.length !== 1) return fail(404, "找不到目前店家，請重新整理後再試", "CUSTOMER_DETAIL_ORG_NOT_FOUND");
  const orgAppId = organization[0]!.app_id ?? organizationId;

  const CUSTOMER_COLUMNS = "id,organization_id,app_id,full_name,phone,email,birthday,gender,line_user_id,source,membership_tier,is_vip,primary_staff_id,status,notes,created_at,updated_at";
  // Identity resolution matches packages/overview and ticket lookup: the same
  // person may be reached by Finance app_id, Finance uuid, checkout/booking
  // source key, or LINE identity. Collect every linked finance id; never
  // match by name/phone here.
  const financeIds = new Set<string>();
  let primaryFinanceId: string | null = null;
  {
    let q = db.from("customers").select(CUSTOMER_COLUMNS).eq("organization_id", organization[0]!.id);
    q = isUuid(customerId) ? q.eq("id", customerId) : q.eq("app_id", customerId);
    const { data: direct, error } = await q.limit(2);
    if (error) return fail(503, "無法讀取顧客資料", "CUSTOMER_DETAIL_READ_FAILED");
    if (direct?.length === 1) { primaryFinanceId = direct[0]!.id; financeIds.add(direct[0]!.id); }
    if (direct && direct.length > 1) return fail(409, "顧客紀錄重複，請主管確認後再試", "CUSTOMER_DETAIL_AMBIGUOUS");
  }
  {
    // Manager-reviewed / LINE-verified source link, both directions.
    const { data: links, error } = await db
      .from("booking_source_customer_links")
      .select("finance_booking_customer_id,source_customer_key")
      .eq("organization_id", organization[0]!.id)
      .eq("status", "ACTIVE")
      .in("evidence_kind", ["LINE_VERIFIED_SESSION", "CUSTOMER_PRESENT", "TRUSTED_MEMBER_RECORD"])
      .is("revoked_at", null)
      .or(isUuid(customerId)
        ? `source_customer_key.eq.${customerId},finance_booking_customer_id.eq.${customerId}`
        : `source_customer_key.eq.${customerId}`)
      .limit(5);
    if (error) return fail(503, "無法確認顧客連結", "CUSTOMER_DETAIL_LINK_FAILED");
    for (const link of links ?? []) {
      financeIds.add(link.finance_booking_customer_id);
      if (!primaryFinanceId) primaryFinanceId = link.finance_booking_customer_id;
    }
  }
  {
    // LINE member identity, both directions; wallet identity preferred.
    const { data: pairs, error } = await db
      .from("member_booking_finance_identity_links")
      .select("finance_customer_id,finance_confirmation_id,booking_customer_id")
      .eq("organization_id", organization[0]!.id)
      .is("revoked_at", null)
      .or(isUuid(customerId)
        ? `booking_customer_id.eq.${customerId},finance_customer_id.eq.${customerId}`
        : `booking_customer_id.eq.${customerId}`)
      .limit(5);
    if (error) return fail(503, "無法確認 LINE 會員對應", "CUSTOMER_DETAIL_IDENTITY_FAILED");
    for (const pair of pairs ?? []) {
      const { data: confirmed, error: confirmationError } = await db
        .from("member_finance_binding_challenges")
        .select("id")
        .eq("organization_id", organization[0]!.id)
        .eq("id", pair.finance_confirmation_id)
        .eq("confirmed_customer_id", pair.finance_customer_id)
        .eq("status", "CONFIRMED")
        .not("confirmed_at", "is", null)
        .maybeSingle();
      if (confirmationError) return fail(503, "無法確認會員綁定", "CUSTOMER_DETAIL_IDENTITY_FAILED");
      if (!confirmed) continue;
      financeIds.add(pair.finance_customer_id);
      const { data: wallets, error: walletError } = await db
        .from("customer_wallet_identities")
        .select("wallet_customer_id")
        .eq("organization_id", organization[0]!.id)
        .eq("wallet_customer_id", pair.finance_customer_id)
        .eq("status", "ACTIVE")
        .limit(2);
      if (walletError) return fail(503, "無法確認儲值身分", "CUSTOMER_DETAIL_IDENTITY_FAILED");
      if (wallets?.length === 1) primaryFinanceId = pair.finance_customer_id;
      else if (!primaryFinanceId) primaryFinanceId = pair.finance_customer_id;
    }
  }
  if (!primaryFinanceId || financeIds.size === 0) {
    return fail(404, "這位客人尚未與會員紀錄連結，請主管在結帳票券區輸入領票電話完成連結後再試", "CUSTOMER_DETAIL_NOT_LINKED");
  }
  const { data: resolvedCustomers, error: mappedError } = await db
    .from("customers").select(CUSTOMER_COLUMNS)
    .eq("organization_id", organization[0]!.id)
    .eq("id", primaryFinanceId).limit(2);
  if (mappedError) return fail(503, "無法讀取對應顧客", "CUSTOMER_DETAIL_READ_FAILED");
  if (resolvedCustomers?.length !== 1) return fail(404, "連結指向的顧客紀錄不存在，請主管確認連結", "CUSTOMER_DETAIL_LINK_TARGET_MISSING");
  const linkedFinanceIds = [...financeIds];
  const customerRow = dbCustomerFromUnknown(resolvedCustomers[0] as Record<string, unknown>);
  // This endpoint is deliberately restricted to customers in stored-value
  // management; other customer profiles continue using their existing path.
  const { data: account, error: accountError } = await db
    .from("stored_value_accounts")
    .select("id")
    .eq("organization_id", organization[0]!.id)
    .in("customer_id", linkedFinanceIds)
    .limit(5);
  if (accountError) return fail(503, "無法確認儲值顧客", "CUSTOMER_DETAIL_ACCOUNT_FAILED");
  // 尚未建立儲值帳戶不是錯誤：套票與交易仍要顯示，餘額回 null。
  const accountIds = (account ?? []).map((row) => row.id);
  const accountId = accountIds[0] ?? null;

  // Finance ledger, not the legacy local CRM wallet, is the balance truth.
  const { data: entries, error: ledgerError } = await db
    .from("stored_value_ledger_entries")
    .select("amount_delta_minor")
    .eq("organization_id", organization[0]!.id)
    .in("account_id", accountIds.length ? accountIds : ["00000000-0000-0000-0000-000000000000"])
    .limit(10001);
  if (ledgerError || !entries || entries.length === 10001) {
    return fail(503, "無法確認正式儲值餘額");
  }
  const storedValueBalanceMinor = accountId
    ? entries.reduce((sum, entry) => sum + Number(entry.amount_delta_minor), 0)
    : null;
  if (storedValueBalanceMinor !== null && !Number.isSafeInteger(storedValueBalanceMinor)) {
    return fail(503, "正式儲值餘額格式異常");
  }

  // Read only this verified finance customer's settled wallet payments.
  const { data: payments, error: paymentError } = await db
    .from("stored_value_ledger_entries")
    .select("transaction_id,amount_delta_minor,created_at")
    .eq("organization_id", organization[0]!.id)
    .in("account_id", accountIds.length ? accountIds : ["00000000-0000-0000-0000-000000000000"])
    .eq("type", "PAYMENT")
    .not("transaction_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(50);
  if (paymentError) return fail(503, "無法讀取正式交易紀錄");
  const transactionIds = [...new Set((payments ?? []).map((p) => p.transaction_id).filter((id): id is string => typeof id === "string"))];
  const { data: settled, error: transactionError } = transactionIds.length
    ? await db.from("transactions")
        .select("id,location_id,transaction_number,status,subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at")
        .eq("organization_id", organization[0]!.id)
        .in("customer_id", linkedFinanceIds)
        .eq("status", "COMPLETED")
        .in("id", transactionIds)
    : { data: [], error: null };
  if (transactionError) return fail(503, "無法讀取正式交易紀錄");
  const settledById = new Map((settled ?? []).map((tx) => [tx.id, tx]));
  const financeTransactions = (payments ?? []).flatMap((payment) => {
    const tx = settledById.get(payment.transaction_id);
    if (!tx) return [];
    const amount = -Number(payment.amount_delta_minor);
    if (!Number.isSafeInteger(amount) || amount <= 0) return [];
    return [{
      id: tx.id, organizationId, locationId: tx.location_id,
      customerId, transactionNumber: tx.transaction_number, status: "COMPLETED" as const,
      items: [], discounts: [],
      payments: [{ id: tx.id + ":wallet", method: "STORED_VALUE" as const, amount, paidAt: tx.completed_at }],
      subtotal: Number(tx.subtotal_minor), discountTotal: Number(tx.discount_total_minor),
      total: Number(tx.total_minor), currency: tx.currency,
      createdByStaffId: tx.created_by_staff_id, completedAt: tx.completed_at,
    }];
  });

  // Include every wallet movement, including top-ups and manual adjustments.
  // Exclude wallet PAYMENT rows already represented by a completed checkout.
  const { data: allWalletEntries, error: walletHistoryError } = await db
    .from("stored_value_ledger_entries")
    .select("id,type,amount_delta_minor,transaction_id,reason,created_at")
    .eq("organization_id", organization[0]!.id)
    .in("account_id", accountIds.length ? accountIds : ["00000000-0000-0000-0000-000000000000"])
    .order("created_at", { ascending: false })
    .limit(500);
  if (walletHistoryError) return fail(503, "無法讀取儲值異動紀錄");
  const packageCustomerIds = linkedFinanceIds;
  const {data: packages,error: packageError} = await db.from("customer_packages")
    .select("id,customer_id,name_snapshot,session_count_snapshot,purchase_transaction_id")
    .eq("organization_id",organization[0]!.id).in("customer_id",packageCustomerIds);
  if(packageError)return fail(503,"無法讀取套票紀錄");
  const {data: packageEntries,error: packageEntryError} = await db.from("package_ledger_entries")
    .select("id,customer_package_id,customer_id,type,session_delta,transaction_id,created_at")
    .eq("organization_id",organization[0]!.id).in("customer_id",packageCustomerIds)
    .in("type",["PURCHASE","REDEMPTION"]).order("created_at",{ascending:false}).limit(500);
  if(packageEntryError)return fail(503,"無法讀取套票異動紀錄");
  const packageTxIds=[...new Set((packageEntries??[]).map(e=>e.transaction_id).filter((id):id is string=>typeof id==="string"))];
  const {data: packageTx,error: packageTxError}=packageTxIds.length ? await db.from("transactions")
    .select("id,customer_id,total_minor,completed_at").eq("organization_id",organization[0]!.id)
    .eq("status","COMPLETED").in("customer_id",packageCustomerIds).in("id",packageTxIds) : {data:[],error:null};
  if(packageTxError)return fail(503,"無法確認套票交易");
  const packageActivity=(packageEntries??[]).flatMap(e=>{
    const pkg=packages?.find(p=>p.id===e.customer_package_id&&p.customer_id===e.customer_id);
    const tx=packageTx?.find(t=>t.id===e.transaction_id&&t.customer_id===e.customer_id);
    if(!pkg||!tx)return [];
    const purchase=e.type==="PURCHASE";
    if(purchase&&pkg.purchase_transaction_id!==tx.id)return [];
    return [{id:"package:"+e.id,kind:purchase?"PACKAGE_PURCHASE":"PACKAGE_REDEMPTION",
      label:(purchase?"購買套票":"套票核銷")+"｜"+pkg.name_snapshot,
      amountMinor:purchase?-Number(tx.total_minor):0,sessionDelta:Number(e.session_delta),
      occurredAt:e.created_at,transactionId:tx.id}];
  });
  const packageActivityIds=new Set(packageActivity.map(e=>e.transactionId));
  const completedIds = new Set([...financeTransactions.map((tx) => tx.id),...packageActivityIds]);
  const financeActivity = [
    ...packageActivity,
    ...financeTransactions.filter(tx=>!packageActivityIds.has(tx.id)).map((tx) => ({
      id: "checkout:" + tx.id, kind: "CHECKOUT", label: "消費結帳",
      amountMinor: -tx.total, occurredAt: tx.completedAt, transactionId: tx.id,
    })),
    ...(allWalletEntries ?? [])
      .filter((entry) => !entry.transaction_id || !completedIds.has(entry.transaction_id))
      .map((entry) => ({
        id: "wallet:" + entry.id, kind: String(entry.type),
        label: entry.type === "TOP_UP" ? "儲值入帳"
          : entry.type === "PAYMENT" ? "儲值金扣款"
          : entry.type === "REFUND" ? "儲值金退款" : "儲值金調整",
        amountMinor: Number(entry.amount_delta_minor), occurredAt: entry.created_at,
        transactionId: entry.transaction_id,
      })),
  ].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

  return NextResponse.json({
    financeActivity,
    financeTransactions,
    customer: { ...customerFromRemoteRow(orgAppId, customerRow), id: customerId, organizationId },
    storedValueBalanceMinor,
  }, { headers });
}

import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { resolveFinanceCustomer, resolveFinanceOrganization } from "@/lib/customers/resolve-finance-customer-server";

/** Finance-backed package catalogue and balances. No writes or local data. */
export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId")?.trim() ?? "";
  const customerId = params.get("customerId")?.trim() ?? "";
  const altCustomerIds = (params.get("altCustomerId") ?? "")
    .split(",").map((v) => v.trim())
    .filter((v) => v && v.length <= 120 && /^[A-Za-z0-9._-]+$/.test(v))
    .slice(0, 4);
  if (customerId.length > 120) return fail(400, "無效的顧客");
  if (!organizationId || organizationId.length > 120) return fail(400, "無效的店家");
  const identity = await getAuthenticatedStaffMembership({ organizationId });
  if (identity.status === "unauthenticated") return fail(401, "請先登入");
  if (identity.status !== "ok" || !canCheckout(identity.membership)) return fail(403, "沒有查看套票的權限");
  const db = createBeautyOsFinanceClient();
  if (!db) return fail(503, "正式資料庫未設定");
  let orgId: string;
  const financeCustomerIds = new Set<string>();
  if (customerId) {
    const resolved = await resolveFinanceCustomer(db, organizationId, customerId, altCustomerIds);
    if (!resolved.ok) return NextResponse.json({ error: `套票明細讀取失敗：${resolved.message}`, code: resolved.code }, { status: resolved.status, headers });
    orgId = resolved.orgId;
    for (const id of resolved.financeIds) financeCustomerIds.add(id);
  } else {
    const org = await resolveFinanceOrganization(db, organizationId);
    if (!org) return fail(404, "找不到店家");
    orgId = org.orgId;
  }
  const [{ data: definitions, error: definitionError }, { data: purchases, error: purchaseError }] = await Promise.all([
    (process.env.BEAUTY_OS_PACKAGE_COMPONENTS_ENABLED==="1"
      ?db.from("package_definitions").select("id,app_id,name,description,included_services,session_count,price_minor,currency,validity_days,is_active,component_plan")
      :db.from("package_definitions").select("id,app_id,name,description,included_services,session_count,price_minor,currency,validity_days,is_active"))
      .eq("organization_id",orgId).order("created_at",{ascending:false}).limit(500),
    db.from("customer_packages").select("id,customer_id,package_definition_id,name_snapshot,session_count_snapshot,price_snapshot_minor,included_service_ids_snapshot,purchased_at,expires_at,status").eq("organization_id", orgId).in("customer_id", financeCustomerIds.size ? [...financeCustomerIds] : ["00000000-0000-0000-0000-000000000000"]).order("purchased_at", { ascending: false }).limit(1000),
  ]);
  if (purchaseError) return fail(503, "套票紀錄讀取失敗（PACKAGE_PURCHASES_FAILED）");
  const ids = (purchases ?? []).map(row => row.id);
  let balances: Array<{ customer_package_id: string; ledger_balance: number }> = [];
  if (ids.length) {
    const { data, error } = await db.from("package_ledger_balances").select("customer_package_id,ledger_balance").eq("organization_id", orgId).in("customer_package_id", ids);
    if (error) balances = []; else balances = data ?? [];
  }
  const { data: services, error: serviceError } = await db.from("services")
    .select("id,app_id,name,is_active")
    .eq("organization_id", orgId)
    .order("name", { ascending: true }).limit(500);
  
  return NextResponse.json({ definitions: definitionError ? [] : (definitions ?? []), purchases: purchases ?? [], balances, services: serviceError ? [] : (services ?? []) }, { headers });
}

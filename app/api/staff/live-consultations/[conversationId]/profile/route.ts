import { NextResponse } from "next/server";
import { GET as readStoredValueBalance } from "@/app/api/staff/stored-value/balance/route";
import { readConsultationCustomer } from "@/lib/live-consultation/member-profile";
import {
  CONSULTATION_ORG, CONSULTATION_STAFF_ORG, staffConsultationContext, staffConversation,
} from "@/lib/live-consultation/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const blank = {
  profile: null, appointments: [], treatments: [], packages: [], balance: null,
  notice: "會員尚未完成有效的 LINE 客戶資料綁定，暫不顯示個人保養及財務紀錄",
};
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers });

export async function GET(request: Request, { params }: { params: Promise<{ conversationId: string }> }) {
  const ctx = await staffConsultationContext();
  if (!ctx) return fail(403, "NOT_AUTHORIZED");
  const { conversationId } = await params;
  const conversation = await staffConversation(ctx, conversationId);
  if (!conversation) return fail(404, "NOT_FOUND");

  const booking = createServiceRoleClient();
  if (!booking) return fail(503, "PROFILE_UNAVAILABLE");
  try {
    const bookingOrg = await booking.from("organizations").select("id")
      .eq("app_id", CONSULTATION_STAFF_ORG).single();
    if (bookingOrg.error) return fail(503, "PROFILE_UNAVAILABLE");
    const hash = conversation.line_subject_hash;
    const [financeIdentity, bookingIdentity, staff] = await Promise.all([
      readConsultationCustomer(ctx.db, CONSULTATION_ORG, hash, true),
      readConsultationCustomer(booking, bookingOrg.data.id, hash, false),
      getAuthenticatedStaffMembership({ organizationId: CONSULTATION_STAFF_ORG }),
    ]);
    if (financeIdentity.status === "invalid" || bookingIdentity.status === "invalid") {
      return NextResponse.json(blank, { headers });
    }
    const financeCustomer = financeIdentity.status === "verified" ? financeIdentity.customer : null;
    const bookingCustomer = bookingIdentity.status === "verified" ? bookingIdentity.customer : null;
    const customer = financeCustomer ?? bookingCustomer;
    if (!customer) return NextResponse.json(blank, { headers });

    const appointmentDb = bookingCustomer ? booking : ctx.db;
    const canReadFinance = staff.status === "ok" && staff.membership.id === ctx.membershipId &&
      canCheckout(staff.membership);
    const [appointments, treatments, packages, balance] = await Promise.all([
      appointmentDb.from("appointments").select("starts_at,service_name_snapshot,status")
        .eq("organization_id", bookingCustomer ? bookingOrg.data.id : CONSULTATION_ORG)
        .eq("customer_id", (bookingCustomer ?? customer).id)
        .order("starts_at", { ascending: false }).limit(5),
      ctx.db.from("member_treatment_mirrors").select("completed_at,service_name,status")
        .eq("organization_id", CONSULTATION_ORG)
        .eq(financeCustomer ? "customer_id" : "booking_customer_id", customer.id)
        .order("completed_at", { ascending: false }).limit(5),
      financeCustomer && canReadFinance ? ctx.db.from("customer_packages")
        .select("id,name_snapshot,session_count_snapshot,status,expires_at")
        .eq("organization_id", CONSULTATION_ORG).eq("customer_id", financeCustomer.id)
        .order("created_at", { ascending: false }).limit(5) : null,
      financeCustomer && canReadFinance ? readBalance(request, financeCustomer.id) : null,
    ]);

    const packageRows = packages?.data ?? [];
    const ledger = packageRows.length ? await ctx.db.from("package_ledger_balances")
      .select("customer_package_id,ledger_balance").eq("organization_id", CONSULTATION_ORG)
      .in("customer_package_id", packageRows.map(pkg => pkg.id)) : null;
    const balances = new Map((ledger?.data ?? []).map(row => [row.customer_package_id, row.ledger_balance]));
    if (!await staffConversation(ctx, conversationId)) return fail(404, "NOT_FOUND");

    return NextResponse.json({
      profile: {
        name: customer.full_name || customer.preferred_name,
        phone: customer.phone,
        lastVisitDate: customer.last_visit_date,
      },
      appointments: appointments.data ?? [],
      treatments: treatments?.data ?? [],
      packages: packageRows.map(pkg => {
        const remaining = balances.get(pkg.id);
        return {
          id: pkg.id, name: pkg.name_snapshot, total: pkg.session_count_snapshot,
          status: pkg.status, expiresAt: pkg.expires_at,
          remaining: typeof remaining === "number" && Number.isSafeInteger(remaining) && remaining >= 0
            ? remaining : null,
        };
      }),
      balance,
      notice: appointments.error || treatments?.error || packages?.error || ledger?.error
        ? "部分會員紀錄暫時無法讀取，請稍後重試。"
        : "本畫面僅顯示授權會員的唯讀摘要。",
    }, { headers });
  } catch {
    return fail(503, "PROFILE_UNAVAILABLE");
  }
}

async function readBalance(request: Request, customerId: string): Promise<number | null> {
  const url = new URL("/api/staff/stored-value/balance", request.url);
  url.searchParams.set("organizationId", CONSULTATION_STAFF_ORG);
  url.searchParams.set("customerId", customerId);
  try {
    const response = await readStoredValueBalance(new Request(url, { headers: request.headers }));
    if (!response.ok) return null;
    const data = await response.json();
    return data.status === "active" && Number.isSafeInteger(data.balanceMinor) ? data.balanceMinor : null;
  } catch {
    return null;
  }
}

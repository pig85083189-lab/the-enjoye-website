import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { resolveHistoryScope } from "@/lib/commerce/production-transaction-history";
import {
  parseSettledAppointmentIds,
  settledSubset,
} from "@/lib/commerce/settled-appointments";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/**
 * Which of these Booking appointments already have a COMPLETED receipt?
 * Returns appointment app_ids only — no amounts, customers or receipts — so
 * every checkout role (including STAFF, who cannot read whole-store history)
 * can tell pending from paid and never collect twice. Scoped to the actor's
 * organization and branches. Read-only.
 */
export async function POST(request: Request) {
  const fail = (status: number, error: string) =>
    NextResponse.json({ error }, { status, headers });
  let body: { organizationId?: unknown; appointmentIds?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return fail(400, "請檢查結帳狀態查詢內容");
  }
  const organizationId =
    typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const appointmentIds = parseSettledAppointmentIds(body.appointmentIds);
  if (!organizationId || organizationId.length > 128 || !appointmentIds) {
    return fail(400, "請檢查結帳狀態查詢內容");
  }
  const auth = await getAuthenticatedStaffMembership({ organizationId });
  if (auth.status !== "ok" || !canCheckout(auth.membership)) {
    return fail(403, "沒有權限確認結帳狀態");
  }
  const role = auth.membership.role.trim().toUpperCase();
  if (role !== "OWNER" && !auth.membership.locationIds.length) {
    return fail(403, "員工帳號尚未設定門市，請管理員在員工設定補上門市");
  }
  const booking = createServiceRoleClient();
  if (!booking) return fail(503, "結帳狀態暫時無法確認，請勿重複收款");

  const settled = new Set<string>();
  let complete = true;
  try {
    const scope = await resolveHistoryScope(
      booking,
      organizationId,
      auth.membership.locationIds,
    );
    if (scope.locations.length) {
      const appointments = await booking
        .from("appointments")
        .select("id,app_id")
        .eq("organization_id", scope.organizationId)
        .in("app_id", appointmentIds)
        .in(
          "location_id",
          scope.locations.map((location) => location.id),
        );
      if (appointments.error || !Array.isArray(appointments.data)) {
        throw appointments.error ?? new Error("settled_appointments");
      }
      const appIdByDbId = new Map(
        (appointments.data as { id: string; app_id: string | null }[])
          .filter((row) => row.app_id)
          .map((row) => [row.id, row.app_id as string]),
      );
      if (appIdByDbId.size) {
        const receipts = await booking
          .from("transactions")
          .select("appointment_id")
          .eq("organization_id", scope.organizationId)
          .eq("status", "COMPLETED")
          .in("appointment_id", [...appIdByDbId.keys()])
          .in(
            "location_id",
            scope.locations.map((location) => location.id),
          );
        if (receipts.error || !Array.isArray(receipts.data)) {
          throw receipts.error ?? new Error("settled_receipts");
        }
        for (const row of receipts.data as { appointment_id: string | null }[]) {
          const appId = row.appointment_id
            ? appIdByDbId.get(row.appointment_id)
            : undefined;
          if (appId) settled.add(appId);
        }
      }
    }
  } catch (error) {
    console.error("[settled-appointments] booking_read_failed", error);
    return fail(503, "結帳狀態暫時無法確認，請勿重複收款");
  }

  // Package redemption settles in Finance and links back by Booking
  // appointment app_id. If Finance is unavailable, report the Booking result
  // as incomplete instead of pretending those appointments are unpaid.
  try {
    const finance = createBeautyOsFinanceClient();
    if (!finance) throw new Error("finance_unavailable");
    const scope = await resolveHistoryScope(
      finance,
      organizationId,
      auth.membership.locationIds,
    );
    if (scope.locations.length) {
      const links = await finance
        .from("package_redemption_booking_links")
        .select("booking_appointment_app_id,transaction_id")
        .eq("organization_id", scope.organizationId)
        .in("booking_appointment_app_id", appointmentIds);
      if (links.error || !Array.isArray(links.data)) {
        throw links.error ?? new Error("settled_package_links");
      }
      const rows = links.data as {
        booking_appointment_app_id: string;
        transaction_id: string;
      }[];
      if (rows.length) {
        const receipts = await finance
          .from("transactions")
          .select("id")
          .eq("organization_id", scope.organizationId)
          .eq("status", "COMPLETED")
          .in("id", [...new Set(rows.map((row) => row.transaction_id))])
          .in(
            "location_id",
            scope.locations.map((location) => location.id),
          );
        if (receipts.error || !Array.isArray(receipts.data)) {
          throw receipts.error ?? new Error("settled_package_receipts");
        }
        const completed = new Set(
          (receipts.data as { id: string }[]).map((row) => row.id),
        );
        for (const row of rows) {
          if (completed.has(row.transaction_id)) {
            settled.add(row.booking_appointment_app_id);
          }
        }
      }
    }
  } catch (error) {
    console.error("[settled-appointments] finance_read_failed", error);
    complete = false;
  }

  return NextResponse.json(
    { settledAppointmentIds: settledSubset(appointmentIds, settled), complete },
    { headers },
  );
}

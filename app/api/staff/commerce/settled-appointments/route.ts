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
  const settledRows = new Map<string, string>();
  const markSettled = (appointmentKey: string, transactionId: string) => {
    settled.add(appointmentKey);
    if (!settledRows.has(appointmentKey)) settledRows.set(appointmentKey, transactionId);
  };
  const collected = new Set<string>();
  const appointmentKeyByStoredEffectKey = new Map<string, string>();
  let complete = true;
  try {
    const scope = await resolveHistoryScope(
      booking,
      organizationId,
      auth.membership.locationIds,
    );
    if (scope.locations.length) {
      const locationIds = scope.locations.map((location) => location.id);
      const uuidIds = appointmentIds.filter((id) =>
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id),
      );
      const appointmentQueries = [
        booking.from("appointments").select("id,app_id")
          .eq("organization_id", scope.organizationId)
          .in("app_id", appointmentIds).in("location_id", locationIds),
        ...(uuidIds.length ? [booking.from("appointments").select("id,app_id")
          .eq("organization_id", scope.organizationId)
          .in("id", uuidIds).in("location_id", locationIds)] : []),
      ];
      // Requested key per appointment db uuid: app_id normally, the uuid
      // itself when the caller keyed the card by uuid (no legacy app_id).
      const keyByDbId = new Map<string, string>();
      for (const query of appointmentQueries) {
        const appointments = await query;
        if (appointments.error || !Array.isArray(appointments.data)) {
          throw appointments.error ?? new Error("settled_appointments");
        }
        for (const row of appointments.data as { id: string; app_id: string | null }[]) {
          const key = row.app_id && appointmentIds.includes(row.app_id) ? row.app_id : row.id;
          if (appointmentIds.includes(key)) keyByDbId.set(row.id, key);
        }
      }
      if (keyByDbId.size) {
        const appointmentDbIds = [...keyByDbId.keys()];
        // A settled receipt may carry no appointment_id of its own; its
        // checkout draft still links the appointment, so match through it.
        const drafts = await booking.from("checkout_drafts")
          .select("id,app_id,appointment_id,status").eq("organization_id", scope.organizationId)
          .in("appointment_id", appointmentDbIds);
        if (drafts.error || !Array.isArray(drafts.data)) {
          throw drafts.error ?? new Error("settled_drafts");
        }
        const keyByDraftId = new Map<string, string>();
        for (const row of drafts.data as { id: string; app_id: string | null; appointment_id: string | null; status: string }[]) {
          const key = row.appointment_id ? keyByDbId.get(row.appointment_id) : undefined;
          if (key) {
            keyByDraftId.set(row.id, key);
            // Stored-value debit is posted in Finance before the Booking
            // draft settles. Remember the deterministic effect key so a
            // half-completed checkout can read 已收款待完成 instead of
            // looking unpaid in 待結帳.
            if (row.app_id && row.status !== "COMPLETED") {
              appointmentKeyByStoredEffectKey.set(`booking-checkout:${row.app_id}`, key);
            }
          }
        }
        const orParts = [`appointment_id.in.(${appointmentDbIds.join(",")})`];
        if (keyByDraftId.size) orParts.push(`checkout_draft_id.in.(${[...keyByDraftId.keys()].join(",")})`);
        // The appointment itself is already scoped to the actor's branches.
        // Do not also require the receipt location to match: a receipt
        // created under a different location row must still settle its
        // appointment, otherwise an already-paid row stays 待結帳 and staff
        // may collect again.
        const receipts = await booking.from("transactions")
          .select("id,app_id,appointment_id,checkout_draft_id")
          .eq("organization_id", scope.organizationId)
          .eq("status", "COMPLETED")
          .or(orParts.join(","));
        if (receipts.error || !Array.isArray(receipts.data)) {
          throw receipts.error ?? new Error("settled_receipts");
        }
        for (const row of receipts.data as { id: string; app_id: string | null; appointment_id: string | null; checkout_draft_id: string | null }[]) {
          const key = (row.appointment_id ? keyByDbId.get(row.appointment_id) : undefined)
            ?? (row.checkout_draft_id ? keyByDraftId.get(row.checkout_draft_id) : undefined);
          if (key) markSettled(key, row.app_id ?? row.id);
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
    if (scope.locations.length && appointmentKeyByStoredEffectKey.size) {
      const debits = await finance
        .from("stored_value_ledger_entries")
        .select("effect_key,amount_delta_minor")
        .eq("organization_id", scope.organizationId)
        .eq("type", "PAYMENT")
        .in("effect_key", [...appointmentKeyByStoredEffectKey.keys()]);
      if (debits.error || !Array.isArray(debits.data)) {
        throw debits.error ?? new Error("settled_stored_debits");
      }
      for (const row of debits.data as { effect_key: string | null; amount_delta_minor: number }[]) {
        const key = row.effect_key
          ? appointmentKeyByStoredEffectKey.get(row.effect_key)
          : undefined;
        if (key && row.amount_delta_minor < 0 && !settled.has(key)) collected.add(key);
      }
    }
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
          .select("id,app_id")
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
        const completed = new Map(
          (receipts.data as { id: string; app_id: string | null }[])
            .map((row) => [row.id, row.app_id ?? row.id]),
        );
        for (const row of rows) {
          const transactionId = completed.get(row.transaction_id);
          if (transactionId) markSettled(row.booking_appointment_app_id, transactionId);
        }
      }
    }
  } catch (error) {
    console.error("[settled-appointments] finance_read_failed", error);
    complete = false;
  }

  const settledAppointmentIds = settledSubset(appointmentIds, settled);
  const collectedAppointmentIds = settledSubset(
    appointmentIds,
    [...collected].filter((id) => !settled.has(id)),
  );
  return NextResponse.json(
    {
      settledAppointmentIds,
      collectedAppointmentIds,
      settled: settledAppointmentIds.map((appointmentId) => ({
        appointmentId,
        id: settledRows.get(appointmentId) ?? appointmentId,
      })),
      complete,
    },
    { headers },
  );
}

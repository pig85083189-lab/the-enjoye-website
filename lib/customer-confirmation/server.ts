/**
 * Server-only 客人消費確認 (Booking project).
 *
 * Generation is fail-closed behind BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED=1
 * and the Booking SQL (2026-12-16-Booking-客人消費確認.sql). While either is
 * missing, checkout completes exactly as before and no record is written;
 * the back-office page reports unavailable instead of fake rows.
 *
 * Idempotency: one confirmation per Booking transaction
 * (unique source_transaction_id). Re-settling, retrying checkout, or running
 * the month backfill never creates a duplicate and never resets a status
 * the customer already answered.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import {
  buildDetailSnapshot,
  taipeiMonthBoundsUtc,
  type ConfirmationAppointmentSnapshot,
  type ConfirmationSourceTransaction,
  type ConfirmationStatus,
  type ConsumptionConfirmation,
  type ConsumptionDetailSnapshot,
} from "./domain";

export function isCustomerConfirmationEnabled(): boolean {
  return process.env.BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED === "1";
}

const TX_SELECT =
  "id,organization_id,location_id,customer_id,checkout_draft_id,appointment_id," +
  "transaction_number,status,subtotal_minor,discount_total_minor,total_minor," +
  "created_by_staff_id,completed_at,package_redemption," +
  "customer:customers!transactions_customer_id_fkey(app_id,full_name)," +
  "items:transaction_items(type,name_snapshot,quantity,unit_price_minor,line_total_minor,sort_order)," +
  "payments:transaction_payments(method,amount_minor)";

type TxRow = ConfirmationSourceTransaction & {
  organization_id: string;
  location_id: string;
  customer_id: string;
  checkout_draft_id: string | null;
};

export function isMissingConfirmationTableError(error: unknown): boolean {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : "";
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    message.includes("customer_consumption_confirmations")
  );
}

async function appointmentSnapshots(
  db: SupabaseClient,
  txs: readonly TxRow[],
): Promise<Map<string, ConfirmationAppointmentSnapshot>> {
  const ids = [
    ...new Set(
      txs.map((tx) => tx.appointment_id).filter((id): id is string => Boolean(id)),
    ),
  ];
  const byId = new Map<string, ConfirmationAppointmentSnapshot>();
  for (let i = 0; i < ids.length; i += 200) {
    const result = await db
      .from("appointments")
      .select("id,app_id,staff_id,staff_name_snapshot")
      .in("id", ids.slice(i, i + 200));
    if (result.error) throw result.error;
    for (const row of (result.data ?? []) as Record<string, unknown>[]) {
      byId.set(String(row.id), {
        app_id: typeof row.app_id === "string" ? row.app_id : null,
        staff_id: typeof row.staff_id === "string" ? row.staff_id : null,
        staff_name_snapshot:
          typeof row.staff_name_snapshot === "string"
            ? row.staff_name_snapshot
            : null,
      });
    }
  }
  return byId;
}

/** Insert PENDING confirmations for completed transactions; skip existing. */
async function insertConfirmations(
  db: SupabaseClient,
  txs: readonly TxRow[],
): Promise<{ created: number; existing: number }> {
  const completed = txs.filter((tx) => tx.status === "COMPLETED");
  if (!completed.length) return { created: 0, existing: 0 };
  const appointments = await appointmentSnapshots(db, completed);
  const rows = completed.map((tx) => ({
    organization_id: tx.organization_id,
    location_id: tx.location_id,
    customer_id: tx.customer_id,
    customer_app_id: tx.customer?.app_id ?? "",
    source_transaction_id: tx.id,
    checkout_draft_id: tx.checkout_draft_id ?? null,
    appointment_id: tx.appointment_id,
    status: "PENDING",
    detail: buildDetailSnapshot(
      tx,
      tx.appointment_id ? appointments.get(tx.appointment_id) ?? null : null,
      "",
    ),
    completed_at: tx.completed_at,
  }));
  const result = await db
    .from("customer_consumption_confirmations")
    .upsert(rows, {
      onConflict: "source_transaction_id",
      ignoreDuplicates: true,
    })
    .select("id");
  if (result.error) throw result.error;
  const created = Array.isArray(result.data) ? result.data.length : 0;
  return { created, existing: completed.length - created };
}

/**
 * Called after a successful settle. Best-effort by design: a confirmation
 * failure must never fail or roll back a completed checkout — the month
 * backfill in the back office is the safety net. Returns a fixed outcome
 * code for logging; never throws.
 */
export async function ensureConfirmationForDraft(
  draftAppId: string,
): Promise<"disabled" | "created" | "existing" | "no_transaction" | "failed"> {
  if (!isCustomerConfirmationEnabled()) return "disabled";
  try {
    const db = createServiceRoleClient();
    if (!db) return "failed";
    const draft = await db
      .from("checkout_drafts")
      .select("id")
      .eq("app_id", draftAppId)
      .maybeSingle();
    if (draft.error || !draft.data?.id) return "no_transaction";
    const tx = await db
      .from("transactions")
      .select(TX_SELECT)
      .eq("checkout_draft_id", draft.data.id)
      .eq("status", "COMPLETED")
      .maybeSingle();
    if (tx.error) return "failed";
    if (!tx.data) return "no_transaction";
    const { created } = await insertConfirmations(db, [
      tx.data as unknown as TxRow,
    ]);
    return created > 0 ? "created" : "existing";
  } catch {
    return "failed";
  }
}

export interface ConfirmationScope {
  organizationDbId: string;
  locationDbId: string;
}

export async function resolveConfirmationScope(
  db: SupabaseClient,
  organizationAppId: string,
  locationAppId: string,
): Promise<ConfirmationScope | null> {
  const org = await db
    .from("organizations")
    .select("id")
    .eq("app_id", organizationAppId)
    .maybeSingle();
  if (org.error) throw org.error;
  if (!org.data?.id) return null;
  const loc = await db
    .from("locations")
    .select("id")
    .eq("organization_id", org.data.id)
    .eq("app_id", locationAppId)
    .maybeSingle();
  if (loc.error) throw loc.error;
  if (!loc.data?.id) return null;
  return { organizationDbId: String(org.data.id), locationDbId: String(loc.data.id) };
}

const CONFIRMATION_COLS =
  "id,status,customer_app_id,detail,issue_note,confirmed_at,created_at,source_transaction_id";

export async function listConfirmations(
  db: SupabaseClient,
  scope: ConfirmationScope,
  ym: string,
): Promise<ConsumptionConfirmation[]> {
  const { startIso, endIso } = taipeiMonthBoundsUtc(ym);
  const result = await db
    .from("customer_consumption_confirmations")
    .select(CONFIRMATION_COLS)
    .eq("organization_id", scope.organizationDbId)
    .eq("location_id", scope.locationDbId)
    .gte("completed_at", startIso)
    .lt("completed_at", endIso)
    .order("completed_at", { ascending: false })
    .limit(1000);
  if (result.error) throw result.error;
  const rows = (result.data ?? []) as Record<string, unknown>[];

  // A transaction voided after checkout must not count toward performance.
  const txIds = rows
    .map((row) => String(row.source_transaction_id ?? ""))
    .filter(Boolean);
  const voided = new Set<string>();
  for (let i = 0; i < txIds.length; i += 200) {
    const txs = await db
      .from("transactions")
      .select("id,status")
      .in("id", txIds.slice(i, i + 200));
    if (txs.error) throw txs.error;
    for (const tx of (txs.data ?? []) as Record<string, unknown>[]) {
      if (tx.status === "VOIDED") voided.add(String(tx.id));
    }
  }

  return rows.map((row) => ({
    id: String(row.id),
    status: (["PENDING", "CONFIRMED", "ISSUE"].includes(String(row.status))
      ? String(row.status)
      : "PENDING") as ConfirmationStatus,
    customerAppId: String(row.customer_app_id ?? ""),
    detail: row.detail as ConsumptionDetailSnapshot,
    issueNote: typeof row.issue_note === "string" ? row.issue_note : null,
    confirmedAt:
      typeof row.confirmed_at === "string" ? row.confirmed_at : null,
    createdAt: String(row.created_at ?? ""),
    transactionVoided: voided.has(String(row.source_transaction_id ?? "")),
  }));
}

/**
 * Safety net: create PENDING records for completed Booking transactions in
 * the month that have none yet (e.g. checkout paths that returned before
 * the hook, or transactions completed before the feature was enabled).
 * Existing records — including answered ones — are never touched.
 */
export async function backfillConfirmations(
  db: SupabaseClient,
  scope: ConfirmationScope,
  ym: string,
): Promise<{ scanned: number; created: number; existing: number }> {
  const { startIso, endIso } = taipeiMonthBoundsUtc(ym);
  const result = await db
    .from("transactions")
    .select(TX_SELECT)
    .eq("organization_id", scope.organizationDbId)
    .eq("location_id", scope.locationDbId)
    .eq("status", "COMPLETED")
    .gte("completed_at", startIso)
    .lt("completed_at", endIso)
    .order("completed_at", { ascending: true })
    .limit(500);
  if (result.error) throw result.error;
  const txs = (result.data ?? []) as unknown as TxRow[];
  const { created, existing } = await insertConfirmations(db, txs);
  return { scanned: txs.length, created, existing };
}

/** Manager handled an ISSUE: back to PENDING so the customer can re-confirm. */
export async function reopenConfirmation(
  db: SupabaseClient,
  scope: ConfirmationScope,
  confirmationId: string,
  actorStaffId: string,
): Promise<boolean> {
  const updated = await db
    .from("customer_consumption_confirmations")
    .update({
      status: "PENDING",
      issue_note: null,
      responded_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", confirmationId)
    .eq("organization_id", scope.organizationDbId)
    .eq("location_id", scope.locationDbId)
    .eq("status", "ISSUE")
    .select("id");
  if (updated.error) throw updated.error;
  if (!Array.isArray(updated.data) || updated.data.length === 0) return false;
  const history = await db
    .from("customer_consumption_confirmation_history")
    .insert({
      confirmation_id: confirmationId,
      organization_id: scope.organizationDbId,
      location_id: scope.locationDbId,
      action: "REOPENED",
      actor_type: "STAFF",
      actor_id: actorStaffId,
    });
  if (history.error) throw history.error;
  return true;
}

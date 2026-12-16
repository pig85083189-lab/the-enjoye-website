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
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import {
  buildDetailSnapshot,
  parseCustomerConfirmationEnabled,
  resolveBookingServiceRoleConfig,
  taipeiMonthBoundsUtc,
  type ConfirmationEnsureOutcome,
  type CustomerConfirmationDiagnostics,
  type ConfirmationAppointmentSnapshot,
  type ConfirmationSourceTransaction,
  type ConfirmationStatus,
  type ConsumptionConfirmation,
  type ConsumptionDetailSnapshot,
} from "./domain";

export function isCustomerConfirmationEnabled(): boolean {
  return parseCustomerConfirmationEnabled(
    process.env.BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED,
  );
}

/**
 * Booking service_role client for confirmations. Falls back to the
 * COURSE_CMS_BOOKING_* pair that exists on Production when the primary
 * NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY pair does not;
 * origin and key role are verified in resolveBookingServiceRoleConfig.
 * Returns null (fail closed) when neither pair is usable.
 */
export function createBookingConfirmationClient(): SupabaseClient | null {
  if (typeof window !== "undefined") {
    throw new Error("Booking confirmation client is server-only");
  }
  const config = resolveBookingServiceRoleConfig(process.env);
  if (!config.configured || !config.url || !config.key) return null;
  return createClient(config.url, config.key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function errorCodeOf(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error) {
    const code = String((error as { code?: unknown }).code ?? "").trim();
    return code || undefined;
  }
  return undefined;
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

export interface InsertConfirmationsResult {
  created: number;
  existing: number;
  /** Completed transactions skipped because the customer has no app_id;
   *  a record with an empty customer_app_id is invisible in the member
   *  app and would block re-creation via the unique transaction id. */
  skippedMissingCustomerAppId: number;
  /** Existing invisible rows whose empty customer_app_id was repaired. */
  repairedCustomerAppId: number;
}

/** Insert PENDING confirmations for completed transactions; skip existing. */
async function insertConfirmations(
  db: SupabaseClient,
  txs: readonly TxRow[],
): Promise<InsertConfirmationsResult> {
  const completed = txs.filter((tx) => tx.status === "COMPLETED");
  const usable = completed.filter((tx) => tx.customer?.app_id?.trim());
  const skippedMissingCustomerAppId = completed.length - usable.length;
  if (!usable.length) {
    return {
      created: 0,
      existing: 0,
      skippedMissingCustomerAppId,
      repairedCustomerAppId: 0,
    };
  }

  // Repair rows created earlier with an empty customer_app_id (invisible
  // to the customer) now that the customer record has one.
  let repairedCustomerAppId = 0;
  const existingByTx = new Map<string, string>();
  for (let i = 0; i < usable.length; i += 200) {
    const found = await db
      .from("customer_consumption_confirmations")
      .select("source_transaction_id,customer_app_id")
      .in(
        "source_transaction_id",
        usable.slice(i, i + 200).map((tx) => tx.id),
      );
    if (found.error) throw found.error;
    for (const row of (found.data ?? []) as Record<string, unknown>[]) {
      existingByTx.set(
        String(row.source_transaction_id),
        String(row.customer_app_id ?? ""),
      );
    }
  }
  for (const tx of usable) {
    const appId = tx.customer?.app_id?.trim() ?? "";
    if (existingByTx.has(tx.id) && !existingByTx.get(tx.id)?.trim()) {
      const repaired = await db
        .from("customer_consumption_confirmations")
        .update({ customer_app_id: appId, updated_at: new Date().toISOString() })
        .eq("source_transaction_id", tx.id)
        .eq("customer_app_id", "")
        .select("id");
      if (repaired.error) throw repaired.error;
      if (Array.isArray(repaired.data) && repaired.data.length) {
        repairedCustomerAppId += 1;
      }
    }
  }

  const appointments = await appointmentSnapshots(db, usable);
  const rows = usable.map((tx) => ({
    organization_id: tx.organization_id,
    location_id: tx.location_id,
    customer_id: tx.customer_id,
    customer_app_id: tx.customer?.app_id?.trim() ?? "",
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
  return {
    created,
    existing: usable.length - created,
    skippedMissingCustomerAppId,
    repairedCustomerAppId,
  };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function findCompletedTransaction(
  db: SupabaseClient,
  draftAppId: string,
): Promise<
  | { tx: TxRow }
  | { code: "no_draft" | "no_transaction" | "draft_lookup_failed" | "transaction_lookup_failed"; errorCode?: string }
> {
  // draftId from checkout is the checkout_drafts app_id string; accept a
  // database uuid too so a caller passing the row id still resolves.
  let draft = await db
    .from("checkout_drafts")
    .select("id")
    .eq("app_id", draftAppId)
    .maybeSingle();
  if (draft.error) {
    return { code: "draft_lookup_failed", errorCode: errorCodeOf(draft.error) };
  }
  if (!draft.data?.id && UUID_RE.test(draftAppId)) {
    draft = await db
      .from("checkout_drafts")
      .select("id")
      .eq("id", draftAppId)
      .maybeSingle();
    if (draft.error) {
      return { code: "draft_lookup_failed", errorCode: errorCodeOf(draft.error) };
    }
  }
  if (draft.data?.id) {
    const tx = await db
      .from("transactions")
      .select(TX_SELECT)
      .eq("checkout_draft_id", draft.data.id)
      .eq("status", "COMPLETED")
      .order("completed_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (tx.error) {
      return {
        code: "transaction_lookup_failed",
        errorCode: errorCodeOf(tx.error),
      };
    }
    if (tx.data) return { tx: tx.data as unknown as TxRow };
  }
  // Some settle helpers key the transaction by the checkout app id
  // itself; fall back to that before declaring there is no transaction.
  const byAppId = await db
    .from("transactions")
    .select(TX_SELECT)
    .eq("app_id", draftAppId)
    .eq("status", "COMPLETED")
    .order("completed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (byAppId.error) {
    return {
      code: "transaction_lookup_failed",
      errorCode: errorCodeOf(byAppId.error),
    };
  }
  if (byAppId.data) return { tx: byAppId.data as unknown as TxRow };
  return { code: draft.data?.id ? "no_transaction" : "no_draft" };
}

/** Standalone ensure calls must prove an active checkout-capable staff
 *  membership in the transaction's own organization/location. */
async function verifyStaffForTransaction(
  db: SupabaseClient,
  tx: TxRow,
): Promise<boolean> {
  const org = await db
    .from("organizations")
    .select("app_id")
    .eq("id", tx.organization_id)
    .maybeSingle();
  const organizationAppId =
    typeof org.data?.app_id === "string" ? org.data.app_id.trim() : "";
  if (org.error || !organizationAppId) return false;
  const identity = await getAuthenticatedStaffMembership({
    organizationId: organizationAppId,
  });
  if (identity.status !== "ok" || !canCheckout(identity.membership)) {
    return false;
  }
  if (identity.membership.role.trim().toUpperCase() === "OWNER") return true;
  const loc = await db
    .from("locations")
    .select("app_id")
    .eq("id", tx.location_id)
    .maybeSingle();
  const locationAppId =
    typeof loc.data?.app_id === "string" ? loc.data.app_id.trim() : "";
  return Boolean(
    locationAppId && identity.membership.locationIds.includes(locationAppId),
  );
}

/**
 * Called after a successful settle. Best-effort by design: a confirmation
 * failure must never fail or roll back a completed checkout — the month
 * backfill in the back office is the safety net. Returns a fixed outcome
 * code for logging/response diagnostics; never throws.
 */
export async function ensureConfirmationForDraft(
  draftAppId: string,
  options?: { verifyStaff?: boolean },
): Promise<ConfirmationEnsureOutcome> {
  if (!isCustomerConfirmationEnabled()) return { code: "disabled" };
  try {
    const db = createBookingConfirmationClient();
    if (!db) return { code: "client_unavailable" };
    const found = await findCompletedTransaction(db, draftAppId);
    if (!("tx" in found)) return { code: found.code, errorCode: found.errorCode };
    if (options?.verifyStaff && !(await verifyStaffForTransaction(db, found.tx))) {
      return { code: "forbidden" };
    }
    if (!found.tx.customer?.app_id?.trim()) {
      return { code: "missing_customer_app_id" };
    }
    try {
      const { created } = await insertConfirmations(db, [found.tx]);
      return { code: created > 0 ? "created" : "existing" };
    } catch (error) {
      return { code: "insert_failed", errorCode: errorCodeOf(error) };
    }
  } catch (error) {
    return { code: "failed", errorCode: errorCodeOf(error) };
  }
}

export interface ConfirmationScope {
  organizationDbId: string;
  locationDbId: string;
}

/** Names/codes/timestamps only — safe to show in the back office. */
export async function getCustomerConfirmationDiagnostics(
  db: SupabaseClient | null,
  scope?: ConfirmationScope | null,
): Promise<CustomerConfirmationDiagnostics> {
  const rawEnv = process.env.BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED;
  const config = resolveBookingServiceRoleConfig(process.env);
  let latestConfirmationAt: string | null = null;
  let pendingCount: number | null = null;
  if (db && scope) {
    try {
      const latest = await db
        .from("customer_consumption_confirmations")
        .select("created_at")
        .eq("organization_id", scope.organizationDbId)
        .eq("location_id", scope.locationDbId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!latest.error && typeof latest.data?.created_at === "string") {
        latestConfirmationAt = latest.data.created_at;
      }
      const pending = await db
        .from("customer_consumption_confirmations")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", scope.organizationDbId)
        .eq("location_id", scope.locationDbId)
        .eq("status", "PENDING");
      if (!pending.error && typeof pending.count === "number") {
        pendingCount = pending.count;
      }
    } catch {
      // Diagnostics must never break the page; nulls mean unknown.
    }
  }
  return {
    generationEnabled: isCustomerConfirmationEnabled(),
    envState: !rawEnv?.trim()
      ? "missing"
      : isCustomerConfirmationEnabled()
        ? "enabled"
        : "not_enabled_value",
    clientConfigured: config.configured,
    clientSource: config.source,
    clientReason: config.reason,
    presentEnvNames: config.presentEnvNames,
    latestConfirmationAt,
    pendingCount,
  };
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
): Promise<
  { scanned: number } & InsertConfirmationsResult
> {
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
  const inserted = await insertConfirmations(db, txs);
  return { scanned: txs.length, ...inserted };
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

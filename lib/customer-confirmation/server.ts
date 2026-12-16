/**
 * Server-only 客人消費確認 (Booking project).
 *
 * Generation is fail-closed behind BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED=1
 * and the Booking SQL (2026-12-16-Booking-客人消費確認.sql). While either is
 * missing, checkout completes exactly as before and no record is written;
 * the back-office page reports unavailable instead of fake rows.
 *
 * Idempotency: one confirmation per Booking transaction
 * (unique source_transaction_id). Retrying the same settle or running
 * the month backfill never creates a duplicate and never resets a
 * status the customer already answered for that same completion.
 * Void + re-checkout creates a new transaction and therefore a new
 * PENDING record; if a settle path reuses the transaction row with a
 * new completion, the stale answered record is recreated as PENDING
 * (see planConfirmationGeneration). An empty customers.app_id never
 * blocks generation — the member site matches customer_id as well.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import {
  buildDetailSnapshot,
  parseCustomerConfirmationEnabled,
  planConfirmationGeneration,
  resolveBookingServiceRoleConfig,
  taipeiMonthBoundsUtc,
  type ConfirmationEnsureOutcome,
  type CustomerConfirmationDiagnostics,
  type ExistingConfirmationState,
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
  /** Existing answered/stale records refreshed to a fresh PENDING
   *  because the transaction completed again after a void. */
  recreated: number;
  existing: number;
  /** Completed transactions skipped because they carry no customer_id
   *  at all. An empty customer app_id is NOT skipped: the member site
   *  matches customer_id, so the record is visible to the customer. */
  skippedMissingCustomerId: number;
  /** Existing rows whose empty customer_app_id was backfilled. */
  repairedCustomerAppId: number;
}

interface ExistingRow extends ExistingConfirmationState {
  id: string;
  sourceTransactionId: string;
}

function existingRowOf(row: Record<string, unknown>): ExistingRow {
  const detail =
    row.detail && typeof row.detail === "object" && !Array.isArray(row.detail)
      ? (row.detail as ConsumptionDetailSnapshot)
      : null;
  return {
    id: String(row.id ?? ""),
    sourceTransactionId: String(row.source_transaction_id ?? ""),
    status: (["PENDING", "CONFIRMED", "ISSUE"].includes(String(row.status))
      ? String(row.status)
      : "PENDING") as ConfirmationStatus,
    customerAppId: String(row.customer_app_id ?? ""),
    completedAt: String(row.completed_at ?? ""),
    detail,
  };
}

/**
 * Create/refresh PENDING confirmations for completed transactions.
 * Per transaction the plan comes from planConfirmationGeneration:
 * create (new transaction — including void + re-checkout), existing
 * (same completion retried; answered status preserved), recreate
 * (same transaction completed again with a new snapshot), or skip
 * (not completed / no customer_id). Failures throw so callers surface
 * a fixed outcome code instead of silently leaving no member card.
 */
async function insertConfirmations(
  db: SupabaseClient,
  txs: readonly TxRow[],
): Promise<InsertConfirmationsResult> {
  const completed = txs.filter((tx) => tx.status === "COMPLETED");
  const usable = completed.filter((tx) => tx.customer_id?.trim());
  const result: InsertConfirmationsResult = {
    created: 0,
    recreated: 0,
    existing: 0,
    skippedMissingCustomerId: completed.length - usable.length,
    repairedCustomerAppId: 0,
  };
  if (!usable.length) return result;

  const existingByTx = new Map<string, ExistingRow>();
  for (let i = 0; i < usable.length; i += 200) {
    const found = await db
      .from("customer_consumption_confirmations")
      .select("id,source_transaction_id,status,customer_app_id,completed_at,detail")
      .in(
        "source_transaction_id",
        usable.slice(i, i + 200).map((tx) => tx.id),
      );
    if (found.error) throw found.error;
    for (const row of (found.data ?? []) as Record<string, unknown>[]) {
      const existing = existingRowOf(row);
      existingByTx.set(existing.sourceTransactionId, existing);
    }
  }

  const appointments = await appointmentSnapshots(db, usable);
  const createRows: Record<string, unknown>[] = [];
  for (const tx of usable) {
    const detail = buildDetailSnapshot(
      tx,
      tx.appointment_id ? appointments.get(tx.appointment_id) ?? null : null,
      "",
    );
    const existing = existingByTx.get(tx.id) ?? null;
    const plan = planConfirmationGeneration({
      transactionStatus: tx.status,
      customerId: tx.customer_id,
      detail,
      existing,
    });
    const appId = tx.customer?.app_id?.trim() ?? "";
    const row = {
      organization_id: tx.organization_id,
      location_id: tx.location_id,
      customer_id: tx.customer_id,
      customer_app_id: appId,
      source_transaction_id: tx.id,
      checkout_draft_id: tx.checkout_draft_id ?? null,
      appointment_id: tx.appointment_id,
      status: "PENDING",
      detail,
      completed_at: tx.completed_at,
    };
    if (plan.action === "create") {
      createRows.push(row);
      continue;
    }
    if (plan.action === "skip" || !existing) {
      // Unreachable for usable completed rows; count defensively so a
      // skipped row is visible in backfill feedback, never silent.
      result.skippedMissingCustomerId += 1;
      continue;
    }
    if (plan.action === "existing") {
      result.existing += 1;
      // Backfill the member number on older rows once the customer
      // record has one; never overwrite a non-empty value.
      if (appId && !existing.customerAppId.trim()) {
        const repaired = await db
          .from("customer_consumption_confirmations")
          .update({ customer_app_id: appId, updated_at: new Date().toISOString() })
          .eq("id", existing.id)
          .eq("customer_app_id", "")
          .select("id");
        if (repaired.error) throw repaired.error;
        if (Array.isArray(repaired.data) && repaired.data.length) {
          result.repairedCustomerAppId += 1;
        }
      }
      continue;
    }
    // recreate: the transaction completed again after a void (new
    // course/amount/completion). Refresh the same unique row to a
    // fresh PENDING so the customer sees the new consumption; the
    // old answer no longer counts. Conditional on the snapshot we
    // read, so a concurrent answer/recreate is not clobbered.
    const refreshed = await db
      .from("customer_consumption_confirmations")
      .update({
        ...row,
        issue_note: null,
        responded_at: null,
        confirmed_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id)
      .eq("status", existing.status)
      .eq("completed_at", existing.completedAt)
      .select("id");
    if (refreshed.error) throw refreshed.error;
    if (!Array.isArray(refreshed.data) || !refreshed.data.length) {
      result.existing += 1;
      continue;
    }
    result.recreated += 1;
    const history = await db
      .from("customer_consumption_confirmation_history")
      .insert({
        confirmation_id: existing.id,
        organization_id: tx.organization_id,
        location_id: tx.location_id,
        action: "REOPENED",
        actor_type: "STAFF",
        actor_id: "system-recheckout",
        note: plan.reason,
      });
    if (history.error) throw history.error;
  }

  if (createRows.length) {
    const inserted = await db
      .from("customer_consumption_confirmations")
      .upsert(createRows, {
        onConflict: "source_transaction_id",
        ignoreDuplicates: true,
      })
      .select("id");
    if (inserted.error) throw inserted.error;
    result.created = Array.isArray(inserted.data) ? inserted.data.length : 0;
    // Rows a concurrent settle inserted first count as existing.
    result.existing += createRows.length - result.created;
  }
  return result;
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
    // An empty customers.app_id （客人缺少會員編號） must not block
    // generation: the member site also matches customer_id. Only a
    // transaction with no customer at all cannot be shown to anyone.
    if (!found.tx.customer_id?.trim()) {
      return { code: "missing_customer_id" };
    }
    try {
      const { created, recreated } = await insertConfirmations(db, [found.tx]);
      return {
        code: created > 0 ? "created" : recreated > 0 ? "recreated" : "existing",
      };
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

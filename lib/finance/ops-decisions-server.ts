/**
 * Server-only 決策追蹤 read/write (Finance project tables).
 * The route validates membership/role/location and passes validated uuids;
 * the Finance service_role client bypasses RLS, so route checks are the
 * boundary and every query here is additionally scoped by
 * organization_id + location_id. No deletes: archive via status.
 * Missing tables => unavailable payload (fail closed, no fake rows).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isOpsDecisionsMissingTableError,
  unavailableDecisions,
  type OpsDecision,
  type OpsDecisionHistory,
  type OpsDecisionsPayload,
  type SaveDecisionInput,
} from "./ops-decisions";

export type OpsDecisionsScope = {
  organizationDbId: string;
  locationDbId: string;
  actorStaffId: string;
};

const DECISION_COLS =
  "id, organization_id, location_id, category, title, detail, owner_staff_id, due_ymd, status, metric_key, baseline_minor, baseline_label, source_diagnosis_id, created_by_staff_id, created_at, updated_at, row_version";
const HISTORY_COLS = "id, decision_id, action, note, actor_staff_id, created_at";
const LIMIT = 500;

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function toDecision(row: Row): OpsDecision {
  return {
    id: s(row.id),
    category: s(row.category),
    title: s(row.title),
    detail: s(row.detail),
    ownerStaffId: s(row.owner_staff_id),
    dueYmd: s(row.due_ymd) || null,
    status: (s(row.status) || "待辦") as OpsDecision["status"],
    metricKey: s(row.metric_key) || null,
    baselineMinor: n(row.baseline_minor),
    baselineLabel: s(row.baseline_label),
    sourceDiagnosisId: s(row.source_diagnosis_id) || null,
    createdByStaffId: s(row.created_by_staff_id),
    createdAt: s(row.created_at),
    updatedAt: s(row.updated_at),
    rowVersion: n(row.row_version) ?? 0,
  };
}

function toHistory(row: Row): OpsDecisionHistory {
  return {
    id: s(row.id),
    decisionId: s(row.decision_id),
    action: s(row.action),
    note: s(row.note),
    actorStaffId: s(row.actor_staff_id),
    createdAt: s(row.created_at),
  };
}

export async function listOpsDecisions(
  db: SupabaseClient,
  scope: OpsDecisionsScope,
): Promise<OpsDecisionsPayload> {
  const decisions = await db
    .from("finance_ops_decisions")
    .select(DECISION_COLS)
    .eq("organization_id", scope.organizationDbId)
    .eq("location_id", scope.locationDbId)
    .order("created_at", { ascending: false })
    .limit(LIMIT);
  if (decisions.error) {
    if (isOpsDecisionsMissingTableError(decisions.error)) return unavailableDecisions();
    throw Object.assign(new Error("決策追蹤讀取失敗"), { code: decisions.error.code });
  }
  const rows = (Array.isArray(decisions.data) ? decisions.data : []) as Row[];
  let history: OpsDecisionHistory[] = [];
  if (rows.length > 0) {
    const hist = await db
      .from("finance_ops_decision_history")
      .select(HISTORY_COLS)
      .eq("organization_id", scope.organizationDbId)
      .eq("location_id", scope.locationDbId)
      .order("created_at", { ascending: false })
      .limit(LIMIT);
    if (hist.error) {
      if (isOpsDecisionsMissingTableError(hist.error)) return unavailableDecisions();
      throw Object.assign(new Error("決策歷史讀取失敗"), { code: hist.error.code });
    }
    history = (Array.isArray(hist.data) ? hist.data : []).map((row) => toHistory(row as Row));
  }
  return {
    availability: "ready",
    decisions: rows.map(toDecision),
    history,
  };
}

export async function saveOpsDecision(
  db: SupabaseClient,
  scope: OpsDecisionsScope,
  input: SaveDecisionInput,
): Promise<OpsDecisionsPayload> {
  const payload = {
    category: input.category,
    title: input.title,
    detail: input.detail,
    owner_staff_id: input.ownerStaffId,
    due_ymd: input.dueYmd,
    status: input.status,
    metric_key: input.metricKey,
    baseline_minor: input.baselineMinor,
    baseline_label: input.baselineLabel,
    source_diagnosis_id: input.sourceDiagnosisId,
    updated_by_staff_id: scope.actorStaffId,
  };
  let decisionId = input.id ?? "";
  let action = "建立";
  if (input.id) {
    action = input.status === "已封存" ? "封存" : "更新";
    let query = db
      .from("finance_ops_decisions")
      .update(payload)
      .eq("id", input.id)
      .eq("organization_id", scope.organizationDbId)
      .eq("location_id", scope.locationDbId);
    if (input.rowVersion !== undefined) query = query.eq("row_version", input.rowVersion);
    const updated = await query.select(DECISION_COLS);
    if (updated.error) {
      if (isOpsDecisionsMissingTableError(updated.error)) return unavailableDecisions();
      throw Object.assign(new Error("決策更新失敗，未寫入"), { code: updated.error.code });
    }
    if (!Array.isArray(updated.data) || updated.data.length === 0) {
      throw Object.assign(
        new Error("決策已被其他人更新或不屬於本門市，請重新整理後再試。未寫入。"),
        { code: "OPS_DECISION_CONFLICT", status: 409 },
      );
    }
  } else {
    const inserted = await db
      .from("finance_ops_decisions")
      .insert({
        ...payload,
        organization_id: scope.organizationDbId,
        location_id: scope.locationDbId,
        created_by_staff_id: scope.actorStaffId,
      })
      .select(DECISION_COLS);
    if (inserted.error) {
      if (isOpsDecisionsMissingTableError(inserted.error)) return unavailableDecisions();
      throw Object.assign(new Error("決策建立失敗，未寫入"), { code: inserted.error.code });
    }
    const row = (Array.isArray(inserted.data) ? inserted.data[0] : null) as Row | null;
    decisionId = row ? s(row.id) : "";
  }
  if (decisionId) {
    const hist = await db.from("finance_ops_decision_history").insert({
      organization_id: scope.organizationDbId,
      location_id: scope.locationDbId,
      decision_id: decisionId,
      action,
      note: input.title,
      actor_staff_id: scope.actorStaffId,
    });
    if (hist.error && !isOpsDecisionsMissingTableError(hist.error)) {
      // Decision saved; history failure is surfaced, not hidden.
      throw Object.assign(
        new Error("決策已儲存，但歷史紀錄寫入失敗，請重新整理確認。"),
        { code: hist.error.code },
      );
    }
  }
  return listOpsDecisions(db, scope);
}

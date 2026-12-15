/**
 * 營運報表 2.0 決策追蹤 — shared types + validation (pure).
 * Storage: Finance tables finance_ops_decisions +
 * finance_ops_decision_history (see SQL file below). Until Jun runs that
 * SQL in the Finance project, the route fails closed with
 * availability:"unavailable" + needsSql — never fake rows.
 */
export const OPS_DECISIONS_SQL_FILE = "2026-12-15-Finance-營運報表決策追蹤.sql";
export const OPS_DECISIONS_UNAVAILABLE_MESSAGE =
  `決策追蹤尚未啟用：需先在 Finance Supabase 專案執行 ${OPS_DECISIONS_SQL_FILE}（一次一支）。目前不顯示假資料，也不會寫入。`;

export const OPS_DECISION_CATEGORIES = [
  "財務", "成本支出", "課程商品", "美容師", "會員經營", "活動成效", "營運效率", "目標預測", "其他",
] as const;
export type OpsDecisionCategory = (typeof OPS_DECISION_CATEGORIES)[number];

export const OPS_DECISION_STATUSES = ["待辦", "進行中", "待確認", "已完成", "已封存"] as const;
export type OpsDecisionStatus = (typeof OPS_DECISION_STATUSES)[number];

export type OpsDecision = {
  id: string;
  category: string;
  title: string;
  detail: string;
  ownerStaffId: string;
  dueYmd: string | null;
  status: OpsDecisionStatus;
  /** Metric key tracked automatically, e.g. netReceipts / refundRate. */
  metricKey: string | null;
  baselineMinor: number | null;
  baselineLabel: string;
  sourceDiagnosisId: string | null;
  createdByStaffId: string;
  createdAt: string;
  updatedAt: string;
  rowVersion: number;
};

export type OpsDecisionHistory = {
  id: string;
  decisionId: string;
  action: string;
  note: string;
  actorStaffId: string;
  createdAt: string;
};

export type OpsDecisionsPayload = {
  availability: "ready" | "unavailable";
  message?: string;
  needsSql?: boolean;
  sqlFile?: string;
  decisions: OpsDecision[];
  history: OpsDecisionHistory[];
};

export function unavailableDecisions(message = OPS_DECISIONS_UNAVAILABLE_MESSAGE): OpsDecisionsPayload {
  return {
    availability: "unavailable",
    message,
    needsSql: true,
    sqlFile: OPS_DECISIONS_SQL_FILE,
    decisions: [],
    history: [],
  };
}

export const OPS_METRIC_KEYS = [
  { key: "netReceipts", label: "淨實收" },
  { key: "realized", label: "已實現收入" },
  { key: "expense", label: "支出" },
  { key: "cashDelta", label: "營運淨現金流" },
  { key: "refundRate", label: "退款率" },
  { key: "transactionCount", label: "交易筆數" },
  { key: "customerCount", label: "消費客戶數" },
] as const;

export type SaveDecisionInput = {
  id?: string;
  category: OpsDecisionCategory;
  title: string;
  detail: string;
  ownerStaffId: string;
  dueYmd: string | null;
  status: OpsDecisionStatus;
  metricKey: string | null;
  baselineMinor: number | null;
  baselineLabel: string;
  sourceDiagnosisId: string | null;
  rowVersion?: number;
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function parseSaveDecisionInput(raw: unknown): SaveDecisionInput {
  const body = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const category = text(body.category, 20);
  if (!(OPS_DECISION_CATEGORIES as readonly string[]).includes(category)) {
    throw new Error("決策分類不正確");
  }
  const title = text(body.title, 120);
  if (!title) throw new Error("決策標題必填");
  const status = text(body.status, 10) || "待辦";
  if (!(OPS_DECISION_STATUSES as readonly string[]).includes(status)) {
    throw new Error("決策狀態不正確");
  }
  const dueYmd = text(body.dueYmd, 10);
  if (dueYmd && !YMD.test(dueYmd)) throw new Error("到期日格式不正確（YYYY-MM-DD）");
  const metricKey = text(body.metricKey, 40);
  if (metricKey && !OPS_METRIC_KEYS.some((row) => row.key === metricKey)) {
    throw new Error("追蹤指標不正確");
  }
  const baselineRaw = body.baselineMinor;
  const baselineMinor =
    typeof baselineRaw === "number" && Number.isFinite(baselineRaw)
      ? Math.round(baselineRaw)
      : null;
  const id = text(body.id, 40);
  if (id && !UUID.test(id)) throw new Error("決策 id 不正確");
  const rowVersion =
    typeof body.rowVersion === "number" && Number.isInteger(body.rowVersion) && body.rowVersion >= 0
      ? body.rowVersion
      : undefined;
  return {
    ...(id ? { id } : {}),
    category: category as OpsDecisionCategory,
    title,
    detail: text(body.detail, 2000),
    ownerStaffId: text(body.ownerStaffId, 100),
    dueYmd: dueYmd || null,
    status: status as OpsDecisionStatus,
    metricKey: metricKey || null,
    baselineMinor,
    baselineLabel: text(body.baselineLabel, 200),
    sourceDiagnosisId: text(body.sourceDiagnosisId, 100) || null,
    ...(rowVersion !== undefined ? { rowVersion } : {}),
  };
}

export function isOpsDecisionsMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = String((error as { code?: unknown }).code ?? "");
  if (code === "PGRST205" || code === "42P01" || code === "PGRST202") return true;
  const message = String((error as { message?: unknown }).message ?? "");
  return /finance_ops_decision/.test(message) &&
    /(does not exist|not find|schema cache)/i.test(message);
}

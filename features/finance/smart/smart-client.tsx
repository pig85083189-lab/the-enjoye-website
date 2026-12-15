"use client";

/**
 * Fetch client for the Smart Center contract routes:
 *   POST /api/staff/finance/analytics {organizationId, locationId, startYmd, endYmd}
 *   POST /api/staff/finance/settings  {organizationId, locationId, action, ...}
 * Missing finance_* tables / route not deployed yet => availability
 * "unavailable" + needsSql, so UI shows 「需先跑 SQL」 instead of fake zeros.
 * This file only talks to the routes; it never queries Supabase directly
 * (browser client is Booking/auth and cannot see Finance tables).
 */
import { useCallback, useEffect, useState } from "react";
import type { FinanceDateRange } from "@/lib/finance/domain";
import {
  unavailableCostCatalog,
  type CostCatalogKind,
  type CostCatalogPayload,
} from "@/lib/finance/cost-catalog";
import {
  derivePackageRemainingValueMinor,
  unavailableAnalytics,
  unavailableSettings,
  type SmartAnalyticsPayload,
  type SmartSettingsAction,
  type SmartSettingsPayload,
} from "@/lib/finance/smart-metrics";

export const SMART_SQL_NEEDED_MESSAGE =
  "財務設定資料表尚未建立，需先在 Finance Supabase 專案執行財務設定 SQL 後才能使用目標/預算/固定費用/成本/封存（目前不顯示假數字）。";

function looksLikeMissingTable(status: number, message: string): boolean {
  return (
    status === 404 ||
    status === 501 ||
    /42P01|PGRST205|PGRST202|does not exist|not exist|尚未建立|尚未啟用|needs?_?sql|missing.*table/i.test(
      message,
    )
  );
}

async function postJson(
  url: string,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> | null; error?: string }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: response.status, json };
  } catch (error) {
    return {
      status: 0,
      json: null,
      error: error instanceof Error ? error.message : "網路讀取失敗",
    };
  }
}

function messageOf(json: Record<string, unknown> | null, fallback: string): string {
  const raw = json?.message ?? json?.error;
  return typeof raw === "string" && raw.trim() ? raw : fallback;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

type Raw = Record<string, unknown>;
const raw = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const numOrUndef = (v: unknown): number | undefined => numOrNull(v) ?? undefined;

/**
 * Server list shape (smart-settings-server): settings / categories /
 * targets / budgets / recurring / postings / costVersions / monthlyCloses /
 * snapshots / truncated{...}; unavailable carries sqlFile. Aliases from the
 * contract shape (costs/closes) are also accepted.
 */
export function normalizeSettingsPayload(
  json: Record<string, unknown> | null,
  status: number,
): SmartSettingsPayload {
  if (!json || json.availability === "unavailable" || status >= 400) {
    const base = messageOf(json, "財務設定讀取失敗");
    const sqlFile = typeof json?.sqlFile === "string" ? json.sqlFile : null;
    const message = sqlFile ? `${base}（SQL 檔：${sqlFile}）` : base;
    const needsSql =
      json?.needsSql === true || Boolean(sqlFile) || looksLikeMissingTable(status, message);
    return unavailableSettings(needsSql ? `${SMART_SQL_NEEDED_MESSAGE}${sqlFile ? ` SQL 檔：${sqlFile}` : ""}` : message, needsSql);
  }
  const postings = asArray<Raw>(json.postings);
  const recurring = asArray<Raw>(json.recurring).map((row) => ({
    ...row,
    systemCode: typeof row.systemCode === "string" && row.systemCode ? row.systemCode : "OTHER",
    postedPeriodMonths: postings
      .filter((posting) => posting.recurringExpenseId === row.id)
      .map((posting) => String(posting.periodMonth)),
  }));
  const truncatedMap = raw(json.truncated);
  const truncated = Object.values(truncatedMap).some((v) => v === true);
  return {
    availability: "ready",
    message: truncated
      ? "財務設定清單已達載入上限（截斷），部分設定可能未顯示。"
      : typeof json.message === "string"
        ? json.message
        : undefined,
    needsSql: false,
    settings: (json.settings as SmartSettingsPayload["settings"]) ?? null,
    targets: asArray(json.targets),
    budgets: asArray(json.budgets),
    recurring: recurring as SmartSettingsPayload["recurring"],
    categories: asArray(json.categories),
    costs: asArray(json.costs ?? json.costVersions),
    closes: asArray(json.closes ?? json.monthlyCloses),
    snapshots: asArray(json.snapshots),
  };
}

function sectionOf<T>(
  value: unknown,
  map: (section: Raw) => T,
): { availability: "ready" | "unavailable"; message?: string; scope?: "location" | "organization"; data?: T } {
  const section = raw(value);
  const scope = section.scope === "organization" ? "organization" : section.scope === "location" ? "location" : undefined;
  if (section.availability !== "ready") {
    return {
      availability: "unavailable",
      scope,
      message: typeof section.message === "string" ? section.message : "此段分析資料不足",
    };
  }
  // Accept both contract shape ({data:{...}}) and server flat shape.
  const body = section.data && typeof section.data === "object" ? raw(section.data) : section;
  return { availability: "ready", scope, data: map(body) };
}

/**
 * Server analytics shape (smart-analytics): flat sections, availability
 * ready|partial|unavailable, liabilities{storedValue,packages},
 * activities{qualifications,wallet,redemptions,byActivity},
 * members{customerCountAsOfPeriodEnd,newInPeriod,bySource:Record,...}.
 */
export function normalizeAnalyticsPayload(
  json: Record<string, unknown> | null,
  status: number,
): SmartAnalyticsPayload {
  if (!json || status >= 400) {
    return unavailableAnalytics(messageOf(json, "進階分析讀取失敗（analytics route 尚未啟用或無權限）"));
  }
  const liabilities = sectionOf(json.liabilities, (body) => {
    if (body.storedValueBalanceMinor !== undefined || body.packageRemainingSessions !== undefined) {
      const sessions = numOrNull(body.packageRemainingSessions);
      return {
        ...(body as SmartAnalyticsPayload["liabilities"]["data"]),
        packageRemainingSessions: sessions,
        // Known 0 sessions => NT$0; unknown/positive without a proven
        // per-session price stays 資料不足 (null).
        packageRemainingValueMinor: derivePackageRemainingValueMinor(
          sessions,
          numOrNull(body.packageRemainingValueMinor),
        ),
      };
    }
    const stored = raw(body.storedValue);
    const packages = raw(body.packages);
    const closingSessions = numOrNull(packages.closingSessions);
    return {
      storedValueBalanceMinor: numOrNull(stored.closingBalanceMinor),
      storedValueUnassignedMinor: numOrNull(stored.unassignedPeriodDeltaMinor),
      packageRemainingSessions: closingSessions,
      packageRemainingValueMinor: derivePackageRemainingValueMinor(closingSessions, null),
      ticketOutstanding: null,
      pointsBalance: null,
      note: "套票有剩餘時價值未驗證（剩餘 0 堂為 NT$0），點數欄位未驗證；儲值為組織層級餘額",
    };
  });
  const activities = sectionOf(json.activities, (body) => {
    if (body.qualificationsIssued !== undefined) {
      return body as SmartAnalyticsPayload["activities"]["data"];
    }
    const qualifications = raw(body.qualifications);
    const wallet = raw(body.wallet);
    const redemptions = raw(body.redemptions);
    return {
      qualificationsIssued: numOrUndef(qualifications.createdInPeriod),
      qualificationsDrawn: numOrUndef(qualifications.drawnInPeriod),
      qualificationsPending: numOrUndef(raw(qualifications.byStatus).pending),
      ticketsIssued: numOrUndef(wallet.issuedInPeriod),
      ticketsRedeemed: numOrUndef(redemptions.redeemedInPeriod),
      ticketDiscountMinor: numOrUndef(redemptions.discountTotalMinor),
      byActivity: asArray<Raw>(body.byActivity).map((row) => ({
        name: String(row.name ?? ""),
        issued: numOrUndef(row.qualificationsCreatedInPeriod),
        drawn: undefined,
        redeemed: undefined,
        discountMinor: numOrUndef(row.redemptionDiscountMinor),
      })),
    };
  });
  if (liabilities.data && activities.availability === "ready") {
    const wallet = raw(raw(json.activities).wallet);
    liabilities.data.ticketOutstanding = numOrNull(wallet.availableNow);
  }
  return {
    availability:
      json.availability === "ready" || json.availability === "partial" ? "ready" : "unavailable",
    message: typeof json.message === "string" ? json.message : undefined,
    generatedAt: typeof json.generatedAt === "string" ? json.generatedAt : undefined,
    appointments: sectionOf(json.appointments, (body) => body as SmartAnalyticsPayload["appointments"]["data"]),
    treatments: sectionOf(json.treatments, (body) => body as SmartAnalyticsPayload["treatments"]["data"]),
    liabilities,
    activities,
    members: sectionOf(json.members, (body) => {
      if (body.totalCustomers !== undefined) {
        return body as SmartAnalyticsPayload["members"]["data"];
      }
      const bySource = raw(body.bySource);
      return {
        totalCustomers: numOrUndef(body.customerCountAsOfPeriodEnd),
        newCustomers: numOrUndef(body.newInPeriod),
        vipCustomers: numOrUndef(body.vipCount),
        bySource: Object.entries(bySource).map(([source, count]) => ({
          source,
          count: typeof count === "number" ? count : 0,
        })),
      };
    }),
    reconciliation: sectionOf(json.reconciliation, (body) => ({
      checks: asArray<Raw>(body.checks).map((row) => ({
        label: String(row.label ?? row.key ?? "檢查"),
        ok: typeof row.ok === "boolean" ? row.ok : null,
        note: typeof row.note === "string" ? row.note : typeof row.detail === "string" ? row.detail : undefined,
      })),
    })),
    truncation: (() => {
      const truncation = raw(json.truncation);
      return typeof truncation.truncated === "boolean"
        ? {
            truncated: truncation.truncated,
            message: Array.isArray(truncation.tables) && truncation.tables.length
              ? `截斷表：${truncation.tables.join("、")}`
              : undefined,
          }
        : undefined;
    })(),
  };
}

export async function fetchSmartAnalytics(input: {
  organizationId: string;
  locationId: string;
  range: FinanceDateRange;
}): Promise<SmartAnalyticsPayload> {
  const { status, json, error } = await postJson("/api/staff/finance/analytics", {
    organizationId: input.organizationId,
    locationId: input.locationId,
    startYmd: input.range.startYmd,
    endYmd: input.range.endYmd,
  });
  if (error) return unavailableAnalytics(`進階分析讀取失敗：${error}`);
  return normalizeAnalyticsPayload(json, status);
}

export async function fetchSmartSettings(input: {
  organizationId: string;
  locationId: string;
}): Promise<SmartSettingsPayload> {
  const { status, json, error } = await postJson("/api/staff/finance/settings", {
    organizationId: input.organizationId,
    locationId: input.locationId,
    action: "list",
  });
  if (error) return unavailableSettings(`財務設定讀取失敗：${error}`);
  return normalizeSettingsPayload(json, status);
}

export type SmartSettingsWriteResult = {
  ok: boolean;
  message: string;
  needsSql?: boolean;
  payload?: SmartSettingsPayload;
};

/** Write actions: OWNER/MANAGER enforced server-side; UI only surfaces it. */
export async function postSmartSettingsAction(input: {
  organizationId: string;
  locationId: string;
  action: Exclude<SmartSettingsAction, "list">;
  data?: Record<string, unknown>;
  idempotencyKey?: string;
  rowVersion?: number;
}): Promise<SmartSettingsWriteResult> {
  // Payload goes under `data`: spreading it at the top level would let a
  // saveSettings `settings` object be mistaken for the action payload by
  // the route, silently dropping cardFeeBps/targetBasis/etc.
  const { status, json, error } = await postJson("/api/staff/finance/settings", {
    organizationId: input.organizationId,
    locationId: input.locationId,
    action: input.action,
    data: {
      ...(input.data ?? {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.rowVersion !== undefined ? { rowVersion: input.rowVersion } : {}),
    },
  });
  if (error) return { ok: false, message: `寫入失敗，未變更資料：${error}` };
  if (status >= 400 || !json || json.availability === "unavailable") {
    const base = messageOf(json, "寫入失敗，未變更資料");
    const code = typeof json?.code === "string" ? json.code : "";
    const message = code && !base.includes(code) ? `${base}（錯誤代碼 ${code}）` : base;
    const needsSql = json?.needsSql === true || looksLikeMissingTable(status, message);
    return { ok: false, needsSql, message: needsSql ? SMART_SQL_NEEDED_MESSAGE : message };
  }
  // Write responses carry the single saved entity, not the full list;
  // only a list-shaped response may replace local settings state.
  const listShaped = ["targets", "budgets", "recurring", "categories"].some((key) =>
    Array.isArray(json[key]),
  );
  return {
    ok: true,
    message: messageOf(json, "已儲存"),
    payload: listShaped ? normalizeSettingsPayload(json, status) : undefined,
  };
}

export function newIdempotencyKey(prefix: string): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${random}`;
}

/* Hooks: `provided !== undefined` means the parent owns the data. */

export function useSmartAnalytics(input: {
  organizationId: string;
  locationId: string;
  range: FinanceDateRange;
  provided?: SmartAnalyticsPayload | null;
  enabled?: boolean;
}): { analytics: SmartAnalyticsPayload | null; loading: boolean; reload: () => void } {
  const [result, setResult] = useState<{ key: string; payload: SmartAnalyticsPayload } | null>(null);
  const [epoch, setEpoch] = useState(0);
  const provided = input.provided;
  const { organizationId, locationId } = input;
  const { startYmd, endYmd } = input.range;
  const enabled = input.enabled !== false && provided === undefined && Boolean(locationId);
  const key = `${organizationId}:${locationId}:${startYmd}:${endYmd}:${epoch}`;

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    void fetchSmartAnalytics({
      organizationId,
      locationId,
      range: { startYmd, endYmd },
    }).then((payload) => {
      if (!cancelled) setResult({ key, payload });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, organizationId, locationId, startYmd, endYmd, key]);

  const reload = useCallback(() => setEpoch((value) => value + 1), []);
  return {
    analytics: provided !== undefined ? provided : result?.key === key ? result.payload : null,
    loading: enabled && result?.key !== key,
    reload,
  };
}

export function useSmartSettings(input: {
  organizationId: string;
  locationId: string;
  provided?: SmartSettingsPayload | null;
  enabled?: boolean;
}): {
  settings: SmartSettingsPayload | null;
  loading: boolean;
  reload: () => void;
  applyPayload: (payload: SmartSettingsPayload) => void;
} {
  const [result, setResult] = useState<{ key: string; payload: SmartSettingsPayload } | null>(null);
  const [epoch, setEpoch] = useState(0);
  const provided = input.provided;
  const { organizationId, locationId } = input;
  const enabled = input.enabled !== false && provided === undefined && Boolean(locationId);
  const key = `${organizationId}:${locationId}:${epoch}`;

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    void fetchSmartSettings({ organizationId, locationId }).then((payload) => {
      if (!cancelled) setResult({ key, payload });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, organizationId, locationId, key]);

  const reload = useCallback(() => setEpoch((value) => value + 1), []);
  const applyPayload = useCallback(
    (payload: SmartSettingsPayload) => {
      setResult({ key, payload });
    },
    [key],
  );
  return {
    settings: provided !== undefined ? provided : result?.key === key ? result.payload : null,
    loading: enabled && result?.key !== key,
    reload,
    applyPayload,
  };
}

/**
 * Cost-setting catalog (existing 課程/產品/加購/套票) for the dropdown.
 * Section failures keep their real reason; never an empty-list disguise.
 */
export async function fetchCostCatalog(input: {
  organizationId: string;
  locationId: string;
}): Promise<CostCatalogPayload> {
  const { status, json, error } = await postJson(
    "/api/staff/finance/cost-catalog",
    { organizationId: input.organizationId, locationId: input.locationId },
  );
  if (error) return unavailableCostCatalog(`項目清單讀取失敗：${error}。可先手動輸入。`);
  const sections = raw(json?.sections);
  const kinds: CostCatalogKind[] = ["SERVICE", "PRODUCT", "ADDON", "PACKAGE"];
  const hasSections = kinds.every(
    (kind) => sections[kind] && typeof sections[kind] === "object",
  );
  if (!json || !hasSections) {
    return unavailableCostCatalog(
      `${messageOf(json, "項目清單讀取失敗")}。可先手動輸入。`,
    );
  }
  const payload = json as unknown as CostCatalogPayload;
  if (status >= 400 && payload.availability !== "unavailable") {
    return unavailableCostCatalog(
      `${messageOf(json, "項目清單讀取失敗")}。可先手動輸入。`,
    );
  }
  return payload;
}

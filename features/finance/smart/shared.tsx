"use client";

/**
 * Shared Smart Center UI: milk-tea boutique palette, hand-drawn SVG/CSS
 * charts (no new packages), mobile-safe (min-w-0 / wrap / inner scroll).
 * Unknown metrics render 資料不足 — never NT$0.
 */
import { useMemo, type ReactNode } from "react";
import { formatTwd } from "@/lib/commerce/money";
import type { FinanceDateRange } from "@/lib/finance/domain";
import {
  computeSmartMetrics,
  formatSmartPercent,
  INSUFFICIENT,
  type SmartAnalyticsPayload,
  type SmartInsight,
  type SmartMetric,
  type SmartMetrics,
  type SmartReconciliationCheck,
  type SmartSettingsPayload,
} from "@/lib/finance/smart-metrics";
import {
  downloadSmartExport,
  printSmartPage,
  type SmartExportTable,
} from "@/lib/finance/smart-export";
import type { FinanceRefundEvent } from "@/lib/finance/refund";
import type { FinanceWorkspaceContext } from "../FinanceWorkspace";
import { useSmartAnalytics, useSmartSettings } from "./smart-client";

export const SMART = {
  bg: "#FAF6F0",
  card: "#FFFDF9",
  border: "#EADFD2",
  text: "#4A3F38",
  muted: "#9A8B7F",
  primary: "#8A6D5A",
  gold: "#C4A06A",
  rose: "#C9797D",
  sage: "#5C7F66",
  danger: "#B15B5B",
  soft: "#F3EAE0",
} as const;

export const SMART_CHART_COLORS = [
  "#C9797D",
  "#C4A06A",
  "#8A6D5A",
  "#A98B8E",
  "#7A8B9A",
  "#C9C0B8",
  "#5C7F66",
  "#D8BFA8",
];

export type SmartPageProps = {
  ctx: FinanceWorkspaceContext;
  /**
   * undefined = auto-fetch from contract route; null = parent says
   * unavailable/not provided; object = use as-is.
   */
  analytics?: SmartAnalyticsPayload | null;
  settings?: SmartSettingsPayload | null;
  /** Write permission for settings actions; defaults to ctx.canCreateExpense. */
  canWrite?: boolean;
  /**
   * All loaded refunds. ctx.scopedRefunds only covers ctx.range, so preset
   * ranges beyond it need this; without it those ranges honestly show
   * refund/net as 資料不足 instead of under-deducting.
   */
  allRefunds?: FinanceRefundEvent[];
};

export function refundRangeLimited(
  props: SmartPageProps,
  range: FinanceDateRange,
): boolean {
  if (props.allRefunds) return false;
  return range.startYmd < props.ctx.range.startYmd || range.endYmd > props.ctx.range.endYmd;
}

export function useSmartData(
  props: SmartPageProps,
  range: FinanceDateRange,
  staffId?: string | null,
): {
  metrics: SmartMetrics;
  analytics: SmartAnalyticsPayload | null;
  settings: SmartSettingsPayload | null;
  loading: boolean;
  reloadSettings: () => void;
  applySettings: (payload: SmartSettingsPayload) => void;
  canWrite: boolean;
} {
  const { ctx } = props;
  const analyticsState = useSmartAnalytics({
    organizationId: ctx.organizationId,
    locationId: ctx.locationId,
    range,
    provided: props.analytics,
  });
  const settingsState = useSmartSettings({
    organizationId: ctx.organizationId,
    locationId: ctx.locationId,
    provided: props.settings,
  });
  const settings = settingsState.settings;
  const limited = refundRangeLimited(props, range);
  const metrics = useMemo(
    () =>
      computeSmartMetrics({
        transactions: ctx.transactions,
        expenses: ctx.allExpenses,
        refunds: props.allRefunds ?? ctx.scopedRefunds,
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        range,
        refundAvailability: limited ? "unavailable" : ctx.refundAvailability,
        expenseAvailability: ctx.expenseAvailability,
        storedValueAvailability: ctx.storedValueAvailability,
        staffId: staffId ?? null,
        staffNameById: ctx.staffNameById,
        customerNameById: Object.fromEntries(ctx.customers.map((row) => [row.id, row.name])),
        costs: settings?.availability === "ready" ? settings.costs : null,
        cardFeeBps: settings?.settings?.cardFeeBps ?? null,
        truncated:
          ctx.truncation.expenses || ctx.truncation.refunds || ctx.truncation.storedValue,
      }),
    [ctx, range, staffId, settings, props.allRefunds, limited],
  );
  return {
    metrics,
    analytics: analyticsState.analytics,
    settings,
    loading: analyticsState.loading || settingsState.loading,
    reloadSettings: settingsState.reload,
    applySettings: settingsState.applyPayload,
    canWrite: props.canWrite ?? ctx.canCreateExpense,
  };
}

export function SmartShell({ children }: { children: ReactNode }) {
  return (
    <div
      className="smart-print-root min-w-0 space-y-4 overflow-x-hidden"
      style={{ color: SMART.text }}
    >
      <style>{`@media print { body * { visibility: hidden; } .smart-print-root, .smart-print-root * { visibility: visible; } .smart-print-root { position: absolute; inset: 0; } .smart-no-print { display: none !important; } }`}</style>
      {children}
    </div>
  );
}

export function SmartCard({
  title,
  subtitle,
  children,
  action,
}: {
  title?: string;
  subtitle?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section
      className="h-full min-w-0 rounded-3xl border p-4 shadow-[0_2px_14px_rgba(138,109,90,0.07)]"
      style={{ background: SMART.card, borderColor: SMART.border }}
    >
      {title ? (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="break-words text-base font-semibold">{title}</h2>
            {subtitle ? (
              <p className="mt-0.5 break-words text-[12px]" style={{ color: SMART.muted }}>
                {subtitle}
              </p>
            ) : null}
          </div>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Advanced content stays available, but out of the daily view. */
export function SmartDetails({
  title,
  subtitle,
  children,
  defaultOpen = false,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <details
      open={defaultOpen || undefined}
      className="group min-w-0 rounded-3xl border"
      style={{ background: SMART.card, borderColor: SMART.border }}
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block break-words text-sm font-semibold">{title}</span>
          {subtitle ? (
            <span className="mt-0.5 block break-words text-[12px]" style={{ color: SMART.muted }}>
              {subtitle}
            </span>
          ) : null}
        </span>
        <span aria-hidden className="shrink-0 text-sm" style={{ color: SMART.muted }}>
          <span className="group-open:hidden">展開</span>
          <span className="hidden group-open:inline">收合</span>
        </span>
      </summary>
      <div className="min-w-0 space-y-4 border-t px-4 py-4" style={{ borderColor: SMART.border }}>
        {children}
      </div>
    </details>
  );
}

export function MetricText({
  metric,
  className = "",
}: {
  metric: SmartMetric;
  className?: string;
}) {
  if (metric.valueMinor === null) {
    return (
      <span className={className} style={{ color: SMART.muted }}>
        {INSUFFICIENT}
      </span>
    );
  }
  return <span className={`tabular-nums ${className}`}>{formatTwd(metric.valueMinor)}</span>;
}

export function SmartKpi({
  label,
  metric,
  hint,
  comparisonLabel,
  tone,
  format = "money",
}: {
  label: string;
  metric: SmartMetric;
  hint?: string;
  comparisonLabel?: string;
  tone?: "primary" | "expense" | "delta";
  format?: "money" | "count" | "percentBps";
}) {
  const color =
    metric.valueMinor === null
      ? SMART.muted
      : tone === "expense"
        ? SMART.danger
        : tone === "delta"
          ? SMART.sage
          : tone === "primary"
            ? SMART.primary
            : SMART.text;
  return (
    <div
      className="flex min-h-[92px] min-w-0 flex-col rounded-3xl border p-4"
      style={{ background: SMART.card, borderColor: SMART.border }}
    >
      <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
        {label}
      </p>
      <p
        className="mt-2 break-words text-[20px] font-semibold leading-7 tabular-nums"
        style={{ color }}
      >
        {metric.valueMinor === null
          ? INSUFFICIENT
          : format === "count"
            ? `${metric.valueMinor} 筆`
            : format === "percentBps"
              ? `${(metric.valueMinor / 100).toFixed(1)}%`
              : formatTwd(metric.valueMinor)}
      </p>
      {metric.note || hint ? (
        <p className="mt-1 break-words text-[12px] leading-5" style={{ color: SMART.muted }}>
          {hint ?? metric.note}
        </p>
      ) : null}
      {comparisonLabel ? (
        <p className="mt-1 break-words text-[12px]" style={{ color: SMART.gold }}>
          {comparisonLabel}
        </p>
      ) : null}
    </div>
  );
}

export function SmartBanner({
  level = "warn",
  children,
}: {
  level?: "warn" | "alert" | "info";
  children: ReactNode;
}) {
  const palette =
    level === "alert"
      ? { bg: "#F9ECEC", border: "#E4C4C4", text: SMART.danger }
      : level === "info"
        ? { bg: SMART.soft, border: SMART.border, text: SMART.primary }
        : { bg: "#FBF3E4", border: "#EBD9B4", text: "#8A6D3B" };
  return (
    <div
      role="status"
      className="min-w-0 break-words rounded-2xl border px-4 py-3 text-sm leading-6"
      style={{ background: palette.bg, borderColor: palette.border, color: palette.text }}
    >
      {children}
    </div>
  );
}

export function SettingsUnavailableBanner({
  settings,
  loading,
}: {
  settings: SmartSettingsPayload | null;
  loading?: boolean;
}) {
  if (loading && !settings) return <SmartBanner level="info">財務設定讀取中…</SmartBanner>;
  if (!settings) {
    return <SmartBanner>進階設定目前無法讀取，日常數字不受影響。</SmartBanner>;
  }
  if (settings.availability === "ready") return null;
  return (
    <SmartBanner level={settings.needsSql ? "alert" : "warn"}>
      {settings.needsSql ? "進階設定尚未啟用，日常數字不受影響。" : settings.message ?? "進階設定目前不可用，日常數字不受影響。"}
    </SmartBanner>
  );
}

export function SmartTabs<T extends string>({
  tabs,
  value,
  onChange,
  ariaLabel,
}: {
  tabs: Array<{ id: T; label: string }>;
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="smart-no-print flex min-w-0 gap-2 overflow-x-auto pb-1"
    >
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className="min-h-11 shrink-0 rounded-full border px-4 text-sm font-medium"
            style={
              active
                ? { background: SMART.primary, borderColor: SMART.primary, color: "#FFFDF9" }
                : { background: SMART.card, borderColor: SMART.border, color: SMART.text }
            }
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

export function SmartButton({
  children,
  onClick,
  disabled,
  variant = "soft",
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: "primary" | "soft" | "outline";
  /** Form submit buttons must pass "submit"; default stays "button". */
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className="smart-no-print min-h-11 shrink-0 rounded-full border px-4 text-sm font-medium disabled:opacity-50"
      style={
        variant === "primary"
          ? { background: SMART.primary, borderColor: SMART.primary, color: "#FFFDF9" }
          : variant === "outline"
            ? { background: "transparent", borderColor: SMART.border, color: SMART.text }
            : { background: SMART.soft, borderColor: SMART.border, color: SMART.primary }
      }
    >
      {children}
    </button>
  );
}

export function ExportButtons({ table }: { table: SmartExportTable }) {
  return (
    <div className="smart-no-print flex flex-wrap gap-2">
      <SmartButton onClick={() => downloadSmartExport(table, "csv")}>CSV</SmartButton>
      <SmartButton onClick={() => downloadSmartExport(table, "xls")}>Excel</SmartButton>
      <SmartButton onClick={() => printSmartPage()}>列印 / PDF</SmartButton>
    </div>
  );
}

export function ProgressBar({ ratio, label }: { ratio: number | null; label?: string }) {
  if (ratio === null || !Number.isFinite(ratio)) {
    return <span style={{ color: SMART.muted }}>{INSUFFICIENT}</span>;
  }
  const pct = Math.max(0, Math.min(100, ratio * 100));
  return (
    <div className="min-w-0">
      <div
        className="h-2.5 w-full overflow-hidden rounded-full"
        style={{ background: SMART.soft }}
        role="progressbar"
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label}
      >
        <div
          className="h-full rounded-full"
          style={{
            width: `${pct}%`,
            background: ratio > 1 ? SMART.danger : ratio >= 0.8 ? SMART.gold : SMART.sage,
          }}
        />
      </div>
      <p className="mt-1 text-[12px] tabular-nums" style={{ color: SMART.muted }}>
        {formatSmartPercent(ratio)}
      </p>
    </div>
  );
}

export function BarList({
  rows,
  emptyText = "此期間尚無資料",
}: {
  rows: Array<{ key: string; label: string; amountMinor: number; share?: number; hint?: string }>;
  emptyText?: string;
}) {
  const visibleRows = rows.filter((row) => row.amountMinor !== 0);
  const max = Math.max(0, ...visibleRows.map((row) => Math.abs(row.amountMinor)));
  if (visibleRows.length === 0) {
    return (
      <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>
        {emptyText}
      </p>
    );
  }
  return (
    <ul className="min-w-0 space-y-3">
      {visibleRows.map((row, index) => (
        <li key={row.key} className="min-w-0">
          <div className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 break-words">{row.label}</span>
            <span className="shrink-0 tabular-nums">
              {formatTwd(row.amountMinor)}
              {row.share !== undefined ? (
                <span style={{ color: SMART.muted }}> · {formatSmartPercent(row.share)}</span>
              ) : null}
            </span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full" style={{ background: SMART.soft }}>
            <div
              className="h-full rounded-full"
              style={{
                width: max > 0 ? `${(Math.abs(row.amountMinor) / max) * 100}%` : "0%",
                background: SMART_CHART_COLORS[index % SMART_CHART_COLORS.length],
              }}
            />
          </div>
          {row.hint ? (
            <p className="mt-0.5 break-words text-[12px]" style={{ color: SMART.muted }}>
              {row.hint}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function DonutChart({
  rows,
  totalLabel,
}: {
  rows: Array<{ key: string; label: string; amountMinor: number; share: number }>;
  totalLabel: string;
}) {
  const positive = rows.filter((row) => row.amountMinor > 0);
  const total = positive.reduce((sum, row) => sum + row.amountMinor, 0);
  if (total <= 0) {
    return (
      <div className="flex min-h-40 min-w-0 flex-col items-center justify-center gap-3 text-center">
        <div
          aria-label={`${totalLabel} ${formatTwd(0)}`}
          className="relative h-32 w-32 shrink-0 rounded-full"
          style={{ background: SMART.soft }}
        >
          <div
            className="absolute inset-[22px] flex flex-col items-center justify-center rounded-full"
            style={{ background: SMART.card }}
          >
            <span className="text-[11px]" style={{ color: SMART.muted }}>{totalLabel}</span>
            <span className="text-sm font-semibold tabular-nums">{formatTwd(0)}</span>
          </div>
        </div>
        <p className="text-sm" style={{ color: SMART.muted }}>本期尚無資料</p>
      </div>
    );
  }
  const stops = positive.map((row, index) => {
    const start =
      (positive.slice(0, index).reduce((sum, r) => sum + r.amountMinor, 0) / total) * 360;
    const end = start + (row.amountMinor / total) * 360;
    return `${SMART_CHART_COLORS[index % SMART_CHART_COLORS.length]} ${start}deg ${end}deg`;
  });
  return (
    <div className="flex min-w-0 flex-col items-center gap-4 min-[640px]:flex-row">
      <div
        aria-label={`${totalLabel} ${formatTwd(total)}`}
        className="relative h-40 w-40 shrink-0 rounded-full"
        style={{ background: `conic-gradient(${stops.join(",")})` }}
      >
        <div
          className="absolute inset-[26px] flex flex-col items-center justify-center rounded-full text-center"
          style={{ background: SMART.card }}
        >
          <span className="text-[11px]" style={{ color: SMART.muted }}>
            {totalLabel}
          </span>
          <span className="break-words px-2 text-sm font-semibold tabular-nums">
            {formatTwd(total)}
          </span>
        </div>
      </div>
      <ul className="min-w-0 flex-1 space-y-2 text-sm">
        {positive.map((row, index) => (
          <li key={row.key} className="flex min-w-0 items-baseline justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ background: SMART_CHART_COLORS[index % SMART_CHART_COLORS.length] }}
              />
              <span className="break-words">{row.label}</span>
            </span>
            <span className="shrink-0 tabular-nums">
              {formatTwd(row.amountMinor)}{" "}
              <span style={{ color: SMART.muted }}>{formatSmartPercent(row.share)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Hand-drawn SVG trend with a real zero line (negative days stay visible). */
export function TrendSvg({
  points,
  summary,
}: {
  points: Array<{ label: string; netMinor: number | null; expenseMinor: number | null }>;
  summary: string;
}) {
  const width = 640;
  const height = 220;
  const pad = 28;
  const values = points.flatMap((row) =>
    [row.netMinor, row.expenseMinor].filter((v): v is number => v !== null),
  );
  if (points.length === 0 || values.length === 0) {
    return (
      <p className="py-8 text-center text-sm" style={{ color: SMART.muted }}>
        {INSUFFICIENT}：逐日淨實收/支出未知或無資料
      </p>
    );
  }
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const x = (index: number) =>
    points.length === 1 ? width / 2 : pad + (index * (width - pad * 2)) / (points.length - 1);
  const y = (value: number) => pad + ((max - value) / span) * (height - pad * 2);
  const line = (pick: (row: (typeof points)[number]) => number | null) =>
    points
      .map((row, index) => {
        const value = pick(row);
        return value === null ? null : `${x(index)},${y(value)}`;
      })
      .filter(Boolean)
      .join(" ");
  const labelEvery = Math.max(1, Math.ceil(points.length / 6));
  return (
    <figure className="min-w-0">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full max-w-full"
        role="img"
        aria-label={summary}
      >
        <line x1={pad} x2={width - pad} y1={y(0)} y2={y(0)} stroke={SMART.border} strokeWidth="1.5" />
        <polyline points={line((row) => row.netMinor)} fill="none" stroke={SMART.rose} strokeWidth="2.5" strokeLinejoin="round" />
        <polyline points={line((row) => row.expenseMinor)} fill="none" stroke={SMART.gold} strokeWidth="2.5" strokeLinejoin="round" />
        {points.map((row, index) =>
          index % labelEvery === 0 || index === points.length - 1 ? (
            <text key={row.label + index} x={x(index)} y={height - 6} textAnchor="middle" fontSize="11" fill={SMART.muted}>
              {row.label}
            </text>
          ) : null,
        )}
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-4 text-[12px]" style={{ color: SMART.muted }}>
        <span>— 逐日淨實收</span>
        <span>— 逐日支出</span>
        <span className="break-words">{summary}</span>
      </figcaption>
    </figure>
  );
}

export function InsightList({ insights }: { insights: SmartInsight[] }) {
  return (
    <ul className="min-w-0 space-y-2">
      {insights.map((row) => (
        <li
          key={row.id}
          className="min-w-0 break-words rounded-2xl border px-3 py-2.5 text-sm leading-6"
          style={{
            borderColor: SMART.border,
            background:
              row.level === "alert" ? "#F9ECEC" : row.level === "warn" ? "#FBF3E4" : SMART.soft,
          }}
        >
          <strong>{row.title}：</strong>
          {row.detail}
        </li>
      ))}
    </ul>
  );
}

export function ReconciliationList({ checks }: { checks: SmartReconciliationCheck[] }) {
  return (
    <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
      {checks.map((row) => (
        <li key={row.label} className="flex min-w-0 flex-wrap items-baseline justify-between gap-2 py-2.5 text-sm">
          <span className="min-w-0 break-words">
            <span
              aria-hidden
              style={{ color: row.ok === null ? SMART.gold : row.ok ? SMART.sage : SMART.danger }}
            >
              {row.ok === null ? "？ " : row.ok ? "✓ " : "✕ "}
            </span>
            {row.label}
            {row.note ? (
              <span className="block text-[12px]" style={{ color: SMART.muted }}>
                {row.note}
              </span>
            ) : null}
          </span>
          <span className="shrink-0 tabular-nums" style={{ color: SMART.muted }}>
            {row.ok === null
              ? INSUFFICIENT
              : row.diffMinor === 0
                ? "一致"
                : `差 ${formatTwd(row.diffMinor ?? 0)}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function SmartTable({
  headers,
  children,
  emptyText,
  isEmpty,
}: {
  headers: string[];
  children: ReactNode;
  emptyText?: string;
  isEmpty?: boolean;
}) {
  return (
    <div className="min-w-0 overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-sm">
        <thead>
          <tr style={{ color: SMART.muted }}>
            {headers.map((header) => (
              <th key={header} className="whitespace-nowrap px-3 py-2 text-[12px] font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {isEmpty ? (
            <tr>
              <td colSpan={headers.length} className="px-3 py-8 text-center" style={{ color: SMART.muted }}>
                {emptyText ?? "尚無資料"}
              </td>
            </tr>
          ) : (
            children
          )}
        </tbody>
      </table>
    </div>
  );
}

export const smartInputClass =
  "min-h-11 w-full min-w-0 rounded-2xl border bg-[#FFFDF9] px-3 text-sm";
export const smartInputStyle = { borderColor: SMART.border, color: SMART.text } as const;

export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[12px]" style={{ color: SMART.muted }}>
        {label}
      </span>
      {children}
    </label>
  );
}

export function rangeLabel(range: FinanceDateRange): string {
  return range.startYmd === range.endYmd
    ? range.startYmd
    : `${range.startYmd} ~ ${range.endYmd}`;
}

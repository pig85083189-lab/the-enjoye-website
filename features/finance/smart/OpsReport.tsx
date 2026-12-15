"use client";

/**
 * 營運報表 2.0 — 總覽 + 十入口（財務損益/成本支出/課程商品/美容師績效/
 * 會員經營/活動成效/營運效率/目標與預測/經營診斷/決策追蹤）。
 * Reuses Smart Center metrics/analytics/settings; unknown = 資料不足+原因，
 * never NT$0. Staff amounts are 經手人歸屬， not beautician performance,
 * never a payroll basis. Activity/member numbers never claim causality and
 * never double-count revenue already in the P&L.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import { EXTERNAL_PAYMENT_METHODS, type Transaction } from "@/lib/commerce/domain";
import type { FinanceDateRange } from "@/lib/finance/domain";
import {
  monthRangeContaining,
  taipeiYmdFromInstant,
  addDaysYmd,
} from "@/lib/finance/period";
import {
  breakEven,
  computeSmartMetrics,
  formatSmartPercent,
  monthlyRowsForYear,
  previousEqualRange,
  targetProgress,
  variableCostRatio,
  yearAgoRange,
  type SmartMetrics,
} from "@/lib/finance/smart-metrics";
import {
  OPS_PRESETS,
  OPS_QUADRANT_LABEL,
  cashWaterfall,
  classifyQuadrant,
  completenessRows,
  deltaLabel,
  diagnose,
  expenseByBehavior,
  forecast,
  itemDetails,
  median,
  memberStats,
  per100Allocation,
  rangeDays,
  readingFocus,
  resolveOpsPreset,
  scopedCompleted,
  targetProfitRevenue,
  type OpsCompareMode,
  type OpsItemDetail,
  type OpsPreset,
} from "@/lib/finance/ops-report";
import {
  OPS_DECISION_CATEGORIES,
  OPS_DECISION_STATUSES,
  OPS_METRIC_KEYS,
  type OpsDecision,
  type OpsDecisionsPayload,
} from "@/lib/finance/ops-decisions";
import type { SmartExportTable } from "@/lib/finance/smart-export";
import { CardFeeSettingsEntry, SmartSettingsPanel } from "./settings-panel";
import {
  BarList,
  DonutChart,
  ExportButtons,
  Field,
  InsightList,
  ProgressBar,
  ReconciliationList,
  SMART,
  SettingsUnavailableBanner,
  SmartBanner,
  SmartButton,
  SmartCard,
  SmartDetails,
  SmartKpi,
  SmartShell,
  SmartTable,
  SmartTabs,
  TrendSvg,
  rangeLabel,
  smartInputClass,
  smartInputStyle,
  useSmartData,
  type SmartPageProps,
} from "./shared";

type OpsTab =
  | "home" | "pnl" | "cost" | "items" | "staff" | "members"
  | "activities" | "efficiency" | "forecast" | "diagnosis" | "decisions";

const TABS: Array<{ id: OpsTab; label: string }> = [
  { id: "home", label: "總覽" },
  { id: "pnl", label: "財務損益" },
  { id: "cost", label: "成本支出" },
  { id: "items", label: "課程商品" },
  { id: "staff", label: "美容師績效" },
  { id: "members", label: "會員經營" },
  { id: "activities", label: "活動成效" },
  { id: "efficiency", label: "營運效率" },
  { id: "forecast", label: "目標與預測" },
  { id: "diagnosis", label: "經營診斷" },
  { id: "decisions", label: "決策追蹤" },
];

const money = (v: number | null | undefined) =>
  v === null || v === undefined ? "資料不足" : formatTwd(v);
const pct = (v: number | null | undefined) =>
  v === null || v === undefined ? "資料不足" : formatSmartPercent(v);
const num = (v: number | null | undefined, suffix = "") =>
  v === null || v === undefined ? "資料不足" : `${Math.round(v).toLocaleString("zh-TW")}${suffix}`;

function Unavailable({ what, reason }: { what: string; reason?: string }) {
  return (
    <div className="flex min-h-32 flex-col items-center justify-center gap-1 px-2 text-center">
      <p className="text-sm" style={{ color: SMART.muted }}>{what}資料不足</p>
      {reason ? (
        <p className="max-w-full break-words text-[12px] leading-5" style={{ color: SMART.muted }}>
          {reason}
        </p>
      ) : null}
    </div>
  );
}

function Row({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <li className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1 text-sm">
      <span className="min-w-0 break-words" style={{ color: SMART.muted }}>{label}</span>
      <span className="min-w-0 break-words text-right font-medium tabular-nums">
        {value}
        {hint ? <span className="block text-[12px] font-normal" style={{ color: SMART.muted }}>{hint}</span> : null}
      </span>
    </li>
  );
}

/** Horizontal waterfall / allocation bars (real values only). */
function StepBars({ steps }: { steps: Array<{ key: string; label: string; valueMinor: number | null; kind?: string }> }) {
  const known = steps.filter((s) => s.valueMinor !== null);
  if (known.length === 0) return <Unavailable what="圖表" reason="本期數字資料不足，不畫假圖。" />;
  const max = Math.max(...known.map((s) => Math.abs(s.valueMinor!)), 1);
  return (
    <ul className="min-w-0 space-y-2">
      {steps.map((step) => (
        <li key={step.key} className="min-w-0 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span style={{ color: SMART.muted }}>{step.label}</span>
            <span className="font-medium tabular-nums">{money(step.valueMinor)}</span>
          </div>
          <div className="mt-1 h-2.5 w-full overflow-hidden rounded-full" style={{ background: SMART.soft }}>
            {step.valueMinor !== null ? (
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.max(2, (Math.abs(step.valueMinor) / max) * 100)}%`,
                  background:
                    step.valueMinor < 0 ? SMART.rose : step.kind === "total" ? SMART.primary : SMART.sage,
                }}
              />
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

function collectedOf(tx: Transaction): number {
  return tx.payments
    .filter((p) => EXTERNAL_PAYMENT_METHODS.includes(p.method))
    .reduce((sum, p) => sum + p.amount, 0);
}

export function OpsReport(props: SmartPageProps) {
  const { ctx } = props;
  const todayYmd = taipeiYmdFromInstant(new Date());
  const [preset, setPreset] = useState<OpsPreset>("month");
  const [custom, setCustom] = useState<FinanceDateRange>(() => monthRangeContaining(todayYmd));
  const [compareMode, setCompareMode] = useState<OpsCompareMode>("prev");
  const [tab, setTab] = useState<OpsTab>("home");
  const [trendMonths, setTrendMonths] = useState<6 | 12>(6);
  const [decisionSeed, setDecisionSeed] = useState<{
    category: string; title: string; detail: string; sourceDiagnosisId: string;
  } | null>(null);

  const range = useMemo(
    () => resolveOpsPreset(preset, todayYmd, custom),
    [preset, todayYmd, custom],
  );
  const compareRange = useMemo(
    () =>
      compareMode === "prev"
        ? previousEqualRange(range)
        : compareMode === "yearAgo"
          ? yearAgoRange(range)
          : null,
    [compareMode, range],
  );
  const compareLabel = compareMode === "yearAgo" ? "去年同期" : "上期";

  const data = useSmartData(props, range);
  const { metrics: m, analytics, settings } = data;

  const metricsFor = useCallback(
    (r: FinanceDateRange): SmartMetrics =>
      computeSmartMetrics({
        transactions: ctx.transactions,
        expenses: ctx.allExpenses,
        refunds: props.allRefunds ?? ctx.allRefunds ?? ctx.scopedRefunds,
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        range: r,
        refundAvailability: ctx.refundAvailability,
        expenseAvailability: ctx.expenseAvailability,
        storedValueAvailability: ctx.storedValueAvailability,
        staffNameById: ctx.staffNameById,
        customerNameById: Object.fromEntries(ctx.customers.map((row) => [row.id, row.name])),
        costs: settings?.availability === "ready" ? settings.costs : null,
        cardFeeBps: settings?.settings?.cardFeeBps ?? null,
        truncated: ctx.truncation.expenses || ctx.truncation.refunds || ctx.truncation.storedValue,
      }),
    [ctx, props.allRefunds, settings],
  );
  const compareMetrics = useMemo(
    () => (compareRange ? metricsFor(compareRange) : null),
    [compareRange, metricsFor],
  );
  const prevMetrics = useMemo(
    () => metricsFor(previousEqualRange(range)),
    [metricsFor, range],
  );

  const completed = useMemo(
    () => scopedCompleted(ctx.transactions, ctx.organizationId, ctx.locationId, range),
    [ctx, range],
  );
  const costs = settings?.availability === "ready" ? settings.costs : null;
  const serviceItems = useMemo(() => itemDetails(completed, costs, "SERVICE"), [completed, costs]);
  const productItems = useMemo(() => itemDetails(completed, costs, "PRODUCT"), [completed, costs]);
  const members = useMemo(
    () =>
      memberStats({
        allTransactions: ctx.transactions,
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        range,
        todayYmd,
        collectedOf,
      }),
    [ctx, range, todayYmd],
  );
  const behavior = useMemo(
    () =>
      expenseByBehavior(
        ctx.allExpenses,
        range,
        ctx.organizationId,
        ctx.locationId,
        settings?.availability === "ready" ? settings.categories : null,
      ),
    [ctx, range, settings],
  );
  const diagnoses = useMemo(
    () => diagnose({ metrics: m, previous: prevMetrics, serviceItems, productItems, members }),
    [m, prevMetrics, serviceItems, productItems, members],
  );
  const completeness = useMemo(
    () =>
      completenessRows({
        metrics: m,
        refundAvailability: ctx.refundAvailability === "ready" ? "ready" : "unavailable",
        expenseAvailability: ctx.expenseAvailability,
        storedValueAvailability: ctx.storedValueAvailability === "ready" ? "ready" : "unavailable",
        analyticsAvailability: analytics ? analytics.availability : null,
        settingsAvailability: settings ? settings.availability : null,
        truncated: ctx.truncation.expenses || ctx.truncation.refunds || ctx.truncation.storedValue,
        generatedAt: analytics?.generatedAt ?? null,
      }),
    [m, ctx, analytics, settings],
  );

  const cmp = (current: number | null, pick: (x: SmartMetrics) => number | null) =>
    compareMetrics ? deltaLabel(current, pick(compareMetrics), compareLabel) : undefined;

  const summaryTable: SmartExportTable = {
    title: `營運報表 ${rangeLabel(range)}（Asia/Taipei）`,
    headers: ["指標", "金額（NT$）", "備註"],
    rows: [
      ["總收款", m.gross.valueMinor, "外部收款，未扣退款"],
      ["退款", m.refund.valueMinor, m.refund.note ?? "退款發生期扣減，作廢不重複扣"],
      ["淨實收", m.cashInflow.valueMinor, "總收款−退款"],
      ["支出", m.cashOutflow.valueMinor, m.cashOutflow.note ?? ""],
      ["營運淨現金流", m.cashDelta.valueMinor, "淨實收−支出，非淨利"],
      ["已實現收入（扣退款）", m.realizedAfterRefund.valueMinor, "不含預收"],
      ["預收增加", m.prepaidIncrease.valueMinor, "套票+儲值入帳，未認列收入"],
      ["直接成本", m.cost.complete ? m.cost.cogsMinor : null, m.cost.note],
      ["毛利", m.grossProfit.valueMinor, m.grossProfit.note ?? ""],
      ["預估營運利益", m.operatingProfit.valueMinor, m.operatingProfit.note ?? ""],
      ["刷卡手續費（估計）", m.cardFeeEstimate.valueMinor, m.cardFeeEstimate.note ?? ""],
      ["交易筆數", m.transactionCount, ""],
      ["消費客戶數", m.customerCount, ""],
    ],
    notes: [
      `期間 ${range.startYmd} 至 ${range.endYmd}（Asia/Taipei）`,
      ...m.warnings,
      "資料不足顯示為「資料不足」，不是 0。",
    ],
  };

  return (
    <SmartShell>
      <SettingsUnavailableBanner settings={settings} loading={data.loading} />
      {m.warnings.map((warning) => (
        <SmartBanner key={warning}>{warning}</SmartBanner>
      ))}

      <CardFeeSettingsEntry
        ctx={ctx}
        settings={settings}
        canWrite={data.canWrite}
        onPayload={data.applySettings}
        onReload={data.reloadSettings}
        anchorId="ops-report-card-fee"
      />

      {/* 日期 / 比較（門市由上方財務選單決定） */}
      <SmartCard title="期間" subtitle={`Asia/Taipei · ${rangeLabel(range)}（${rangeDays(range)} 天）`}>
        <div className="smart-no-print flex min-w-0 flex-wrap gap-2">
          {OPS_PRESETS.map((row) => (
            <button
              key={row.id}
              type="button"
              aria-pressed={preset === row.id}
              onClick={() => setPreset(row.id)}
              className="min-h-11 rounded-full border px-3.5 text-sm font-medium"
              style={
                preset === row.id
                  ? { background: SMART.primary, borderColor: SMART.primary, color: "#FFFDF9" }
                  : { background: SMART.card, borderColor: SMART.border, color: SMART.text }
              }
            >
              {row.label}
            </button>
          ))}
        </div>
        {preset === "custom" ? (
          <div className="smart-no-print mt-3 grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-2">
            <Field label="開始日">
              <input type="date" value={custom.startYmd} onChange={(e) => setCustom({ ...custom, startYmd: e.target.value })} className={smartInputClass} style={smartInputStyle} />
            </Field>
            <Field label="結束日">
              <input type="date" value={custom.endYmd} onChange={(e) => setCustom({ ...custom, endYmd: e.target.value })} className={smartInputClass} style={smartInputStyle} />
            </Field>
          </div>
        ) : null}
        <div className="smart-no-print mt-3 flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <span style={{ color: SMART.muted }}>比較：</span>
          {([
            ["prev", "上期（等長）"],
            ["yearAgo", "去年同期"],
            ["none", "不比較"],
          ] as Array<[OpsCompareMode, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={compareMode === id}
              onClick={() => setCompareMode(id)}
              className="min-h-11 rounded-full border px-3.5 font-medium"
              style={
                compareMode === id
                  ? { background: SMART.soft, borderColor: SMART.primary, color: SMART.primary }
                  : { background: SMART.card, borderColor: SMART.border, color: SMART.text }
              }
            >
              {label}
            </button>
          ))}
          {compareRange ? (
            <span className="break-words" style={{ color: SMART.muted }}>
              {compareLabel} {rangeLabel(compareRange)}
            </span>
          ) : null}
        </div>
        <p className="mt-2 break-words text-[12px] leading-5" style={{ color: SMART.muted }}>
          閱讀重點：{readingFocus(preset).join("、")}
        </p>
      </SmartCard>

      <SmartTabs ariaLabel="營運報表入口" tabs={TABS} value={tab} onChange={(id) => setTab(id as OpsTab)} />

      {tab === "home" ? (
        <HomeTab
          m={m}
          cmp={cmp}
          trendMonths={trendMonths}
          setTrendMonths={setTrendMonths}
          metricsFor={metricsFor}
          todayYmd={todayYmd}
          settings={settings}
          completeness={completeness}
          summaryTable={summaryTable}
          goTab={setTab}
          diagnosesCount={diagnoses.length}
        />
      ) : null}
      {tab === "pnl" ? (
        <PnlTab m={m} cmp={cmp} analytics={analytics} summaryTable={summaryTable} />
      ) : null}
      {tab === "cost" ? (
        <CostTab
          m={m}
          behavior={behavior}
          settings={settings}
          range={range}
          metricsFor={metricsFor}
          todayYmd={todayYmd}
          goSettings={() => setTab("forecast")}
        />
      ) : null}
      {tab === "items" ? <ItemsTab serviceItems={serviceItems} productItems={productItems} /> : null}
      {tab === "staff" ? <StaffTab m={m} analytics={analytics} prev={prevMetrics} /> : null}
      {tab === "members" ? (
        <MembersTab m={m} members={members} analytics={analytics} ctx={ctx} />
      ) : null}
      {tab === "activities" ? <ActivitiesTab m={m} analytics={analytics} /> : null}
      {tab === "efficiency" ? <EfficiencyTab m={m} analytics={analytics} completed={completed} range={range} /> : null}
      {tab === "forecast" ? (
        <ForecastTab
          props={props}
          m={m}
          settings={settings}
          metricsFor={metricsFor}
          todayYmd={todayYmd}
          data={data}
        />
      ) : null}
      {tab === "diagnosis" ? (
        <DiagnosisTab
          diagnoses={diagnoses}
          goTab={setTab}
          onCreateDecision={(d) => {
            setDecisionSeed({
              category: d.area === "課程商品" ? "課程商品" : d.area === "會員" ? "會員經營" : d.area === "排班營運" ? "營運效率" : d.area === "美容師" ? "美容師" : d.area === "活動" ? "活動成效" : "財務",
              title: d.title,
              detail: `${d.evidence}；${d.comparison}。建議：${d.suggestion}`,
              sourceDiagnosisId: d.id,
            });
            setTab("decisions");
          }}
        />
      ) : null}
      {tab === "decisions" ? (
        <DecisionsTab
          key={decisionSeed ? `${decisionSeed.sourceDiagnosisId}:${decisionSeed.title}` : "decisions"}
          ctx={ctx}
          canWrite={data.canWrite}
          seed={decisionSeed}
          currentMetric={(key) => currentMetricValue(key, m)}
        />
      ) : null}

      <SmartDetails title="資料完整性" subtitle={`完整率 ${pct(completeness.completeRatio)} · 部分來源失敗不會假裝完整`}>
        <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
          {completeness.rows.map((row) => (
            <li key={row.key} className="min-w-0 py-2 text-sm">
              <span aria-hidden style={{ color: row.status === "ok" ? SMART.sage : row.status === "warn" ? SMART.gold : SMART.danger }}>
                {row.status === "ok" ? "✓ " : row.status === "warn" ? "？ " : "✕ "}
              </span>
              <span className="font-medium">{row.label}</span>
              <span className="block break-words pl-5 text-[12px] leading-5" style={{ color: SMART.muted }}>{row.detail}</span>
            </li>
          ))}
        </ul>
        <p className="break-words text-[12px] leading-5" style={{ color: SMART.muted }}>
          待確認：美容師服務歸屬、預約/排班連結、套票剩餘價值（剩餘 0 堂為 NT$0，其餘需單堂價格驗證）、點數餘額。
        </p>
      </SmartDetails>

      <SmartDetails title="匯出" subtitle="Excel 相容 / CSV / 列印 PDF（未知值匯出為資料不足）">
        <ExportButtons table={summaryTable} />
      </SmartDetails>
    </SmartShell>
  );
}

/* ------------------------------------------------------------------ */
/* 總覽                                                                */
/* ------------------------------------------------------------------ */

function currentMetricValue(key: string, m: SmartMetrics): number | null {
  switch (key) {
    case "netReceipts": return m.cashInflow.valueMinor;
    case "realized": return m.realizedAfterRefund.valueMinor;
    case "expense": return m.cashOutflow.valueMinor;
    case "cashDelta": return m.cashDelta.valueMinor;
    case "refundRate": return m.refundRate === null ? null : Math.round(m.refundRate * 10000);
    case "transactionCount": return m.transactionCount;
    case "customerCount": return m.customerCount;
    default: return null;
  }
}

function HomeTab({
  m, cmp, trendMonths, setTrendMonths, metricsFor, todayYmd, settings,
  completeness, summaryTable, goTab, diagnosesCount,
}: {
  m: SmartMetrics;
  cmp: (current: number | null, pick: (x: SmartMetrics) => number | null) => string | undefined;
  trendMonths: 6 | 12;
  setTrendMonths: (n: 6 | 12) => void;
  metricsFor: (r: FinanceDateRange) => SmartMetrics;
  todayYmd: string;
  settings: ReturnType<typeof useSmartData>["settings"];
  completeness: ReturnType<typeof completenessRows>;
  summaryTable: SmartExportTable;
  goTab: (tab: OpsTab) => void;
  diagnosesCount: number;
}) {
  const trend = useMemo(() => {
    const rows: Array<{ label: string; netMinor: number | null; expenseMinor: number | null; realizedMinor: number | null; profitMinor: number | null }> = [];
    let cursor = monthRangeContaining(todayYmd);
    const ranges: FinanceDateRange[] = [];
    for (let i = 0; i < trendMonths; i += 1) {
      ranges.unshift(cursor);
      cursor = monthRangeContaining(addDaysYmd(cursor.startYmd, -1));
    }
    for (const r of ranges) {
      const mm = metricsFor(r);
      rows.push({
        label: r.startYmd.slice(0, 7),
        netMinor: mm.cashInflow.valueMinor,
        expenseMinor: mm.cashOutflow.valueMinor,
        realizedMinor: mm.realizedAfterRefund.valueMinor,
        profitMinor: mm.operatingProfit.valueMinor,
      });
    }
    return rows;
  }, [metricsFor, todayYmd, trendMonths]);

  const monthTarget = settings?.availability === "ready"
    ? targetProgress(
        settings.targets,
        `${todayYmd.slice(0, 7)}-01`,
        metricsFor(monthRangeContaining(todayYmd)),
        settings.settings?.targetBasis ?? "NET_RECEIPTS",
      )
    : [];

  return (
    <>
      <section aria-label="資金" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-5">
        <SmartKpi label="總收款" metric={m.gross} comparisonLabel={cmp(m.gross.valueMinor, (x) => x.gross.valueMinor)} />
        <SmartKpi tone="expense" label="退款" metric={m.refund} hint={m.refund.note} comparisonLabel={cmp(m.refund.valueMinor, (x) => x.refund.valueMinor)} />
        <SmartKpi tone="primary" label="淨實收" metric={m.cashInflow} comparisonLabel={cmp(m.cashInflow.valueMinor, (x) => x.cashInflow.valueMinor)} />
        <SmartKpi tone="expense" label="支出" metric={m.cashOutflow} comparisonLabel={cmp(m.cashOutflow.valueMinor, (x) => x.cashOutflow.valueMinor)} />
        <SmartKpi tone="delta" label="營運淨現金流" metric={m.cashDelta} hint="淨實收−支出，非淨利" comparisonLabel={cmp(m.cashDelta.valueMinor, (x) => x.cashDelta.valueMinor)} />
      </section>
      <section aria-label="獲利" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-5">
        <SmartKpi label="已實現收入" metric={m.realizedAfterRefund} hint="扣退款，不含預收" comparisonLabel={cmp(m.realizedAfterRefund.valueMinor, (x) => x.realizedAfterRefund.valueMinor)} />
        <SmartKpi label="直接成本" metric={{ valueMinor: m.cost.complete ? m.cost.cogsMinor : null, note: m.cost.note }} />
        <SmartKpi label="毛利" metric={m.grossProfit} hint={m.grossProfit.note} />
        <SmartKpi label="預估營運利益" metric={m.operatingProfit} hint={m.operatingProfit.note ?? "估計"} />
        <SmartKpi
          label="利益率 / 成本完整率"
          metric={{
            valueMinor:
              m.operatingProfit.valueMinor !== null && m.realizedAfterRefund.valueMinor
                ? Math.round((m.operatingProfit.valueMinor / m.realizedAfterRefund.valueMinor) * 10000)
                : null,
            note: `成本完整率 ${pct(m.cost.coverageRatio)}`,
          }}
          format="percentBps"
          hint={`成本完整率 ${pct(m.cost.coverageRatio)}`}
        />
      </section>

      {diagnosesCount > 0 ? (
        <SmartBanner level="info">
          經營診斷有 {diagnosesCount} 項提醒。
          <button type="button" className="ml-2 min-h-11 font-semibold underline" onClick={() => goTab("diagnosis")}>
            查看診斷
          </button>
        </SmartBanner>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 items-stretch gap-4 min-[900px]:grid-cols-2">
        <SmartCard title="現金瀑布" subtitle="總收款 → 退款 → 淨實收 → 支出 → 營運淨現金流">
          <StepBars steps={cashWaterfall(m)} />
        </SmartCard>
        <SmartCard title="每 100 元已實現收入分配" subtitle="未知部分不硬湊 100">
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            {per100Allocation(m).map((row) => (
              <Row
                key={row.key}
                label={row.label}
                value={row.per100 === null ? "資料不足" : `${row.per100.toFixed(1)} 元`}
                hint={row.note}
              />
            ))}
          </ul>
        </SmartCard>
        <SmartCard title="收入來源" subtitle="毛收款組成（預收另標）">
          <DonutChart rows={m.sourceMix} totalLabel="毛收款" />
        </SmartCard>
        <SmartCard title="支出分類">
          {m.expense.valueMinor === null ? (
            <Unavailable what="支出分類" reason={m.expense.note} />
          ) : (
            <DonutChart
              rows={m.expenseByCategory.map((row) => ({ key: row.category, label: row.label, amountMinor: row.amountMinor, share: row.share }))}
              totalLabel="支出"
            />
          )}
        </SmartCard>
      </div>

      <SmartCard
        title={`近 ${trendMonths} 月趨勢`}
        subtitle="淨實收 vs 支出（真資料才畫，缺月標資料不足）"
        action={
          <div className="smart-no-print flex gap-2">
            {([6, 12] as const).map((n) => (
              <SmartButton key={n} variant={trendMonths === n ? "primary" : "soft"} onClick={() => setTrendMonths(n)}>
                {n} 月
              </SmartButton>
            ))}
          </div>
        }
      >
        <TrendSvg
          points={trend.map((row) => ({ label: row.label.slice(5), netMinor: row.netMinor, expenseMinor: row.expenseMinor }))}
          summary={`近 ${trendMonths} 月`}
        />
        <SmartTable headers={["月份", "淨實收", "支出", "已實現", "預估利益"]}>
          {trend.map((row) => (
            <tr key={row.label} className="border-t" style={{ borderColor: SMART.border }}>
              <td className="whitespace-nowrap px-3 py-2">{row.label}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.netMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.expenseMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.realizedMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.profitMinor)}</td>
            </tr>
          ))}
        </SmartTable>
      </SmartCard>

      <div className="grid min-w-0 grid-cols-1 gap-4 min-[900px]:grid-cols-2">
        <SmartCard title="本月目標進度">
          {settings?.availability !== "ready" ? (
            <Unavailable what="目標" reason={settings?.message ?? "財務設定尚未啟用"} />
          ) : monthTarget.length === 0 ? (
            <Unavailable what="本月目標" reason="尚未設定本月目標，可到「目標與預測」設定。" />
          ) : (
            <ul className="min-w-0 space-y-3">
              {monthTarget.map((row) => (
                <li key={row.target.metric} className="min-w-0 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span>{row.target.metric}</span>
                    <span className="tabular-nums">{money(row.actualMinor)} / {money(row.target.targetAmountMinor)}</span>
                  </div>
                  <ProgressBar ratio={row.ratio} label={row.target.metric} />
                  {row.note ? <p className="text-[12px]" style={{ color: SMART.muted }}>{row.note}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </SmartCard>
        <SmartCard title="資料完整性" subtitle="明細在頁面下方">
          <p className="text-sm leading-6">
            完整率 <strong className="tabular-nums">{pct(completeness.completeRatio)}</strong>
            {completeness.rows.some((row) => row.status === "missing")
              ? `；缺：${completeness.rows.filter((row) => row.status === "missing").map((row) => row.label).join("、")}`
              : "；主要來源齊全"}
          </p>
          <div className="mt-3">
            <ExportButtons table={summaryTable} />
          </div>
        </SmartCard>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 財務損益（含預收未履約）                                            */
/* ------------------------------------------------------------------ */

function PnlTab({ m, cmp, analytics, summaryTable }: {
  m: SmartMetrics;
  cmp: (current: number | null, pick: (x: SmartMetrics) => number | null) => string | undefined;
  analytics: ReturnType<typeof useSmartData>["analytics"];
  summaryTable: SmartExportTable;
}) {
  const t = m.totals;
  const liabilities = analytics?.liabilities;
  return (
    <>
      <section aria-label="損益指標" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-4">
        <SmartKpi tone="primary" label="淨實收" metric={m.cashInflow} comparisonLabel={cmp(m.cashInflow.valueMinor, (x) => x.cashInflow.valueMinor)} />
        <SmartKpi label="已實現（扣退款）" metric={m.realizedAfterRefund} comparisonLabel={cmp(m.realizedAfterRefund.valueMinor, (x) => x.realizedAfterRefund.valueMinor)} />
        <SmartKpi label="毛利" metric={m.grossProfit} hint={m.grossProfit.note} />
        <SmartKpi label="預估營運利益" metric={m.operatingProfit} hint={m.operatingProfit.note ?? "估計"} />
      </section>
      <div className="grid min-w-0 grid-cols-1 gap-4 min-[900px]:grid-cols-2">
        <SmartCard title="損益分類" subtitle="預收不認列收入，抵用才認列，避免重複">
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            <Row label="服務收款" value={money(t.serviceCollectedMinor)} />
            <Row label="產品銷售" value={money(t.productSalesMinor)} />
            <Row label="其他收款" value={money(t.otherCollectedMinor)} />
            <Row label="套票抵用價值" value={money(t.packageRedemptionValueMinor)} hint="已實現，非現金" />
            <Row label="儲值抵用" value={money(t.storedValueRedemptionMinor)} hint="已實現，非現金" />
            <Row label="套票銷售（預收）" value={money(t.packageSalesMinor)} />
            <Row label="儲值入帳（預收）" value={money(t.storedValueTopUpMinor)} />
            <Row label="福袋/票券（備註）" value={money(t.ticketCollectedMinor)} hint="已含在產品/其他，不另加" />
            <Row label="折扣合計" value={money(m.discountMinor)} />
            <Row label="退款率" value={pct(m.refundRate)} />
            <Row label="客單價（平均每筆淨實收）" value={money(m.averageTicket.valueMinor)} hint={m.averageTicket.note} />
          </ul>
        </SmartCard>
        <SmartCard title="每 100 元分配" subtitle="以已實現收入為分母">
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            {per100Allocation(m).map((row) => (
              <Row key={row.key} label={row.label} value={row.per100 === null ? "資料不足" : `${row.per100.toFixed(1)} 元`} hint={row.note} />
            ))}
          </ul>
          <p className="mt-2 break-words text-[12px] leading-5" style={{ color: SMART.muted }}>
            成本：{m.cost.note}
          </p>
        </SmartCard>
      </div>
      <SmartCard title="預收未履約" subtitle="未來要提供服務/商品的義務，不是收入">
        {liabilities?.availability === "ready" && liabilities.data ? (
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            <Row label="本期預收增加" value={money(m.prepaidIncrease.valueMinor)} />
            <Row label="儲值餘額（組織）" value={money(liabilities.data.storedValueBalanceMinor)} />
            <Row label="儲值未歸屬門市（本期異動）" value={money(liabilities.data.storedValueUnassignedMinor)} />
            <Row label="套票剩餘" value={num(liabilities.data.packageRemainingSessions, " 堂")} />
            <Row label="套票價值" value={money(liabilities.data.packageRemainingValueMinor)} hint="剩餘 0 堂為 NT$0；有剩餘時需單堂價格驗證" />
            <Row label="未使用票券" value={num(liabilities.data.ticketOutstanding, " 張")} />
            <Row label="點數餘額" value={num(liabilities.data.pointsBalance)} hint="點數欄位未驗證時顯示資料不足" />
            {liabilities.data.note ? <Row label="備註" value={liabilities.data.note} /> : null}
          </ul>
        ) : (
          <Unavailable what="預收餘額" reason={liabilities?.message ?? "進階分析尚未回傳"} />
        )}
      </SmartCard>
      <SmartDetails title="逐日現金流與對帳" subtitle="圖表明細與數字核對">
        <TrendSvg
          points={m.daily.map((row) => ({ label: row.ymd.slice(5).replace("-", "/"), netMinor: row.netMinor, expenseMinor: row.expenseMinor }))}
          summary="逐日淨實收與支出"
        />
        <div className="grid min-w-0 grid-cols-1 gap-4 min-[1024px]:grid-cols-2">
          <SmartCard title="洞察"><InsightList insights={m.insights} /></SmartCard>
          <SmartCard title="對帳"><ReconciliationList checks={m.reconciliation} /></SmartCard>
        </div>
        <ExportButtons table={summaryTable} />
      </SmartDetails>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 成本支出                                                            */
/* ------------------------------------------------------------------ */

function CostTab({ m, behavior, settings, range, metricsFor, todayYmd, goSettings }: {
  m: SmartMetrics;
  behavior: ReturnType<typeof expenseByBehavior>;
  settings: ReturnType<typeof useSmartData>["settings"];
  range: FinanceDateRange;
  metricsFor: (r: FinanceDateRange) => SmartMetrics;
  todayYmd: string;
  goSettings: () => void;
}) {
  const yearStart = `${todayYmd.slice(0, 4)}-01-01`;
  const ytd = useMemo(
    () => metricsFor({ startYmd: yearStart, endYmd: todayYmd }),
    [metricsFor, yearStart, todayYmd],
  );
  const prevMonth = useMemo(() => {
    const cur = monthRangeContaining(todayYmd);
    return metricsFor(monthRangeContaining(addDaysYmd(cur.startYmd, -1)));
  }, [metricsFor, todayYmd]);
  const thisMonth = useMemo(
    () => metricsFor(monthRangeContaining(todayYmd)),
    [metricsFor, todayYmd],
  );
  return (
    <>
      <section aria-label="成本指標" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-4">
        <SmartKpi tone="expense" label="本期支出" metric={m.cashOutflow} hint={m.cashOutflow.note} />
        <SmartKpi label="支出占淨實收" metric={{ valueMinor: m.expenseRatio === null ? null : Math.round(m.expenseRatio * 10000) }} format="percentBps" />
        <SmartKpi label="本年累計支出" metric={ytd.cashOutflow} hint={`${yearStart} 至今`} />
        <SmartKpi label="成本完整率" metric={{ valueMinor: m.cost.coverageRatio === null ? null : Math.round(m.cost.coverageRatio * 10000), note: m.cost.note }} format="percentBps" hint={m.cost.note} />
      </section>
      <SmartBanner level="info">
        進貨（產品進貨/耗材支出）是現金支出，不會再當銷售成本重複扣；薪資支出也不會再當佣金成本重複扣。直接成本（COGS）只來自成本設定。
      </SmartBanner>
      <div className="grid min-w-0 grid-cols-1 gap-4 min-[900px]:grid-cols-2">
        <SmartCard title="固定 / 變動 / 直接 / 營業" subtitle={behavior.usedDefault ? "部分分類用預設歸類，可在分類設定調整" : "依門市分類設定歸類"}>
          {m.expense.valueMinor === null ? (
            <Unavailable what="支出分類" reason={m.expense.note} />
          ) : behavior.rows.length === 0 ? (
            <Unavailable what="支出" reason="本期尚無支出紀錄（不是資料錯誤）。" />
          ) : (
            <ul className="min-w-0 space-y-3">
              {behavior.rows.map((row) => (
                <li key={row.behavior} className="min-w-0 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="font-medium">{row.label}</span>
                    <span className="tabular-nums">{money(row.amountMinor)}（{pct(row.share)}）· {row.count} 筆</span>
                  </div>
                  <ProgressBar ratio={row.share} label={row.label} />
                  <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
                    {row.categories.map((c) => `${c.label} ${money(c.amountMinor)}`).join("、")}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </SmartCard>
        <SmartCard title="支出分類排行">
          {m.expense.valueMinor === null ? (
            <Unavailable what="支出排行" reason={m.expense.note} />
          ) : (
            <BarList
              rows={m.expenseByCategory.map((row) => ({
                key: row.category,
                label: row.label,
                amountMinor: row.amountMinor,
                share: row.share,
                hint: `${row.count} 筆 · 占淨實收 ${m.cashInflow.valueMinor ? pct(row.amountMinor / m.cashInflow.valueMinor) : "資料不足"}`,
              }))}
              emptyText="本期尚無支出"
            />
          )}
        </SmartCard>
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-4 min-[900px]:grid-cols-2">
        <SmartCard title="月比較" subtitle="本月 vs 上月支出">
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            <Row label="本月支出" value={money(thisMonth.cashOutflow.valueMinor)} />
            <Row label="上月支出" value={money(prevMonth.cashOutflow.valueMinor)} />
            <Row label="變化" value={deltaLabel(thisMonth.cashOutflow.valueMinor, prevMonth.cashOutflow.valueMinor, "上月")} />
            <Row label="本期期間" value={rangeLabel(range)} />
          </ul>
        </SmartCard>
        <SmartCard title="預算與快捷設定" subtitle="預算超支在目標與預測/設定區管理">
          {settings?.availability !== "ready" ? (
            <Unavailable what="預算" reason={settings?.message ?? "財務設定尚未啟用"} />
          ) : settings.budgets.length === 0 ? (
            <p className="text-sm leading-6" style={{ color: SMART.muted }}>
              尚未設定預算。到「目標與預測」下方設定區可新增預算、固定費用與成本。
            </p>
          ) : (
            <p className="text-sm leading-6">
              已設定 {settings.budgets.length} 個預算、{settings.recurring.length} 個固定費用、{settings.costs.length} 個成本版本。
              超支提醒會出現在經營診斷與設定區。
            </p>
          )}
          <div className="mt-3">
            <SmartButton variant="primary" onClick={goSettings}>前往設定（目標/預算/成本/封存）</SmartButton>
          </div>
        </SmartCard>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 課程商品                                                            */
/* ------------------------------------------------------------------ */

function ItemTable({ title, items, unit }: { title: string; items: OpsItemDetail[]; unit: string }) {
  const [minQty, setMinQty] = useState(3);
  const [marginPct, setMarginPct] = useState(30);
  const popularity = median(items.map((i) => i.quantity)) ?? 0;
  if (items.length === 0) {
    return (
      <SmartCard title={title}>
        <Unavailable what={title} reason="本期尚無銷售紀錄。" />
      </SmartCard>
    );
  }
  return (
    <SmartCard title={title} subtitle="成本未齊的品項毛利顯示資料不足，不當 0">
      <div className="smart-no-print mb-3 grid min-w-0 grid-cols-2 gap-3">
        <Field label="四象限最低樣本（單位）">
          <input inputMode="numeric" value={minQty} onChange={(e) => setMinQty(Math.max(0, Number(e.target.value) || 0))} className={smartInputClass} style={smartInputStyle} />
        </Field>
        <Field label="毛利率門檻 %">
          <input inputMode="numeric" value={marginPct} onChange={(e) => setMarginPct(Number(e.target.value) || 0)} className={smartInputClass} style={smartInputStyle} />
        </Field>
      </div>
      <SmartTable headers={["品項", unit, "人數", "收入", "均價", "折扣率", "成本", "毛利", "毛利率", "每小時收入", "回購率", "加購率", "四象限"]}>
        {items.slice(0, 30).map((item) => {
          const quadrant = classifyQuadrant(item, {
            minQuantity: minQty,
            marginThreshold: marginPct / 100,
            popularityThreshold: popularity,
          });
          return (
            <tr key={item.key} className="border-t" style={{ borderColor: SMART.border }}>
              <td className="min-w-[120px] px-3 py-2">{item.name}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{item.quantity}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{item.customerCount}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(item.revenueMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(item.avgPriceMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{pct(item.discountRate)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums" title={item.costNote}>{money(item.costMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(item.grossProfitMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{pct(item.marginRatio)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                {item.revenuePerHourMinor === null ? "資料不足" : money(item.revenuePerHourMinor)}
              </td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{pct(item.repeatCustomerRatio)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{pct(item.attachRatio)}</td>
              <td className="whitespace-nowrap px-3 py-2">{OPS_QUADRANT_LABEL[quadrant]}</td>
            </tr>
          );
        })}
      </SmartTable>
      <p className="mt-2 break-words text-[12px] leading-5" style={{ color: SMART.muted }}>
        四象限：人氣門檻為本期數量中位數（{popularity}），毛利率門檻 {marginPct}%，樣本低於 {minQty} 或成本未齊顯示「樣本不足」。
        每小時收入需成本設定填服務分鐘數；未填顯示資料不足。低毛利品項請看毛利率欄與經營診斷。
      </p>
    </SmartCard>
  );
}

function ItemsTab({ serviceItems, productItems }: { serviceItems: OpsItemDetail[]; productItems: OpsItemDetail[] }) {
  const lowMargin = [...serviceItems, ...productItems]
    .filter((i) => i.marginRatio !== null && i.marginRatio < 0.1 && i.quantity > 0)
    .sort((a, b) => (a.marginRatio ?? 0) - (b.marginRatio ?? 0));
  return (
    <>
      <div className="grid min-w-0 grid-cols-1 gap-4 min-[900px]:grid-cols-2">
        <SmartCard title="課程排行（收入）">
          <BarList rows={serviceItems.slice(0, 10).map((i) => ({ key: i.key, label: i.name, amountMinor: i.revenueMinor, hint: `${i.quantity} 次 · ${i.customerCount} 人` }))} emptyText="本期尚無課程銷售" />
        </SmartCard>
        <SmartCard title="商品排行（收入）">
          <BarList rows={productItems.slice(0, 10).map((i) => ({ key: i.key, label: i.name, amountMinor: i.revenueMinor, hint: `${i.quantity} 件 · ${i.customerCount} 人` }))} emptyText="本期尚無商品銷售" />
        </SmartCard>
      </div>
      {lowMargin.length > 0 ? (
        <SmartBanner>
          低毛利品項（毛利率 &lt;10%）：{lowMargin.slice(0, 5).map((i) => `${i.name} ${pct(i.marginRatio)}`).join("、")}
        </SmartBanner>
      ) : null}
      <ItemTable title="課程明細" items={serviceItems} unit="次數" />
      <ItemTable title="商品明細" items={productItems} unit="數量" />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 美容師績效（經手人歸屬，不改薪資）                                  */
/* ------------------------------------------------------------------ */

function StaffTab({ m, analytics, prev }: {
  m: SmartMetrics;
  analytics: ReturnType<typeof useSmartData>["analytics"];
  prev: SmartMetrics;
}) {
  const prevByStaff = new Map(prev.staffRanks.map((row) => [row.staffId, row]));
  const totalCollected = m.staffRanks.reduce((sum, row) => sum + row.collectedMinor, 0);
  return (
    <>
      <SmartBanner level="info">
        金額為結帳經手人歸屬（每筆交易只歸一人，不重複計算），不是服務美容師業績，也不作薪資依據；薪資規則未更動。
        服務美容師歸屬連結未啟用前，相關欄位標「待確認」。
      </SmartBanner>
      {m.staffRanks.length === 0 ? (
        <SmartCard title="美容師卡"><Unavailable what="經手人資料" reason="本期尚無交易。" /></SmartCard>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-4 min-[720px]:grid-cols-2 min-[1200px]:grid-cols-3">
          {m.staffRanks.map((row) => {
            const before = prevByStaff.get(row.staffId);
            return (
              <SmartCard key={row.staffId} title={row.staffName} subtitle="經手人歸屬 · 服務歸屬待確認">
                <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
                  <Row label="經手收款" value={money(row.collectedMinor)} hint={totalCollected > 0 ? `占 ${pct(row.collectedMinor / totalCollected)}` : undefined} />
                  <Row label="交易筆數" value={num(row.transactionCount, " 筆")} />
                  <Row label="服務價值" value={money(row.serviceValueMinor)} />
                  <Row label="平均每筆" value={row.transactionCount > 0 ? money(Math.round(row.collectedMinor / row.transactionCount)) : "資料不足"} />
                  <Row label="與上期比較" value={deltaLabel(row.collectedMinor, before?.collectedMinor ?? null, "上期")} />
                </ul>
              </SmartCard>
            );
          })}
        </div>
      )}
      <SmartCard title="美容師服務量">
        {analytics?.treatments.availability === "ready" && analytics.treatments.data?.byStaff ? (
          <BarList
            rows={analytics.treatments.data.byStaff.map((row) => ({
              key: row.staffId,
              label: row.staffName ?? row.staffId,
              amountMinor: row.count,
              hint: "完成次數",
            }))}
            emptyText="尚無美容師服務量資料"
          />
        ) : (
          <Unavailable what="美容師服務量" reason={analytics?.treatments.message ?? "療程/服務歸屬連結未啟用，待確認。"} />
        )}
      </SmartCard>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 會員經營                                                            */
/* ------------------------------------------------------------------ */

function MembersTab({ m, members, analytics, ctx }: {
  m: SmartMetrics;
  members: ReturnType<typeof memberStats>;
  analytics: ReturnType<typeof useSmartData>["analytics"];
  ctx: SmartPageProps["ctx"];
}) {
  const nameById = useMemo(
    () => Object.fromEntries(ctx.customers.map((row) => [row.id, row.name])),
    [ctx.customers],
  );
  const funnel = [
    { key: "total", label: "會員總數（組織）", value: analytics?.members.data?.totalCustomers ?? null },
    { key: "active", label: "本期消費會員", value: members.activeCustomers },
    { key: "new", label: "本期新客", value: members.newCustomers },
    { key: "returning", label: "本期回訪舊客", value: members.returningCustomers },
  ];
  return (
    <>
      <section aria-label="會員指標" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-4">
        <SmartKpi label="會員總數（組織）" metric={{ valueMinor: analytics?.members.data?.totalCustomers ?? null, note: analytics?.members.message }} format="count" />
        <SmartKpi label="本期消費會員" metric={{ valueMinor: members.activeCustomers }} format="count" hint={`新客 ${members.newCustomers} · 舊客 ${members.returningCustomers}`} />
        <SmartKpi label="客單價" metric={{ valueMinor: members.avgTicketMinor }} hint="平均每筆外部收款" />
        <SmartKpi label="每位會員價值" metric={{ valueMinor: members.valuePerCustomerMinor }} hint="本期平均每位消費會員收款" />
      </section>
      <div className="grid min-w-0 grid-cols-1 gap-4 min-[900px]:grid-cols-2">
        <SmartCard title="會員漏斗" subtitle="總數為組織層級，消費為本門市本期">
          <StepBars steps={funnel.map((row) => ({ key: row.key, label: row.label, valueMinor: row.value, kind: "total" }))} />
          <ul className="mt-3 min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            <Row label="消費頻率（每人筆數）" value={members.avgFrequency === null ? "資料不足" : members.avgFrequency.toFixed(2)} />
            <Row label="回訪週期（中位天數）" value={num(members.medianReturnDays, " 天")} />
            {members.conversion.map((row) => (
              <Row
                key={row.days}
                label={`新客 ${row.days} 天內回購轉換`}
                value={row.ratio === null ? "資料不足" : pct(row.ratio)}
                hint={row.base > 0 ? `${row.converted}/${row.base} 位（窗口已完整經過）` : "尚無窗口完整經過的新客"}
              />
            ))}
          </ul>
        </SmartCard>
        <SmartCard title="會員健康度" subtitle="以最後消費日計（載入歷史）">
          <ul className="min-w-0 space-y-3">
            {members.health.map((row) => {
              const total = members.health.reduce((sum, h) => sum + h.count, 0);
              return (
                <li key={row.key} className="min-w-0 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span>{row.label}</span>
                    <span className="tabular-nums">{row.count} 位（{total > 0 ? pct(row.count / total) : "資料不足"}）</span>
                  </div>
                  <ProgressBar ratio={total > 0 ? row.count / total : null} label={row.label} />
                </li>
              );
            })}
          </ul>
          {analytics?.members.availability === "ready" && analytics.members.data?.bySource ? (
            <div className="mt-4">
              <p className="mb-2 text-sm font-medium">會員來源（組織）</p>
              <BarList
                rows={analytics.members.data.bySource.map((row) => ({ key: row.source, label: row.source, amountMinor: row.count, hint: "客戶數" }))}
                emptyText="尚無來源分類資料"
              />
            </div>
          ) : (
            <p className="mt-3 break-words text-[12px]" style={{ color: SMART.muted }}>
              會員來源/總數：{analytics?.members.message ?? "資料不足"}
            </p>
          )}
        </SmartCard>
      </div>
      <SmartCard title="待關懷名單" subtitle="僅供人工聯繫，不會自動發送 LINE">
        {members.careList.length === 0 ? (
          <Unavailable what="待關懷名單" reason="目前沒有符合條件（曾消費 ≥2 次且超過關懷天數未回訪）的會員。" />
        ) : (
          <SmartTable headers={["會員", "最後消費", "未消費天數", "消費次數", "累計收款", "原因"]}>
            {members.careList.map((row) => (
              <tr key={row.customerId} className="border-t" style={{ borderColor: SMART.border }}>
                <td className="min-w-[100px] px-3 py-2">{nameById[row.customerId] ?? row.customerId}</td>
                <td className="whitespace-nowrap px-3 py-2">{row.lastYmd}</td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.daysSinceLast} 天</td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.transactionCount}</td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.collectedMinor)}</td>
                <td className="min-w-[160px] px-3 py-2">{row.reason}</td>
              </tr>
            ))}
          </SmartTable>
        )}
        <p className="mt-2 break-words text-[12px] leading-5" style={{ color: SMART.muted }}>{members.historyNote}</p>
      </SmartCard>
      <SmartCard title="客戶消費排行" subtitle={`${m.customerCount} 位客戶`}>
        <BarList
          rows={m.customerRanks.slice(0, 15).map((row) => ({
            key: row.customerId,
            label: row.customerName,
            amountMinor: row.collectedMinor,
            hint: `${row.transactionCount} 筆 · 最近 ${row.lastYmd}`,
          }))}
          emptyText="本期尚無客戶交易"
        />
      </SmartCard>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 活動成效（不宣稱因果、不重複收入）                                  */
/* ------------------------------------------------------------------ */

function ActivitiesTab({ m, analytics }: {
  m: SmartMetrics;
  analytics: ReturnType<typeof useSmartData>["analytics"];
}) {
  const data = analytics?.activities;
  return (
    <>
      <SmartBanner level="info">
        活動收款已含在財務損益（產品/其他），本頁不另加收入；前後比較僅供觀察，不宣稱活動造成消費。
      </SmartBanner>
      {data?.availability === "ready" && data.data ? (
        <>
          <section aria-label="活動指標" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-4">
            <SmartKpi label="資格發放" metric={{ valueMinor: data.data.qualificationsIssued ?? null }} format="count" />
            <SmartKpi label="已抽獎" metric={{ valueMinor: data.data.qualificationsDrawn ?? null }} format="count" hint={`待抽 ${num(data.data.qualificationsPending)}`} />
            <SmartKpi label="票券核銷" metric={{ valueMinor: data.data.ticketsRedeemed ?? null }} format="count" hint={`發放 ${num(data.data.ticketsIssued)}`} />
            <SmartKpi
              label="核銷率"
              metric={{
                valueMinor:
                  data.data.ticketsIssued && data.data.ticketsRedeemed !== undefined
                    ? Math.round((data.data.ticketsRedeemed / data.data.ticketsIssued) * 10000)
                    : null,
              }}
              format="percentBps"
              hint="本期核銷 ÷ 本期發放（跨期票券會影響）"
            />
          </section>
          <div className="grid min-w-0 grid-cols-1 gap-4 min-[900px]:grid-cols-2">
            <SmartCard title="優惠成本與帶動消費（觀察）">
              <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
                <Row label="核銷折扣（優惠成本）" value={money(data.data.ticketDiscountMinor)} />
                <Row label="福袋/票券收款（備註）" value={money(m.totals.ticketCollectedMinor)} hint="已含在損益，不另加" />
                <Row
                  label="ROI（觀察）"
                  value={
                    data.data.ticketDiscountMinor && data.data.ticketDiscountMinor > 0
                      ? `${(m.totals.ticketCollectedMinor / data.data.ticketDiscountMinor).toFixed(2)} 倍`
                      : "資料不足"
                  }
                  hint="票券收款 ÷ 核銷折扣；非因果證明，退款/毛利未完整歸屬活動"
                />
                <Row label="活動退款歸屬" value="資料不足" hint="退款未連結活動，不硬分攤" />
                <Row label="活動毛利" value="資料不足" hint="活動成本/獎品成本未完整設定" />
                <Row label="活動後回訪" value="資料不足" hint="需會員活動參與連結驗證後才顯示" />
              </ul>
            </SmartCard>
            <SmartCard title="活動卡" subtitle="期間/狀態以活動設定為準（組織層級）">
              {(data.data.byActivity ?? []).length === 0 ? (
                <Unavailable what="活動明細" reason="尚無活動資料。" />
              ) : (
                <ul className="min-w-0 space-y-3">
                  {(data.data.byActivity ?? []).map((row) => (
                    <li key={row.name} className="min-w-0 rounded-2xl border px-3 py-2.5 text-sm leading-6" style={{ borderColor: SMART.border }}>
                      <p className="break-words font-medium">{row.name}</p>
                      <p className="break-words" style={{ color: SMART.muted }}>
                        資格 {num(row.issued)} · 已抽 {num(row.drawn)} · 核銷 {num(row.redeemed)} · 核銷折扣 {money(row.discountMinor)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </SmartCard>
          </div>
        </>
      ) : (
        <SmartCard title="活動成效">
          <Unavailable what="活動分析" reason={data?.message ?? "進階分析尚未回傳"} />
        </SmartCard>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 營運效率（預約/排班連結不足時誠實標示）                             */
/* ------------------------------------------------------------------ */

function EfficiencyTab({ m, analytics, completed, range }: {
  m: SmartMetrics;
  analytics: ReturnType<typeof useSmartData>["analytics"];
  completed: Transaction[];
  range: FinanceDateRange;
}) {
  const appt = analytics?.appointments;
  const heat = useMemo(() => {
    // Weekday × hour heat from completed transaction times (real data).
    const grid = new Map<string, number>();
    for (const tx of completed) {
      const date = new Date(tx.completedAt);
      if (Number.isNaN(date.getTime())) continue;
      const taipei = new Date(date.getTime() + 8 * 60 * 60 * 1000);
      const key = `${taipei.getUTCDay()}-${taipei.getUTCHours()}`;
      grid.set(key, (grid.get(key) ?? 0) + 1);
    }
    return grid;
  }, [completed]);
  const hours = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  const maxHeat = Math.max(0, ...heat.values());
  const days = rangeDays(range);
  return (
    <>
      <section aria-label="效率指標" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-4">
        <SmartKpi label="日均交易" metric={{ valueMinor: days > 0 ? Math.round((m.transactionCount / days) * 10) / 10 : null }} format="count" hint={`${days} 天平均`} />
        <SmartKpi label="日均淨實收" metric={{ valueMinor: m.cashInflow.valueMinor !== null && days > 0 ? Math.round(m.cashInflow.valueMinor / days) : null }} />
        <SmartKpi label="完成交易" metric={{ valueMinor: m.transactionCount }} format="count" hint={`作廢 ${m.voidedCount} 筆`} />
        <SmartKpi label="預約完成率" metric={{ valueMinor: null, note: "預約連結未啟用" }} hint="資料不足：預約連結未啟用" />
      </section>
      <SmartCard title="預約與排班" subtitle="資料連結不足時不估算、不自動改排班">
        {appt?.availability === "ready" && appt.data ? (
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            <Row label="預約總數" value={num(appt.data.total)} />
            <Row label="完成" value={num(appt.data.completed)} />
            <Row label="取消" value={num(appt.data.cancelled)} />
            <Row label="未到" value={num(appt.data.noShow)} />
            <Row label="待審核" value={num(appt.data.pendingApproval)} />
          </ul>
        ) : (
          <Unavailable
            what="預約完成/取消/未到/到店率/提前天數/諮詢轉換"
            reason={appt?.message ?? "預約在 Booking 專案，Finance analytics 未證明欄位連結；不猜數字。排班可服務/空閒/利用率與未來 7/14/30 天容量同樣待連結，建議僅供人工參考，不自動改排班。"}
          />
        )}
      </SmartCard>
      <SmartCard title="星期 × 時段熱度" subtitle="以完成交易時間計（Asia/Taipei），不是預約量">
        {completed.length === 0 ? (
          <Unavailable what="熱度圖" reason="本期尚無完成交易。" />
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <table className="w-full min-w-[560px] text-center text-[12px]">
              <thead>
                <tr style={{ color: SMART.muted }}>
                  <th className="px-2 py-1">星期</th>
                  {hours.map((h) => <th key={h} className="px-2 py-1">{h}時</th>)}
                </tr>
              </thead>
              <tbody>
                {weekdays.map((label, day) => (
                  <tr key={label}>
                    <td className="px-2 py-1 font-medium">{label}</td>
                    {hours.map((h) => {
                      const count = heat.get(`${day}-${h}`) ?? 0;
                      const ratio = maxHeat > 0 ? count / maxHeat : 0;
                      return (
                        <td
                          key={h}
                          className="px-2 py-1 tabular-nums"
                          style={{
                            background: count === 0 ? "transparent" : `rgba(201,121,125,${0.15 + ratio * 0.65})`,
                            color: ratio > 0.6 ? "#FFFDF9" : SMART.text,
                          }}
                        >
                          {count === 0 ? "·" : count}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 break-words text-[12px] leading-5" style={{ color: SMART.muted }}>
          建議（人工判斷）：熱門時段先確認人力，冷門時段可安排回訪聯繫或活動；系統不會自動改排班。
        </p>
      </SmartCard>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 目標與預測 + 設定/封存                                              */
/* ------------------------------------------------------------------ */

function ForecastTab({ props, m, settings, metricsFor, todayYmd, data }: {
  props: SmartPageProps;
  m: SmartMetrics;
  settings: ReturnType<typeof useSmartData>["settings"];
  metricsFor: (r: FinanceDateRange) => SmartMetrics;
  todayYmd: string;
  data: ReturnType<typeof useSmartData>;
}) {
  const { ctx } = props;
  const monthRange = useMemo(() => monthRangeContaining(todayYmd), [todayYmd]);
  const monthMetrics = useMemo(() => metricsFor(monthRange), [metricsFor, monthRange]);
  const elapsedDays = Number(todayYmd.slice(8, 10));
  const totalDays = rangeDays(monthRange);
  const [fixedInput, setFixedInput] = useState("");
  const [variableInput, setVariableInput] = useState("");
  const [targetProfitInput, setTargetProfitInput] = useState("");
  const [conservativePct, setConservativePct] = useState(85);
  const [growthPct, setGrowthPct] = useState(115);
  const [year, setYear] = useState(Number(todayYmd.slice(0, 4)));

  const netTarget = settings?.availability === "ready"
    ? settings.targets.find(
        (row) => row.periodMonth === `${todayYmd.slice(0, 7)}-01` && row.metric === "NET_RECEIPTS",
      )?.targetAmountMinor ?? null
    : null;
  const fc = forecast(
    {
      monthToDateMinor: monthMetrics.cashInflow.valueMinor,
      elapsedDays,
      totalDays,
      targetMinor: netTarget,
      averageTicketMinor: monthMetrics.averageTicket.valueMinor,
      remainingCapacityTx: null,
    },
    { conservative: conservativePct / 100, base: 1, growth: growthPct / 100 },
  );
  const derivedVariable = variableCostRatio(m);
  const fixedCost = fixedInput.trim() !== ""
    ? Math.round(Number(fixedInput.replace(/,/g, "")))
    : m.expense.valueMinor;
  const variableRatio = variableInput.trim() !== "" ? Number(variableInput) / 100 : derivedVariable;
  const be = breakEven({
    fixedCostMinor: Number.isFinite(fixedCost) ? fixedCost : null,
    variableCostRatio: variableRatio,
    averageTicketMinor: m.averageTicket.valueMinor,
  });
  const targetProfit = targetProfitRevenue({
    fixedCostMinor: Number.isFinite(fixedCost) ? fixedCost : null,
    variableCostRatio: variableRatio,
    targetProfitMinor: Math.round(Number(targetProfitInput.replace(/,/g, "")) || 0),
  });
  const annual = useMemo(
    () =>
      monthlyRowsForYear(
        {
          transactions: ctx.transactions,
          expenses: ctx.allExpenses,
          refunds: props.allRefunds ?? ctx.allRefunds ?? ctx.scopedRefunds,
          organizationId: ctx.organizationId,
          locationId: ctx.locationId,
          range: monthRange,
          refundAvailability: ctx.refundAvailability,
          expenseAvailability: ctx.expenseAvailability,
          storedValueAvailability: ctx.storedValueAvailability,
        },
        year,
      ),
    [ctx, props.allRefunds, year, monthRange],
  );

  return (
    <>
      <section aria-label="預測指標" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-4">
        <SmartKpi label="本月至今淨實收" metric={monthMetrics.cashInflow} hint={`${elapsedDays}/${totalDays} 天`} />
        <SmartKpi label="月底預估（基準）" metric={{ valueMinor: fc.projectedMonthEndMinor }} hint="以日均速度推估，非保證" />
        <SmartKpi label="目標達成率" metric={{ valueMinor: fc.achievementRatio === null ? null : Math.round(fc.achievementRatio * 10000), note: netTarget === null ? "尚未設定本月淨實收目標" : undefined }} format="percentBps" hint={netTarget === null ? "尚未設定本月目標" : `目標 ${money(netTarget)}`} />
        <SmartKpi label="剩餘需達成" metric={{ valueMinor: fc.remainingToTargetMinor }} hint={fc.requiredDailyMinor === null ? undefined : `每日需 ${money(fc.requiredDailyMinor)}${fc.requiredTxPerDay !== null ? ` · 約 ${fc.requiredTxPerDay} 筆/日` : ""}`} />
      </section>
      <div className="grid min-w-0 grid-cols-1 gap-4 min-[900px]:grid-cols-2">
        <SmartCard title="三情境月底預估" subtitle="假設可調；容量資料不足不硬估">
          <div className="smart-no-print mb-3 grid min-w-0 grid-cols-2 gap-3">
            <Field label="保守情境 %（日均速度）">
              <input inputMode="numeric" value={conservativePct} onChange={(e) => setConservativePct(Number(e.target.value) || 0)} className={smartInputClass} style={smartInputStyle} />
            </Field>
            <Field label="成長情境 %（日均速度）">
              <input inputMode="numeric" value={growthPct} onChange={(e) => setGrowthPct(Number(e.target.value) || 0)} className={smartInputClass} style={smartInputStyle} />
            </Field>
          </div>
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            <Row label="日均淨實收（至今）" value={money(fc.dailyPaceMinor)} />
            {fc.scenarios.map((row) => (
              <Row key={row.key} label={`${row.label}情境月底`} value={money(row.projectedMinor)} hint={`日均速度 × ${Math.round(row.factor * 100)}%`} />
            ))}
            <Row label="剩餘容量" value="資料不足" hint={fc.capacityNote} />
          </ul>
        </SmartCard>
        <SmartCard title="損益兩平與目標利益" subtitle="假設可調，手動假設會標示">
          <div className="smart-no-print grid min-w-0 grid-cols-1 gap-3">
            <Field label={`固定成本 NT$（空 = 本期支出${m.expense.valueMinor === null ? "" : ` ${formatTwd(m.expense.valueMinor)}`}）`}>
              <input inputMode="numeric" value={fixedInput} onChange={(e) => setFixedInput(e.target.value)} className={smartInputClass} style={smartInputStyle} />
            </Field>
            <Field label={`變動成本率 %（空 = 推導${derivedVariable === null ? "，目前資料不足" : ` ${formatSmartPercent(derivedVariable)}`}）`}>
              <input inputMode="decimal" value={variableInput} onChange={(e) => setVariableInput(e.target.value)} className={smartInputClass} style={smartInputStyle} />
            </Field>
            <Field label="目標利益 NT$">
              <input inputMode="numeric" value={targetProfitInput} onChange={(e) => setTargetProfitInput(e.target.value)} className={smartInputClass} style={smartInputStyle} />
            </Field>
          </div>
          <ul className="mt-3 min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            <Row
              label="損益兩平收入"
              value={money(be.requiredRevenueMinor)}
              hint={be.requiredRevenueMinor === null ? be.note : `${be.requiredTransactions !== null ? `約 ${be.requiredTransactions} 筆 · ` : ""}毛利率 ${pct(be.contributionMarginRatio)}${fixedInput || variableInput ? "（手動假設）" : ""}`}
            />
            <Row label="目標利益所需收入" value={money(targetProfit.requiredRevenueMinor)} hint={targetProfit.note} />
          </ul>
        </SmartCard>
      </div>

      <SmartDetails title="年度彙總與年封存確認" subtitle="逐月真資料；封存/重算/修訂在下方設定區">
        <div className="smart-no-print mb-3 max-w-[220px]">
          <Field label="年度">
            <select value={year} onChange={(e) => setYear(Number(e.target.value))} className={smartInputClass} style={smartInputStyle}>
              {[Number(todayYmd.slice(0, 4)), Number(todayYmd.slice(0, 4)) - 1, Number(todayYmd.slice(0, 4)) - 2].map((value) => (
                <option key={value} value={value}>{value} 年</option>
              ))}
            </select>
          </Field>
        </div>
        <SmartTable headers={["月份", "毛收款", "退款", "淨實收", "支出", "現金差額", "已實現", "筆數"]}>
          {annual.map((row) => (
            <tr key={row.periodMonth} className="border-t" style={{ borderColor: SMART.border }}>
              <td className="whitespace-nowrap px-3 py-2">{row.label}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.grossMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.refundMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.netMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.expenseMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.cashDeltaMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{money(row.realizedMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.transactionCount}</td>
            </tr>
          ))}
        </SmartTable>
        <p className="mt-2 break-words text-[12px] leading-5" style={{ color: SMART.muted }}>
          月封存前請確認完整性區塊；封存後重算會產生修訂版（revision），不會覆蓋原始交易。已封存月份：
          {settings?.availability === "ready" && settings.closes.length > 0
            ? settings.closes.filter((c) => c.status === "CLOSED").map((c) => `${c.periodMonth.slice(0, 7)}（r${c.currentRevision}）`).join("、") || "無"
            : "資料不足"}
        </p>
      </SmartDetails>

      <SmartSettingsPanel
        ctx={ctx}
        settings={settings}
        canWrite={data.canWrite}
        sections={["target", "cost", "archive"]}
        onPayload={data.applySettings}
        onReload={data.reloadSettings}
        closeSnapshot={(periodMonth) => {
          const range = monthRangeContaining(periodMonth);
          if (ctx.truncation.expenses || ctx.truncation.refunds || ctx.truncation.storedValue) return null;
          const month = metricsFor(range);
          if (month.net.valueMinor === null || month.expense.valueMinor === null) return null;
          return {
            basisVersion: "finance-basis-v1",
            netReceiptsMinor: month.net.valueMinor,
            grossReceiptsMinor: month.totals.collectedRevenueMinor,
            refundDeductedMinor: month.totals.refundMinor,
            expenseTotalMinor: month.expense.valueMinor,
            operatingProfitMinor: month.operatingProfit.valueMinor,
            metrics: {
              realizedMinor: month.realized.valueMinor,
              prepaidIncreaseMinor: month.prepaidIncrease.valueMinor,
              cashDeltaMinor: month.cashDelta.valueMinor,
              discountMinor: month.discountMinor,
              transactionCount: month.transactionCount,
            },
            sourceCounts: {
              truncated: false,
              transactions: month.transactionCount,
              refunds: ctx.scopedRefunds.length,
            },
          };
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 經營診斷                                                            */
/* ------------------------------------------------------------------ */

function DiagnosisTab({ diagnoses, goTab, onCreateDecision }: {
  diagnoses: ReturnType<typeof diagnose>;
  goTab: (tab: OpsTab) => void;
  onCreateDecision: (d: ReturnType<typeof diagnose>[number]) => void;
}) {
  const severityLabel = { high: "重要", medium: "留意", low: "參考" } as const;
  const tabOf = (id: string): OpsTab =>
    id === "cost" ? "cost" : id === "items" ? "items" : id === "members" ? "members" : "pnl";
  return (
    <>
      <SmartBanner level="info">
        診斷為規則提醒（門檻：退款率 5%、支出比 70%、成本完整率 80%、折扣率 15%、最低樣本 10 筆）；樣本不足不產生誤導提醒。
      </SmartBanner>
      {diagnoses.length === 0 ? (
        <SmartCard title="經營診斷">
          <Unavailable what="診斷提醒" reason="本期未觸發規則，或樣本不足以判斷（不是保證沒問題）。" />
        </SmartCard>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-4 min-[900px]:grid-cols-2">
          {diagnoses.map((d) => (
            <SmartCard key={d.id} title={`${d.area} · ${d.title}`} subtitle={`重要程度：${severityLabel[d.severity]}`}>
              <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
                <Row label="數據依據" value={d.evidence} />
                <Row label="比較" value={d.comparison} />
                <Row label="建議" value={d.suggestion} />
              </ul>
              <div className="mt-3 flex flex-wrap gap-2">
                <SmartButton onClick={() => goTab(tabOf(d.detailTab))}>看明細</SmartButton>
                <SmartButton variant="primary" onClick={() => onCreateDecision(d)}>建立決策</SmartButton>
              </div>
            </SmartCard>
          ))}
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 決策追蹤                                                            */
/* ------------------------------------------------------------------ */

function DecisionsTab({ ctx, canWrite, seed, currentMetric }: {
  ctx: SmartPageProps["ctx"];
  canWrite: boolean;
  seed: { category: string; title: string; detail: string; sourceDiagnosisId: string } | null;
  currentMetric: (key: string) => number | null;
}) {
  const [payload, setPayload] = useState<OpsDecisionsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    id: "",
    category: seed?.category ?? "財務",
    title: seed?.title ?? "",
    detail: seed?.detail ?? "",
    ownerStaffId: "",
    dueYmd: "",
    status: "待辦",
    metricKey: "",
    rowVersion: undefined as number | undefined,
    sourceDiagnosisId: seed?.sourceDiagnosisId ?? "",
  });

  const call = useCallback(
    async (action: "list" | "save", decision?: Record<string, unknown>) => {
      const response = await fetch("/api/staff/finance/ops-decisions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          organizationId: ctx.organizationId,
          locationId: ctx.locationId,
          ...(decision ? { decision } : {}),
        }),
        cache: "no-store",
      });
      const json = (await response.json().catch(() => null)) as OpsDecisionsPayload & { error?: string } | null;
      return { status: response.status, json };
    },
    [ctx.organizationId, ctx.locationId],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { json } = await call("list");
        if (!cancelled) setPayload(json);
      } catch {
        if (!cancelled) {
          setPayload(null);
          setMessage("決策追蹤讀取失敗（網路），目前不顯示假資料。");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [call]);

  const save = async (override?: Partial<typeof form>) => {
    const value = { ...form, ...override };
    setBusy(true);
    setMessage(null);
    try {
      const baseline = value.metricKey ? currentMetric(value.metricKey) : null;
      const { status, json } = await call("save", {
        ...(value.id ? { id: value.id, rowVersion: value.rowVersion } : {}),
        category: value.category,
        title: value.title,
        detail: value.detail,
        ownerStaffId: value.ownerStaffId,
        dueYmd: value.dueYmd || null,
        status: value.status,
        metricKey: value.metricKey || null,
        baselineMinor: value.id ? undefined : baseline,
        baselineLabel: value.metricKey
          ? `建立時本期 ${OPS_METRIC_KEYS.find((row) => row.key === value.metricKey)?.label ?? value.metricKey}`
          : "",
        sourceDiagnosisId: value.sourceDiagnosisId || null,
      });
      if (json && json.availability === "ready") {
        setPayload(json);
        setMessage("已儲存。");
        setForm({ id: "", category: "財務", title: "", detail: "", ownerStaffId: "", dueYmd: "", status: "待辦", metricKey: "", rowVersion: undefined, sourceDiagnosisId: "" });
      } else if (json?.availability === "unavailable") {
        setPayload(json);
        setMessage(json.message ?? "決策追蹤尚未啟用，未寫入。");
      } else {
        setMessage(json?.error ?? `儲存失敗（${status}），未寫入。`);
      }
    } catch {
      setMessage("儲存失敗（網路），未寫入，請重新整理確認。");
    } finally {
      setBusy(false);
    }
  };

  const edit = (row: OpsDecision) =>
    setForm({
      id: row.id,
      category: row.category,
      title: row.title,
      detail: row.detail,
      ownerStaffId: row.ownerStaffId,
      dueYmd: row.dueYmd ?? "",
      status: row.status,
      metricKey: row.metricKey ?? "",
      rowVersion: row.rowVersion,
      sourceDiagnosisId: row.sourceDiagnosisId ?? "",
    });

  if (loading && !payload) {
    return <SmartCard title="決策追蹤"><Unavailable what="決策追蹤" reason="讀取中…" /></SmartCard>;
  }
  if (!payload || payload.availability === "unavailable") {
    return (
      <SmartCard title="決策追蹤">
        <Unavailable
          what="決策追蹤"
          reason={payload?.message ?? message ?? "決策追蹤尚未啟用：需先在 Finance 執行決策追蹤 SQL。目前不顯示假資料，也不會寫入。"}
        />
        {message ? <p className="mt-2 text-center text-sm" style={{ color: SMART.danger }}>{message}</p> : null}
      </SmartCard>
    );
  }

  const active = payload.decisions.filter((row) => row.status !== "已封存");
  const archived = payload.decisions.filter((row) => row.status === "已封存");
  const renderRow = (row: OpsDecision) => {
    const current = row.metricKey ? currentMetric(row.metricKey) : null;
    return (
      <li key={row.id} className="min-w-0 rounded-2xl border px-3 py-2.5 text-sm leading-6" style={{ borderColor: SMART.border }}>
        <p className="break-words font-medium">
          [{row.category}] {row.title}
          <span className="ml-2 text-[12px]" style={{ color: SMART.muted }}>{row.status}</span>
        </p>
        {row.detail ? <p className="break-words" style={{ color: SMART.muted }}>{row.detail}</p> : null}
        <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
          負責人 {row.ownerStaffId || "未填"} · 到期 {row.dueYmd ?? "未填"} · 建立 {row.createdAt.slice(0, 10)}
        </p>
        {row.metricKey ? (
          <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
            追蹤 {OPS_METRIC_KEYS.find((k) => k.key === row.metricKey)?.label ?? row.metricKey}：
            基準 {row.baselineMinor === null ? "資料不足" : row.baselineMinor.toLocaleString("zh-TW")}
            {" → "}本期 {current === null ? "資料不足" : current.toLocaleString("zh-TW")}
            {row.baselineLabel ? `（${row.baselineLabel}）` : ""}
          </p>
        ) : null}
        {canWrite ? (
          <div className="mt-2 flex flex-wrap gap-2">
            <SmartButton onClick={() => edit(row)}>編輯</SmartButton>
            {row.status !== "已完成" && row.status !== "已封存" ? (
              <SmartButton
                disabled={busy}
                onClick={() => {
                  edit(row);
                  void save({
                    id: row.id, category: row.category, title: row.title, detail: row.detail,
                    ownerStaffId: row.ownerStaffId, dueYmd: row.dueYmd ?? "", status: "已完成",
                    metricKey: row.metricKey ?? "", rowVersion: row.rowVersion,
                    sourceDiagnosisId: row.sourceDiagnosisId ?? "",
                  });
                }}
              >
                標記完成
              </SmartButton>
            ) : null}
            {row.status !== "已封存" ? (
              <SmartButton
                disabled={busy}
                onClick={() =>
                  void save({
                    id: row.id, category: row.category, title: row.title, detail: row.detail,
                    ownerStaffId: row.ownerStaffId, dueYmd: row.dueYmd ?? "", status: "已封存",
                    metricKey: row.metricKey ?? "", rowVersion: row.rowVersion,
                    sourceDiagnosisId: row.sourceDiagnosisId ?? "",
                  })
                }
              >
                封存
              </SmartButton>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <>
      {message ? <SmartBanner level="info">{message}</SmartBanner> : null}
      <SmartCard title={form.id ? "編輯決策" : "新增決策"} subtitle={canWrite ? "寫入限 OWNER / MANAGER" : "目前角色唯讀"}>
        <div className="grid min-w-0 grid-cols-1 gap-3 min-[720px]:grid-cols-2">
          <Field label="分類">
            <select value={form.category} disabled={!canWrite} onChange={(e) => setForm({ ...form, category: e.target.value })} className={smartInputClass} style={smartInputStyle}>
              {OPS_DECISION_CATEGORIES.map((row) => <option key={row} value={row}>{row}</option>)}
            </select>
          </Field>
          <Field label="狀態">
            <select value={form.status} disabled={!canWrite} onChange={(e) => setForm({ ...form, status: e.target.value })} className={smartInputClass} style={smartInputStyle}>
              {OPS_DECISION_STATUSES.map((row) => <option key={row} value={row}>{row}</option>)}
            </select>
          </Field>
          <Field label="標題">
            <input value={form.title} disabled={!canWrite} onChange={(e) => setForm({ ...form, title: e.target.value })} className={smartInputClass} style={smartInputStyle} />
          </Field>
          <Field label="負責人（員工代號/姓名）">
            <input value={form.ownerStaffId} disabled={!canWrite} onChange={(e) => setForm({ ...form, ownerStaffId: e.target.value })} className={smartInputClass} style={smartInputStyle} />
          </Field>
          <Field label="到期日">
            <input type="date" value={form.dueYmd} disabled={!canWrite} onChange={(e) => setForm({ ...form, dueYmd: e.target.value })} className={smartInputClass} style={smartInputStyle} />
          </Field>
          <Field label="自動追蹤指標（建立時記基準）">
            <select value={form.metricKey} disabled={!canWrite} onChange={(e) => setForm({ ...form, metricKey: e.target.value })} className={smartInputClass} style={smartInputStyle}>
              <option value="">不追蹤</option>
              {OPS_METRIC_KEYS.map((row) => <option key={row.key} value={row.key}>{row.label}</option>)}
            </select>
          </Field>
        </div>
        <div className="mt-3">
          <Field label="說明">
            <textarea value={form.detail} disabled={!canWrite} rows={3} onChange={(e) => setForm({ ...form, detail: e.target.value })} className={smartInputClass} style={smartInputStyle} />
          </Field>
        </div>
        {canWrite ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <SmartButton variant="primary" disabled={busy || !form.title.trim()} onClick={() => void save()}>
              {busy ? "儲存中…" : form.id ? "儲存修改" : "建立決策"}
            </SmartButton>
            {form.id ? (
              <SmartButton onClick={() => setForm({ id: "", category: "財務", title: "", detail: "", ownerStaffId: "", dueYmd: "", status: "待辦", metricKey: "", rowVersion: undefined, sourceDiagnosisId: "" })}>
                取消編輯
              </SmartButton>
            ) : null}
          </div>
        ) : null}
      </SmartCard>
      <SmartCard title="待辦與進行中" subtitle={`${active.length} 項`}>
        {active.length === 0 ? (
          <Unavailable what="決策" reason="目前沒有待辦決策，可由經營診斷建立。" />
        ) : (
          <ul className="min-w-0 space-y-3">{active.map(renderRow)}</ul>
        )}
      </SmartCard>
      <SmartDetails title="已封存" subtitle={`${archived.length} 項`}>
        {archived.length === 0 ? (
          <p className="text-sm" style={{ color: SMART.muted }}>尚無封存決策。</p>
        ) : (
          <ul className="min-w-0 space-y-3">{archived.map(renderRow)}</ul>
        )}
      </SmartDetails>
      <SmartDetails title="異動歷史" subtitle="append-only">
        {payload.history.length === 0 ? (
          <p className="text-sm" style={{ color: SMART.muted }}>尚無歷史紀錄。</p>
        ) : (
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            {payload.history.slice(0, 50).map((row) => (
              <li key={row.id} className="min-w-0 break-words py-2 text-sm">
                {row.createdAt.slice(0, 16).replace("T", " ")} · {row.action} · {row.note}
                <span className="block text-[12px]" style={{ color: SMART.muted }}>操作者 {row.actorStaffId}</span>
              </li>
            ))}
          </ul>
        )}
      </SmartDetails>
    </>
  );
}

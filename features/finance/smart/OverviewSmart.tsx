"use client";

/**
 * 營運總覽 Smart: daily view = period filter, 4 KPI （淨實收/已實現/支出/
 * 營運利益）, trend, income source + expense category. Everything else
 * (more KPI, comparisons, targets, payment mix, customers/prepaid,
 * insights, reconciliation, export) stays behind SmartDetails.
 */
import { useMemo, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import { taipeiYmdFromInstant } from "@/lib/finance/period";
import {
  compareSmart,
  formatSmartPercent,
  previousEqualRange,
  resolveSmartPreset,
  smartTotalsForRange,
  targetProgress,
  yearAgoRange,
  SMART_PERIOD_PRESETS,
  type SmartPeriodPreset,
} from "@/lib/finance/smart-metrics";
import { dailyExportTable, summaryExportTable } from "@/lib/finance/smart-export";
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
  SmartCard,
  SmartDetails,
  SmartKpi,
  SmartShell,
  SmartTabs,
  TrendSvg,
  rangeLabel,
  refundRangeLimited,
  smartInputClass,
  smartInputStyle,
  useSmartData,
  type SmartPageProps,
} from "./shared";
import { CardFeeSettingsEntry, PriceListStoreNameEntry } from "./settings-panel";

export function OverviewSmart(props: SmartPageProps) {
  const { ctx } = props;
  const today = taipeiYmdFromInstant(new Date());
  const [preset, setPreset] = useState<SmartPeriodPreset | "workspace">("workspace");
  const [customStart, setCustomStart] = useState(ctx.range.startYmd);
  const [customEnd, setCustomEnd] = useState(ctx.range.endYmd);
  const [staffId, setStaffId] = useState<string>("ALL");
  const range = useMemo(
    () =>
      preset === "workspace"
        ? ctx.range
        : resolveSmartPreset(preset, today, { startYmd: customStart, endYmd: customEnd }),
    [preset, today, customStart, customEnd, ctx.range],
  );
  const data = useSmartData(props, range, staffId === "ALL" ? null : staffId);
  const { metrics: m, analytics, settings } = data;
  const limited = refundRangeLimited(props, range);

  const comparisons = useMemo(() => {
    const input = {
      transactions: ctx.transactions,
      expenses: ctx.allExpenses,
      refunds: props.allRefunds ?? ctx.scopedRefunds,
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      range,
      refundAvailability: limited ? ("unavailable" as const) : ctx.refundAvailability,
      expenseAvailability: ctx.expenseAvailability,
      storedValueAvailability: ctx.storedValueAvailability,
      staffId: staffId === "ALL" ? null : staffId,
    };
    // Prev/YoY refund basis is only honest with allRefunds loaded.
    const refundKnown = Boolean(props.allRefunds);
    const prev = smartTotalsForRange(
      { ...input, refundAvailability: refundKnown ? ctx.refundAvailability : "unavailable" },
      previousEqualRange(range),
    );
    const yoy = smartTotalsForRange(
      { ...input, refundAvailability: refundKnown ? ctx.refundAvailability : "unavailable" },
      yearAgoRange(range),
    );
    return {
      prevNet: compareSmart(m.net.valueMinor, prev.net),
      yoyNet: compareSmart(m.net.valueMinor, yoy.net),
      prevExpense: compareSmart(m.expense.valueMinor, prev.expense),
      refundKnown,
    };
  }, [ctx, props.allRefunds, range, staffId, limited, m.net.valueMinor, m.expense.valueMinor]);

  const periodMonth = `${range.startYmd.slice(0, 7)}-01`;
  const targets =
    settings?.availability === "ready"
      ? targetProgress(settings.targets, periodMonth, m, settings.settings?.targetBasis ?? "NET_RECEIPTS")
      : [];
  const liabilities = analytics?.liabilities;
  const members = analytics?.members;
  const appointments = analytics?.appointments;

  const exportTable = summaryExportTable(
    `營運總覽 ${rangeLabel(range)}`,
    [
      { label: "毛收款", valueMinor: m.gross.valueMinor },
      { label: "退款扣減", valueMinor: m.refund.valueMinor, note: m.refund.note },
      { label: "淨實收", valueMinor: m.net.valueMinor, note: m.net.note },
      { label: "已實現收入", valueMinor: m.realized.valueMinor, note: m.realized.note },
      { label: "預收增加（套票+儲值）", valueMinor: m.prepaidIncrease.valueMinor },
      { label: "支出", valueMinor: m.expense.valueMinor, note: m.expense.note },
      { label: "營運現金差額", valueMinor: m.cashDelta.valueMinor, note: m.cashDelta.note },
      { label: "毛利", valueMinor: m.grossProfit.valueMinor, note: m.grossProfit.note },
      { label: "營運利潤（估計）", valueMinor: m.operatingProfit.valueMinor, note: m.operatingProfit.note },
    ],
    m.warnings,
  );

  return (
    <SmartShell>
      <div className="smart-no-print min-w-0 space-y-3">
        <SmartTabs
          ariaLabel="期間"
          value={preset}
          onChange={setPreset}
          tabs={[
            { id: "workspace" as const, label: "目前期間" },
            ...SMART_PERIOD_PRESETS,
          ]}
        />
        <div className="grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-3">
          {preset === "custom" ? (
            <>
              <Field label="開始日">
                <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} className={smartInputClass} style={smartInputStyle} />
              </Field>
              <Field label="結束日">
                <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} className={smartInputClass} style={smartInputStyle} />
              </Field>
            </>
          ) : null}
          <Field label="經手人">
            <select value={staffId} onChange={(e) => setStaffId(e.target.value)} className={smartInputClass} style={smartInputStyle}>
              <option value="ALL">全部經手人</option>
              {Object.entries(ctx.staffNameById).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <p className="break-words text-sm" style={{ color: SMART.muted }}>
          {rangeLabel(range)} · {m.transactionCount} 筆 · {m.customerCount} 位客戶
          {staffId !== "ALL" ? "（收入依經手人，支出全店）" : ""}
        </p>
      </div>

      {limited ? (
        <SmartBanner>退款明細未全量載入，淨實收資料不足。切回「目前期間」可完整計算。</SmartBanner>
      ) : null}
      {m.warnings.map((warning) => (
        <SmartBanner key={warning}>{warning}</SmartBanner>
      ))}
      <SettingsUnavailableBanner settings={settings} loading={data.loading} />

      <CardFeeSettingsEntry
        ctx={ctx}
        settings={settings}
        canWrite={data.canWrite}
        onPayload={data.applySettings}
        onReload={data.reloadSettings}
        anchorId="overview-card-fee"
      />

      <PriceListStoreNameEntry
        ctx={ctx}
        settings={settings}
        canWrite={data.canWrite}
        onPayload={data.applySettings}
        onReload={data.reloadSettings}
        anchorId="overview-price-list-store-name"
      />

      <section aria-label="財務指標" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-4">
        <SmartKpi
          tone="primary"
          label={m.net.valueMinor === null ? "本期收款" : "淨實收"}
          metric={m.net.valueMinor === null ? m.gross : m.net}
          hint={m.net.valueMinor === null ? "退款未知，未扣退款" : undefined}
        />
        <SmartKpi
          label="已實現"
          metric={m.realizedAfterRefund.valueMinor === null ? m.realized : m.realizedAfterRefund}
          hint="不含預收"
        />
        <SmartKpi tone="expense" label="支出" metric={m.expense} />
        <SmartKpi
          label="營運利益"
          metric={m.operatingProfit}
          hint={m.operatingProfit.valueMinor === null ? "成本未齊，見更多指標" : "估計"}
        />
      </section>

      <SmartDetails title="更多指標" subtitle="預收、現金差額、客單、退款率、手續費、比較">
        <section aria-label="更多財務指標" className="grid min-w-0 grid-cols-2 gap-3 min-[1024px]:grid-cols-3">
          <SmartKpi label="預收增加" metric={m.prepaidIncrease} hint="未來要提供服務" />
          <SmartKpi tone="delta" label="現金差額" metric={m.cashDelta} hint="淨實收 − 支出，非淨利" />
          <SmartKpi label="平均客單" metric={m.averageTicket} />
          <SmartKpi
            format="percentBps"
            label="退款率"
            metric={{
              valueMinor: m.refundRate === null ? null : Math.round(m.refundRate * 10000),
              note: m.refundRate === null ? "退款未知或無收款" : undefined,
            }}
            hint={`支出占淨實收 ${formatSmartPercent(m.expenseRatio)}`}
          />
          <SmartKpi label="刷卡手續費" metric={m.cardFeeEstimate} hint={m.cardFeeEstimate.note} />
          <SmartKpi label="毛利" metric={m.grossProfit} hint={m.grossProfit.note} />
        </section>
        <p className="break-words text-sm leading-6" style={{ color: SMART.muted }}>
          淨實收上期 {comparisons.prevNet.label} · 去年同期 {comparisons.yoyNet.label}
          {comparisons.refundKnown ? "" : "（退款未全量載入，比較資料不足）"}
          <br />
          支出上期 {comparisons.prevExpense.label}
          {m.net.valueMinor !== null && m.totals.refundMinor > 0
            ? ` · 毛收款 ${formatTwd(m.totals.collectedRevenueMinor)} − 退款 ${formatTwd(m.totals.refundMinor)}`
            : ""}
        </p>
      </SmartDetails>

      {targets.length > 0 ? (
        <SmartDetails title="目標進度" subtitle={`${periodMonth.slice(0, 7)} · ${settings?.settings?.targetBasis === "GROSS_RECEIPTS" ? "毛收款" : "淨實收"}`}>
          <ul className="min-w-0 space-y-4">
            {targets.map((row, index) => (
              <li key={`${row.target.metric}-${index}`} className="min-w-0">
                <div className="flex min-w-0 flex-wrap justify-between gap-2 text-sm">
                  <span className="break-words">{row.target.metric}</span>
                  <span className="tabular-nums" style={{ color: SMART.muted }}>
                    {row.actualMinor === null
                      ? row.actualCount === null
                        ? "資料不足"
                        : `${row.actualCount} / ${row.target.targetCount ?? "—"} 筆`
                      : `${formatTwd(row.actualMinor)} / ${row.target.targetAmountMinor === null ? "—" : formatTwd(row.target.targetAmountMinor)}`}
                  </span>
                </div>
                <ProgressBar ratio={row.ratio} label={row.target.metric} />
                {row.note ? (
                  <p className="text-[12px]" style={{ color: SMART.muted }}>{row.note}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </SmartDetails>
      ) : null}

      <SmartCard title="收支趨勢">
        <TrendSvg
          points={m.daily.map((row) => ({
            label: row.ymd.slice(5).replace("-", "/"),
            netMinor: row.netMinor,
            expenseMinor: row.expenseMinor,
          }))}
          summary={`淨實收 ${m.net.valueMinor === null ? "資料不足" : formatTwd(m.net.valueMinor)}，支出 ${m.expense.valueMinor === null ? "資料不足" : formatTwd(m.expense.valueMinor)}`}
        />
      </SmartCard>

      <div className="grid min-w-0 grid-cols-1 items-stretch gap-4 min-[900px]:grid-cols-2">
        <SmartCard title="收入來源">
          <DonutChart rows={m.sourceMix} totalLabel="毛收款" />
        </SmartCard>
        <SmartCard title="支出分類">
          {m.expense.valueMinor === null ? (
            <p className="flex min-h-40 items-center justify-center text-center text-sm" style={{ color: SMART.muted }}>
              支出資料不足
            </p>
          ) : (
            <DonutChart
              rows={m.expenseByCategory.map((row) => ({
                key: row.category,
                label: row.label,
                amountMinor: row.amountMinor,
                share: row.share,
              }))}
              totalLabel="支出"
            />
          )}
        </SmartCard>
      </div>

      <SmartDetails title="付款方式" subtitle="現金、刷卡、轉帳與抵用">
        <BarList
          rows={m.paymentMix.map((row) => ({
            key: row.method,
            label: `${row.label}${row.external ? "" : "（抵用）"}`,
            amountMinor: row.amountMinor,
            share: row.external ? row.share : undefined,
          }))}
        />
      </SmartDetails>

      <SmartDetails title="客戶與預收" subtitle="服務排行、會員、預約、預收餘額">
        <div className="grid min-w-0 grid-cols-1 gap-4 min-[1024px]:grid-cols-2">
        <SmartCard title="服務排行">
          <BarList
            rows={m.serviceRanks.slice(0, 5).map((row) => ({
              key: row.key,
              label: row.name,
              amountMinor: row.lineTotalMinor,
              hint: `${row.quantity} 次/件 · ${row.transactionCount} 筆`,
            }))}
            emptyText="此期間尚無服務銷售"
          />
          <div className="mt-4 border-t pt-3 text-sm leading-6" style={{ borderColor: SMART.border }}>
            {members?.availability === "ready" && members.data ? (
              <p className="break-words">
                會員：總客戶 {members.data.totalCustomers ?? "資料不足"} · 新客{" "}
                {members.data.newCustomers ?? "資料不足"} · 回購{" "}
                {members.data.repeatCustomers ?? "資料不足"} · 沉睡{" "}
                {members.data.dormantCustomers ?? "資料不足"}
                {members.scope === "organization" ? "（組織層級）" : ""}
              </p>
            ) : (
              <p style={{ color: SMART.muted }}>會員資料不足</p>
            )}
            {appointments?.availability === "ready" && appointments.data ? (
              <p className="break-words">
                預約：共 {appointments.data.total ?? "資料不足"} · 完成{" "}
                {appointments.data.completed ?? "資料不足"} · 取消{" "}
                {appointments.data.cancelled ?? "資料不足"} · 未到{" "}
                {appointments.data.noShow ?? "資料不足"} · 待審核{" "}
                {appointments.data.pendingApproval ?? "資料不足"}
              </p>
            ) : (
              <p style={{ color: SMART.muted }}>預約資料不足</p>
            )}
          </div>
        </SmartCard>
        <SmartCard title="預收餘額">
          {liabilities?.availability === "ready" && liabilities.data ? (
            <ul className="min-w-0 space-y-2 text-sm leading-6">
              <li>儲值餘額：{liabilities.data.storedValueBalanceMinor == null ? "資料不足" : formatTwd(liabilities.data.storedValueBalanceMinor)}</li>
              <li>套票剩餘：{liabilities.data.packageRemainingSessions ?? "資料不足"} 堂</li>
              <li>套票價值：{liabilities.data.packageRemainingValueMinor == null ? "資料不足" : formatTwd(liabilities.data.packageRemainingValueMinor)}</li>
              <li>未使用票券：{liabilities.data.ticketOutstanding ?? "資料不足"}</li>
              <li>點數餘額：{liabilities.data.pointsBalance ?? "資料不足"}</li>
              {liabilities.scope === "organization" ? <li style={{ color: SMART.muted }}>組織層級，無法拆門市</li> : null}
            </ul>
          ) : (
            <p className="break-words text-sm leading-6" style={{ color: SMART.muted }}>
              預收餘額資料不足
              {m.prepaidIncrease.valueMinor
                ? ` · 本期增加 ${formatTwd(m.prepaidIncrease.valueMinor)}`
                : ""}
            </p>
          )}
        </SmartCard>
        </div>
      </SmartDetails>

      <SmartDetails title="洞察與對帳" subtitle="提醒與數字核對">
        <div className="grid min-w-0 grid-cols-1 gap-4 min-[1024px]:grid-cols-2">
          <SmartCard title="洞察">
            <InsightList insights={m.insights} />
          </SmartCard>
          <SmartCard title="對帳">
            <ReconciliationList checks={m.reconciliation} />
          </SmartCard>
        </div>
      </SmartDetails>

      <SmartDetails title="匯出" subtitle="總覽摘要、逐日收支">
        <div className="flex min-w-0 flex-wrap gap-4">
          <div>
            <p className="mb-2 text-[12px]" style={{ color: SMART.muted }}>總覽摘要</p>
            <ExportButtons table={exportTable} />
          </div>
          <div>
            <p className="mb-2 text-[12px]" style={{ color: SMART.muted }}>逐日收支</p>
            <ExportButtons table={dailyExportTable(m.daily, rangeLabel(range), m.warnings)} />
          </div>
        </div>
      </SmartDetails>
    </SmartShell>
  );
}

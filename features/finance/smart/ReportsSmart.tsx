"use client";

/**
 * 月報表 Smart: six tabs （損益/現金流、課程/產品、美容師、會員、活動、預收）,
 * break-even calculator, archive/annual view, CSV/print export.
 * Beautician amounts: transactions only carry checkout staff, so service
 * counts come from analytics treatments; amounts are labelled 經手人，
 * never presented as beautician performance (audit-data §2.3).
 */
import { useMemo, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import { monthRangeContaining, taipeiYmdFromInstant } from "@/lib/finance/period";
import {
  breakEven,
  computeSmartMetrics,
  formatSmartPercent,
  monthlyRowsForYear,
  variableCostRatio,
} from "@/lib/finance/smart-metrics";
import {
  dailyExportTable,
  monthlyExportTable,
  summaryExportTable,
} from "@/lib/finance/smart-export";
import { SmartSettingsPanel } from "./settings-panel";
import {
  BarList,
  DonutChart,
  ExportButtons,
  Field,
  InsightList,
  MetricText,
  ReconciliationList,
  SMART,
  SettingsUnavailableBanner,
  SmartBanner,
  SmartCard,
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

type ReportTab = "pnl" | "items" | "staff" | "members" | "activities" | "prepaid";

const TABS: Array<{ id: ReportTab; label: string }> = [
  { id: "pnl", label: "損益 / 現金流" },
  { id: "items", label: "課程 / 產品" },
  { id: "staff", label: "美容師" },
  { id: "members", label: "會員" },
  { id: "activities", label: "活動" },
  { id: "prepaid", label: "預收" },
];

function SectionUnavailable({ message, what }: { message?: string; what: string }) {
  return (
    <p className="break-words py-6 text-center text-sm leading-6" style={{ color: SMART.muted }}>
      {what}資料不足{message ? `：${message}` : "（analytics 尚未提供，不以 0 代替）"}
    </p>
  );
}

export function ReportsSmart(props: SmartPageProps) {
  const { ctx } = props;
  const data = useSmartData(props, ctx.range);
  const { metrics: m, analytics, settings } = data;
  const [tab, setTab] = useState<ReportTab>("pnl");
  const currentYear = Number(taipeiYmdFromInstant(new Date()).slice(0, 4));
  const [year, setYear] = useState(currentYear);
  const [fixedInput, setFixedInput] = useState("");
  const [variableInput, setVariableInput] = useState("");

  const annual = useMemo(
    () =>
      monthlyRowsForYear(
        {
          transactions: ctx.transactions,
          expenses: ctx.allExpenses,
          refunds: props.allRefunds ?? ctx.scopedRefunds,
          organizationId: ctx.organizationId,
          locationId: ctx.locationId,
          range: ctx.range,
          // Monthly refunds outside ctx.range need allRefunds; else null.
          refundAvailability: props.allRefunds ? ctx.refundAvailability : "unavailable",
          expenseAvailability: ctx.expenseAvailability,
          storedValueAvailability: ctx.storedValueAvailability,
        },
        year,
      ),
    [ctx, props.allRefunds, year],
  );

  const derivedVariable = variableCostRatio(m);
  const fixedCost =
    fixedInput.trim() !== ""
      ? Math.round(Number(fixedInput.replace(/,/g, "")))
      : m.expense.valueMinor;
  const variableRatio =
    variableInput.trim() !== ""
      ? Number(variableInput) / 100
      : derivedVariable;
  const be = breakEven({
    fixedCostMinor: Number.isFinite(fixedCost) ? fixedCost : null,
    variableCostRatio: variableRatio,
    averageTicketMinor: m.averageTicket.valueMinor,
  });

  const summaryTable = summaryExportTable(
    `月報表 ${rangeLabel(ctx.range)}`,
    [
      { label: "毛收款", valueMinor: m.gross.valueMinor },
      { label: "退款扣減", valueMinor: m.refund.valueMinor, note: m.refund.note },
      { label: "淨實收（現金流入）", valueMinor: m.cashInflow.valueMinor, note: m.cashInflow.note },
      { label: "已實現收入（扣退款）", valueMinor: m.realizedAfterRefund.valueMinor, note: m.realizedAfterRefund.note },
      { label: "預收增加", valueMinor: m.prepaidIncrease.valueMinor },
      { label: "折扣合計（明細）", valueMinor: m.discountMinor },
      { label: "支出（現金流出）", valueMinor: m.cashOutflow.valueMinor, note: m.cashOutflow.note },
      { label: "營運現金差額", valueMinor: m.cashDelta.valueMinor, note: m.cashDelta.note },
      { label: "直接成本 COGS", valueMinor: m.cost.cogsMinor, note: m.cost.note },
      { label: "毛利", valueMinor: m.grossProfit.valueMinor, note: m.grossProfit.note },
      { label: "營運利潤（估計）", valueMinor: m.operatingProfit.valueMinor, note: m.operatingProfit.note },
      { label: "刷卡手續費（估計）", valueMinor: m.cardFeeEstimate.valueMinor, note: m.cardFeeEstimate.note },
    ],
    m.warnings,
  );

  return (
    <SmartShell>
      <SettingsUnavailableBanner settings={settings} loading={data.loading} />
      {m.warnings.map((warning) => (
        <SmartBanner key={warning}>{warning}</SmartBanner>
      ))}
      <SmartTabs ariaLabel="報表分頁" tabs={TABS} value={tab} onChange={(id) => setTab(id as ReportTab)} />

      {tab === "pnl" ? (
        <>
          <section className="grid min-w-0 grid-cols-1 gap-3 min-[720px]:grid-cols-2 min-[1200px]:grid-cols-4">
            <SmartKpi tone="primary" label="淨實收（現金流入）" metric={m.cashInflow} />
            <SmartKpi label="已實現收入（扣退款）" metric={m.realizedAfterRefund} hint="不含預收銷售，含抵用價值" />
            <SmartKpi tone="expense" label="支出（現金流出）" metric={m.cashOutflow} />
            <SmartKpi tone="delta" label="營運現金差額" metric={m.cashDelta} hint="現金觀點，非淨利" />
            <SmartKpi label="毛利" metric={m.grossProfit} hint={m.grossProfit.note} />
            <SmartKpi label="營運利潤（估計）" metric={m.operatingProfit} hint={m.operatingProfit.note} />
            <SmartKpi label="折扣合計" metric={{ valueMinor: m.discountMinor }} hint="交易明細 discountAmount 加總" />
            <SmartKpi label="刷卡手續費（估計）" metric={m.cardFeeEstimate} hint={m.cardFeeEstimate.note} />
          </section>
          <SmartCard title="損益口徑" subtitle="公式固定顯示，避免預收與抵用重複計算">
            <ul className="min-w-0 space-y-1.5 break-words text-sm leading-6">
              <li>淨實收 = 毛收款 {formatTwd(m.totals.collectedRevenueMinor)} − 退款 {m.refund.valueMinor === null ? "資料不足" : formatTwd(m.refund.valueMinor)}</li>
              <li>已實現收入 = 服務 {formatTwd(m.totals.serviceCollectedMinor)} ＋ 產品 {formatTwd(m.totals.productSalesMinor)} ＋ 其他 {formatTwd(m.totals.otherCollectedMinor)} ＋ 套票抵用 {formatTwd(m.totals.packageRedemptionValueMinor)} ＋ 儲值抵用 {formatTwd(m.totals.storedValueRedemptionMinor)}</li>
              <li>預收增加 = 套票銷售 {formatTwd(m.totals.packageSalesMinor)} ＋ 儲值入帳 {formatTwd(m.totals.storedValueTopUpMinor)}（負債，未認列收入）</li>
              <li>福袋/票券備註 {formatTwd(m.totals.ticketCollectedMinor)} 已含在產品/其他內，不另外加總（品名辨識，正式分類待定）</li>
              <li>成本覆蓋：{m.cost.note}</li>
            </ul>
          </SmartCard>
          <div className="grid min-w-0 grid-cols-1 gap-4 min-[1024px]:grid-cols-2">
            <SmartCard title="收入來源">
              <DonutChart rows={m.sourceMix} totalLabel="毛收款" />
            </SmartCard>
            <SmartCard title="支出分類">
              {m.expense.valueMinor === null ? (
                <SectionUnavailable what="支出分類" message="支出未知" />
              ) : (
                <DonutChart
                  rows={m.expenseByCategory.map((row) => ({ key: row.category, label: row.label, amountMinor: row.amountMinor, share: row.share }))}
                  totalLabel="支出總額"
                />
              )}
            </SmartCard>
          </div>
          <SmartCard title="逐日現金流">
            <TrendSvg
              points={m.daily.map((row) => ({ label: row.ymd.slice(5).replace("-", "/"), netMinor: row.netMinor, expenseMinor: row.expenseMinor }))}
              summary={`期間 ${rangeLabel(ctx.range)}`}
            />
            <div className="mt-3">
              <ExportButtons table={dailyExportTable(m.daily, rangeLabel(ctx.range), m.warnings)} />
            </div>
          </SmartCard>
          <SmartCard
            title="損益兩平試算"
            subtitle="損益兩平收入 = 固定成本 ÷ (1 − 變動成本率)；手動輸入屬假設，會標示"
          >
            <div className="grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-2">
              <Field label={`固定成本（NT$，空 = 本期支出 ${m.expense.valueMinor === null ? "資料不足" : formatTwd(m.expense.valueMinor)}）`}>
                <input inputMode="numeric" value={fixedInput} onChange={(e) => setFixedInput(e.target.value)} className={smartInputClass} style={smartInputStyle} />
              </Field>
              <Field label={`變動成本率 %（空 = 成本推導 ${derivedVariable === null ? "資料不足" : formatSmartPercent(derivedVariable)}）`}>
                <input inputMode="decimal" value={variableInput} onChange={(e) => setVariableInput(e.target.value)} className={smartInputClass} style={smartInputStyle} />
              </Field>
            </div>
            <div className="mt-3 break-words text-sm leading-6">
              {be.requiredRevenueMinor === null ? (
                <p style={{ color: SMART.muted }}>資料不足：{be.note}</p>
              ) : (
                <p>
                  損益兩平收入 <strong className="tabular-nums">{formatTwd(be.requiredRevenueMinor)}</strong>
                  {be.requiredTransactions !== null ? (
                    <> · 約 {be.requiredTransactions} 筆交易（以平均客單 {m.averageTicket.valueMinor === null ? "資料不足" : formatTwd(m.averageTicket.valueMinor)} 計）</>
                  ) : null}
                  {" "}· 貢獻毛利率 {formatSmartPercent(be.contributionMarginRatio)}
                  {variableInput.trim() !== "" || fixedInput.trim() !== "" ? "（含手動假設）" : ""}
                </p>
              )}
            </div>
          </SmartCard>
          <div className="grid min-w-0 grid-cols-1 gap-4 min-[1024px]:grid-cols-2">
            <SmartCard title="洞察">
              <InsightList insights={m.insights} />
            </SmartCard>
            <SmartCard title="對帳檢查">
              <ReconciliationList checks={m.reconciliation} />
            </SmartCard>
          </div>
        </>
      ) : null}

      {tab === "items" ? (
        <div className="grid min-w-0 grid-cols-1 gap-4 min-[1024px]:grid-cols-2">
          <SmartCard title="課程排行" subtitle="明細金額（lineTotal），含折扣資訊">
            <BarList
              rows={m.serviceRanks.map((row) => ({
                key: row.key,
                label: row.name,
                amountMinor: row.lineTotalMinor,
                hint: `${row.quantity} 次 · ${row.transactionCount} 筆 · 折扣 ${formatTwd(row.discountMinor)}`,
              }))}
              emptyText="此期間尚無課程銷售"
            />
          </SmartCard>
          <SmartCard title="產品排行" subtitle="跨來源以品名統計；福袋商品含在內">
            <BarList
              rows={m.productRanks.map((row) => ({
                key: row.key,
                label: row.name,
                amountMinor: row.lineTotalMinor,
                hint: `${row.quantity} 件 · ${row.transactionCount} 筆 · 折扣 ${formatTwd(row.discountMinor)}`,
              }))}
              emptyText="此期間尚無產品銷售"
            />
          </SmartCard>
          <SmartCard title="全部項目" subtitle="含套票購買/儲值入帳（預收）">
            <BarList
              rows={m.itemRanks.slice(0, 15).map((row) => ({
                key: row.key,
                label: `${row.name}（${row.type}）`,
                amountMinor: row.lineTotalMinor,
                hint: `${row.quantity} 單位 · ${row.transactionCount} 筆`,
              }))}
            />
          </SmartCard>
          <SmartCard title="療程完成量（analytics）">
            {analytics?.treatments.availability === "ready" && analytics.treatments.data ? (
              <div className="min-w-0 text-sm leading-6">
                <p>完成 {analytics.treatments.data.completed ?? "資料不足"} · 作廢 {analytics.treatments.data.voided ?? "資料不足"}</p>
                <BarList
                  rows={(analytics.treatments.data.byService ?? []).map((row) => ({
                    key: row.name,
                    label: row.name,
                    amountMinor: row.count,
                    hint: "完成次數（非金額）",
                  }))}
                  emptyText="尚無療程分類資料"
                />
              </div>
            ) : (
              <SectionUnavailable what="療程完成量" message={analytics?.treatments.message} />
            )}
          </SmartCard>
        </div>
      ) : null}

      {tab === "staff" ? (
        <>
          <SmartBanner level="info">
            交易只有結帳經手人，沒有服務美容師欄位；下方金額是經手人收款，不是美容師業績。美容師服務量需 analytics 療程段。
          </SmartBanner>
          <div className="grid min-w-0 grid-cols-1 gap-4 min-[1024px]:grid-cols-2">
            <SmartCard title="經手人收款（結帳者）">
              <BarList
                rows={m.staffRanks.map((row) => ({
                  key: row.staffId,
                  label: row.staffName,
                  amountMinor: row.collectedMinor,
                  hint: `${row.transactionCount} 筆 · 服務價值 ${formatTwd(row.serviceValueMinor)}`,
                }))}
                emptyText="此期間尚無交易"
              />
            </SmartCard>
            <SmartCard title="美容師服務量（analytics 療程）">
              {analytics?.treatments.availability === "ready" && analytics.treatments.data?.byStaff ? (
                <BarList
                  rows={analytics.treatments.data.byStaff.map((row) => ({
                    key: row.staffId,
                    label: row.staffName ?? row.staffId,
                    amountMinor: row.count,
                    hint: "完成療程次數（非金額）",
                  }))}
                  emptyText="尚無美容師服務量資料"
                />
              ) : (
                <SectionUnavailable what="美容師服務量" message={analytics?.treatments.message} />
              )}
            </SmartCard>
          </div>
        </>
      ) : null}

      {tab === "members" ? (
        <div className="grid min-w-0 grid-cols-1 gap-4 min-[1024px]:grid-cols-2">
          <SmartCard title="客戶消費排行（交易衍生）" subtitle={`本期消費客戶 ${m.customerCount} 位`}>
            <BarList
              rows={m.customerRanks.slice(0, 15).map((row) => ({
                key: row.customerId,
                label: row.customerName,
                amountMinor: row.collectedMinor,
                hint: `${row.transactionCount} 筆 · 最近 ${row.lastYmd}`,
              }))}
              emptyText="此期間尚無客戶交易"
            />
          </SmartCard>
          <SmartCard title="會員分析（analytics）">
            {analytics?.members.availability === "ready" && analytics.members.data ? (
              <div className="min-w-0 text-sm leading-6">
                <p className="break-words">
                  總客戶 {analytics.members.data.totalCustomers ?? "資料不足"} · 新客 {analytics.members.data.newCustomers ?? "資料不足"} ·
                  回購 {analytics.members.data.repeatCustomers ?? "資料不足"} · 沉睡 {analytics.members.data.dormantCustomers ?? "資料不足"} ·
                  VIP {analytics.members.data.vipCustomers ?? "資料不足"}
                  {analytics.members.scope === "organization" ? "（組織層級）" : ""}
                </p>
                <BarList
                  rows={(analytics.members.data.bySource ?? []).map((row) => ({
                    key: row.source,
                    label: row.source,
                    amountMinor: row.count,
                    hint: "客戶數（非金額）",
                  }))}
                  emptyText="尚無來源分類資料"
                />
              </div>
            ) : (
              <SectionUnavailable what="會員分析" message={analytics?.members.message} />
            )}
          </SmartCard>
        </div>
      ) : null}

      {tab === "activities" ? (
        <SmartCard title="活動 / 票券（analytics）" subtitle="組織層級；資格一袋一資格，折扣與福袋售價分開">
          {analytics?.activities.availability === "ready" && analytics.activities.data ? (
            <div className="min-w-0 text-sm leading-6">
              <p className="break-words">
                資格發放 {analytics.activities.data.qualificationsIssued ?? "資料不足"} · 已抽 {analytics.activities.data.qualificationsDrawn ?? "資料不足"} ·
                待抽 {analytics.activities.data.qualificationsPending ?? "資料不足"} · 票券發放 {analytics.activities.data.ticketsIssued ?? "資料不足"} ·
                已核銷 {analytics.activities.data.ticketsRedeemed ?? "資料不足"} · 核銷折扣{" "}
                {analytics.activities.data.ticketDiscountMinor == null ? "資料不足" : formatTwd(analytics.activities.data.ticketDiscountMinor)}
              </p>
              <p style={{ color: SMART.muted }}>
                本期福袋/票券收款備註 {formatTwd(m.totals.ticketCollectedMinor)}（品名辨識，已含在產品/其他）
              </p>
              <BarList
                rows={(analytics.activities.data.byActivity ?? []).map((row) => ({
                  key: row.name,
                  label: row.name,
                  amountMinor: row.discountMinor ?? 0,
                  hint: `發放 ${row.issued ?? "—"} · 已抽 ${row.drawn ?? "—"} · 核銷 ${row.redeemed ?? "—"}（金額為折扣）`,
                }))}
                emptyText="尚無活動明細"
              />
            </div>
          ) : (
            <SectionUnavailable what="活動分析" message={analytics?.activities.message} />
          )}
        </SmartCard>
      ) : null}

      {tab === "prepaid" ? (
        <>
          <section className="grid min-w-0 grid-cols-1 gap-3 min-[720px]:grid-cols-2 min-[1200px]:grid-cols-4">
            <SmartKpi label="本期預收增加" metric={m.prepaidIncrease} />
            <SmartKpi label="套票銷售（預收）" metric={{ valueMinor: m.totals.packageSalesMinor }} />
            <SmartKpi label="儲值入帳（預收）" metric={{ valueMinor: m.totals.storedValueTopUpMinor }} />
            <SmartKpi
              label="本期抵用（認列）"
              metric={{ valueMinor: m.totals.packageRedemptionValueMinor + m.totals.storedValueRedemptionMinor }}
              hint={`套票 ${formatTwd(m.totals.packageRedemptionValueMinor)} ＋ 儲值 ${formatTwd(m.totals.storedValueRedemptionMinor)}`}
            />
          </section>
          <SmartCard title="預收負債總額（analytics）" subtitle="餘額為負債；分門市不可靠時標組織層級">
            {analytics?.liabilities.availability === "ready" && analytics.liabilities.data ? (
              <ul className="min-w-0 space-y-1.5 break-words text-sm leading-6">
                <li>儲值餘額：{analytics.liabilities.data.storedValueBalanceMinor == null ? "資料不足" : formatTwd(analytics.liabilities.data.storedValueBalanceMinor)}</li>
                <li>儲值未歸屬門市：{analytics.liabilities.data.storedValueUnassignedMinor == null ? "資料不足" : formatTwd(analytics.liabilities.data.storedValueUnassignedMinor)}</li>
                <li>套票剩餘堂數：{analytics.liabilities.data.packageRemainingSessions ?? "資料不足"}</li>
                <li>套票剩餘價值（推估）：{analytics.liabilities.data.packageRemainingValueMinor == null ? "資料不足" : formatTwd(analytics.liabilities.data.packageRemainingValueMinor)}</li>
                <li>未使用票券：{analytics.liabilities.data.ticketOutstanding ?? "資料不足"} · 點數餘額：{analytics.liabilities.data.pointsBalance ?? "資料不足"}</li>
                {analytics.liabilities.data.note ? <li style={{ color: SMART.muted }}>{analytics.liabilities.data.note}</li> : null}
              </ul>
            ) : (
              <SectionUnavailable what="預收負債總額" message={analytics?.liabilities.message} />
            )}
          </SmartCard>
        </>
      ) : null}

      <SmartCard
        title="年度彙總 / 封存"
        subtitle={
          props.allRefunds
            ? "逐月即時計算；封存快照見下方封存紀錄"
            : "逐月毛收款/支出即時計算；退款全量未載入，淨實收逐月顯示資料不足（傳入 allRefunds 後完整）"
        }
        action={<ExportButtons table={monthlyExportTable(annual, year)} />}
      >
        <div className="smart-no-print mb-3 max-w-[220px]">
          <Field label="年度">
            <select value={year} onChange={(e) => setYear(Number(e.target.value))} className={smartInputClass} style={smartInputStyle}>
              {[currentYear, currentYear - 1, currentYear - 2].map((value) => (
                <option key={value} value={value}>{value} 年</option>
              ))}
            </select>
          </Field>
        </div>
        <SmartTable headers={["月份", "毛收款", "退款", "淨實收", "支出", "現金差額", "已實現", "筆數"]}>
          {annual.map((row) => (
            <tr key={row.periodMonth} className="border-t" style={{ borderColor: SMART.border }}>
              <td className="whitespace-nowrap px-3 py-2">{row.label}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{formatTwd(row.grossMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.refundMinor === null ? "資料不足" : formatTwd(row.refundMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.netMinor === null ? "資料不足" : formatTwd(row.netMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.expenseMinor === null ? "資料不足" : formatTwd(row.expenseMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.cashDeltaMinor === null ? "資料不足" : formatTwd(row.cashDeltaMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{formatTwd(row.realizedMinor)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.transactionCount}</td>
            </tr>
          ))}
        </SmartTable>
        <p className="mt-2 text-[12px]" style={{ color: SMART.muted }}>
          年度淨實收合計：
          <MetricText
            metric={{
              valueMinor: annual.every((row) => row.netMinor !== null)
                ? annual.reduce((sum, row) => sum + (row.netMinor ?? 0), 0)
                : null,
            }}
          />
          {ctx.truncation.expenses || ctx.truncation.refunds ? "（資料截斷，合計可能不完整）" : ""}
        </p>
      </SmartCard>

      <SmartCard title="報表匯出" subtitle="摘要 CSV / Excel / TSV / 列印 PDF">
        <ExportButtons table={summaryTable} />
      </SmartCard>

      <SmartSettingsPanel
        ctx={ctx}
        settings={settings}
        canWrite={data.canWrite}
        sections={["settings", "target", "cost", "archive"]}
        onPayload={data.applySettings}
        onReload={data.reloadSettings}
        closeSnapshot={(periodMonth) => {
          const range = monthRangeContaining(periodMonth);
          const withinWorkspace =
            range.startYmd >= ctx.range.startYmd && range.endYmd <= ctx.range.endYmd;
          if (!props.allRefunds && !withinWorkspace) return null;
          if (
            ctx.truncation.expenses ||
            ctx.truncation.refunds ||
            ctx.truncation.storedValue
          ) {
            return null;
          }
          const month = computeSmartMetrics({
            transactions: ctx.transactions,
            expenses: ctx.allExpenses,
            refunds: props.allRefunds ?? ctx.scopedRefunds,
            organizationId: ctx.organizationId,
            locationId: ctx.locationId,
            range,
            refundAvailability: ctx.refundAvailability,
            expenseAvailability: ctx.expenseAvailability,
            storedValueAvailability: ctx.storedValueAvailability,
            costs: settings?.availability === "ready" ? settings.costs : null,
          });
          if (month.net.valueMinor === null || month.expense.valueMinor === null) {
            return null;
          }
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
    </SmartShell>
  );
}

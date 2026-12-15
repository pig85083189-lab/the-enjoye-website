"use client";

/**
 * 支出 Smart: 總額/筆數 → 新增 → 分類彙總 → 明細。預算、固定費用、
 * 成本性質、匯出與設定面板預設收合；固定費用逾期/7 天內到期只留
 * 一行提醒入口。口徑與入帳/跳過流程不變；未標籤不猜。
 */
import { useMemo, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import {
  EXPENSE_CATEGORY_LABEL,
  EXPENSE_CATEGORY_ORDER,
  EXPENSE_LEDGER_UNAVAILABLE_MESSAGE,
  EXPENSE_PAYMENT_METHOD_LABEL,
  type ExpenseCategory,
} from "@/lib/finance/domain";
import { taipeiYmdFromInstant } from "@/lib/finance/period";
import {
  budgetUsage,
  formatSmartPercent,
  recurringDueList,
} from "@/lib/finance/smart-metrics";
import { expenseExportTable } from "@/lib/finance/smart-export";
import { newIdempotencyKey, postSmartSettingsAction } from "./smart-client";
import { SmartSettingsPanel } from "./settings-panel";
import {
  BarList,
  ExportButtons,
  Field,
  ProgressBar,
  SMART,
  SmartBanner,
  SmartButton,
  SmartCard,
  SmartDetails,
  SmartKpi,
  SmartShell,
  rangeLabel,
  smartInputClass,
  smartInputStyle,
  useSmartData,
  type SmartPageProps,
} from "./shared";

export type ExpensesSmartProps = SmartPageProps & {
  /** Parent opens the existing expense form dialog. */
  onAddExpense?: () => void;
};

const BEHAVIOR_LABEL: Record<string, string> = {
  fixed: "固定",
  variable: "變動",
  direct: "直接成本",
};

export function ExpensesSmart(props: ExpensesSmartProps) {
  const { ctx } = props;
  const data = useSmartData(props, ctx.range);
  const { metrics: m, settings } = data;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ExpenseCategory | "ALL">("ALL");
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const today = taipeiYmdFromInstant(new Date());
  const periodMonth = `${ctx.range.startYmd.slice(0, 7)}-01`;
  const expenseUnavailable = ctx.expenseAvailability === "unavailable";

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ctx.scopedExpenses.filter((row) => {
      if (category !== "ALL" && row.category !== category) return false;
      if (!q) return true;
      return [row.name, row.vendor, row.note, EXPENSE_CATEGORY_LABEL[row.category]]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [ctx.scopedExpenses, query, category]);

  const budgets =
    settings?.availability === "ready"
      ? budgetUsage(settings.budgets, periodMonth, ctx.allExpenses, !expenseUnavailable, settings.categories)
      : [];
  const due =
    settings?.availability === "ready" ? recurringDueList(settings.recurring, today) : [];
  const urgentDueCount = due.filter(
    (row) => row.status === "overdue" || row.status === "due-soon",
  ).length;
  const tagBySystemCode = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of settings?.categories ?? []) {
      if (row.systemCode && row.costBehavior) map.set(row.systemCode, row.costBehavior);
    }
    return map;
  }, [settings]);
  const expenseTotalMinor = m.totals.expenseMinor;
  const behaviorTotals = useMemo(() => {
    const totals = new Map<string, number>();
    for (const row of ctx.scopedExpenses) {
      const behavior = tagBySystemCode.get(row.category) ?? "untagged";
      totals.set(behavior, (totals.get(behavior) ?? 0) + row.amountMinor);
    }
    return [...totals.entries()].map(([key, amountMinor]) => ({
      key,
      label: key === "untagged" ? "未標籤" : BEHAVIOR_LABEL[key] ?? key,
      amountMinor,
      share: expenseTotalMinor > 0 ? amountMinor / expenseTotalMinor : 0,
    }));
  }, [ctx.scopedExpenses, tagBySystemCode, expenseTotalMinor]);
  const hasFilter = query.trim() !== "" || category !== "ALL";
  const paymentSummary = m.expenseByPayment.filter((row) => row.amountMinor !== 0);

  const actOnRecurring = async (
    action: "postRecurring" | "skipRecurring",
    recurringId: string,
    duePeriodMonth: string,
    amountMinor: number,
    amountIsEstimate: boolean,
  ) => {
    let actual = amountMinor;
    if (action === "postRecurring" && amountIsEstimate) {
      const input = window.prompt("此固定費用金額浮動，請輸入實際金額（NT$）", String(amountMinor));
      if (!input) return;
      actual = Math.round(Number(input.replace(/,/g, "")));
      if (!Number.isFinite(actual) || actual <= 0) {
        setMessage("實際金額需為正整數，未入帳。");
        return;
      }
    }
    setBusyId(recurringId + duePeriodMonth);
    const result = await postSmartSettingsAction({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      action,
      data: { recurringExpenseId: recurringId, periodMonth: duePeriodMonth, amountMinor: actual },
      idempotencyKey: newIdempotencyKey(`${action}-${recurringId}-${duePeriodMonth}`),
    });
    setBusyId(null);
    setMessage(result.message);
    if (result.ok) {
      if (result.payload?.availability === "ready") data.applySettings(result.payload);
      else data.reloadSettings();
      ctx.refreshFinance();
    }
  };

  return (
    <SmartShell>
      {expenseUnavailable ? (
        <SmartBanner level="alert">{ctx.expenseMessage || EXPENSE_LEDGER_UNAVAILABLE_MESSAGE}</SmartBanner>
      ) : null}
      {message ? <SmartBanner level="info">{message}</SmartBanner> : null}

      <section className="grid min-w-0 grid-cols-2 gap-3">
        <SmartKpi tone="expense" label="支出總額" metric={m.expense} hint={rangeLabel(ctx.range)} />
        <SmartKpi
          format="count"
          label="支出筆數"
          metric={{ valueMinor: expenseUnavailable ? null : ctx.scopedExpenses.length, note: expenseUnavailable ? "支出未知" : undefined }}
          hint={expenseUnavailable ? undefined : "本期"}
        />
      </section>

      {props.onAddExpense ? (
        <div className="smart-no-print flex min-w-0 flex-wrap items-center gap-2">
          <SmartButton variant="primary" disabled={!ctx.canCreateExpense} onClick={props.onAddExpense}>
            新增支出
          </SmartButton>
          {!ctx.canCreateExpense ? (
            <span className="text-[12px]" style={{ color: SMART.muted }}>
              只有店主與店長可新增
            </span>
          ) : null}
        </div>
      ) : null}

      {urgentDueCount > 0 ? (
        <a
          href="#smart-recurring-due"
          className="smart-no-print block min-w-0 break-words rounded-2xl border px-4 py-3 text-sm"
          style={{ background: "#FBF3E4", borderColor: "#EBD9B4", color: "#8A6D3B" }}
        >
          固定費用 {urgentDueCount} 筆待處理（逾期 / 7 天內到期），點此查看
        </a>
      ) : null}

      <SmartCard title="分類彙總">
        {expenseUnavailable ? (
          <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>支出未知</p>
        ) : (
          <BarList
            rows={m.expenseByCategory.map((row) => ({
              key: row.category,
              label: row.label,
              amountMinor: row.amountMinor,
              share: row.share,
              hint: `${row.count} 筆`,
            }))}
            emptyText="本期沒有支出"
          />
        )}
      </SmartCard>

      <SmartCard title="支出明細">
        <div className="smart-no-print mb-3 grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-2">
          <Field label="搜尋">
            <input value={query} onChange={(e) => setQuery(e.target.value)} className={smartInputClass} style={smartInputStyle} placeholder="項目 / 廠商 / 備註" />
          </Field>
          <Field label="分類">
            <select value={category} onChange={(e) => setCategory(e.target.value as ExpenseCategory | "ALL")} className={smartInputClass} style={smartInputStyle}>
              <option value="ALL">全部分類</option>
              {EXPENSE_CATEGORY_ORDER.map((code) => (
                <option key={code} value={code}>{EXPENSE_CATEGORY_LABEL[code]}</option>
              ))}
            </select>
          </Field>
        </div>
        {hasFilter || paymentSummary.length > 0 ? (
          <p className="mb-2 break-words text-sm tabular-nums" style={{ color: SMART.muted }}>
            {hasFilter ? `篩選 ${rows.length} 筆 · 小計 ${formatTwd(rows.reduce((sum, row) => sum + row.amountMinor, 0))}` : ""}
            {hasFilter && paymentSummary.length > 0 ? " · " : ""}
            {paymentSummary.length > 0
              ? `付款：${paymentSummary.map((row) => `${row.label} ${formatTwd(row.amountMinor)}`).join("、")}`
              : ""}
          </p>
        ) : null}
        {expenseUnavailable ? (
          <p className="py-8 text-center text-sm" style={{ color: SMART.muted }}>支出未知</p>
        ) : rows.length === 0 ? (
          <p className="py-8 text-center text-sm" style={{ color: SMART.muted }}>沒有符合的支出</p>
        ) : (
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            {rows.map((row) => {
              const behavior = tagBySystemCode.get(row.category);
              const meta = [
                row.expenseDate,
                EXPENSE_CATEGORY_LABEL[row.category],
                ...(behavior ? [BEHAVIOR_LABEL[behavior] ?? behavior] : []),
                ...(row.paymentMethod ? [EXPENSE_PAYMENT_METHOD_LABEL[row.paymentMethod]] : []),
              ].join(" · ");
              const sub = [row.vendor, row.note].filter(Boolean).join(" · ");
              return (
                <li key={row.id} className="flex min-w-0 items-start justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-words font-medium">{row.name}</p>
                    <p className="break-words text-[12px]" style={{ color: SMART.muted }}>{meta}</p>
                    {sub || row.receiptUrl ? (
                      <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
                        {sub}
                        {row.receiptUrl ? (
                          <>
                            {sub ? " · " : ""}
                            <a href={row.receiptUrl} target="_blank" rel="noreferrer" style={{ color: SMART.primary }}>
                              憑證
                            </a>
                          </>
                        ) : null}
                      </p>
                    ) : null}
                  </div>
                  <p className="shrink-0 tabular-nums" style={{ color: SMART.danger }}>{formatTwd(row.amountMinor)}</p>
                </li>
              );
            })}
          </ul>
        )}
        {m.expenseRatio !== null && m.expenseRatio > 0 ? (
          <p className="mt-2 text-[12px]" style={{ color: SMART.muted }}>
            占淨實收 {formatSmartPercent(m.expenseRatio)}
          </p>
        ) : null}
      </SmartCard>

      <div className="smart-no-print min-w-0">
        <SmartDetails title="匯出" subtitle="CSV・Excel・列印">
          <ExportButtons table={expenseExportTable(rows, rangeLabel(ctx.range))} />
        </SmartDetails>
      </div>

      <SmartDetails title="成本性質" subtitle="固定・變動・直接成本">
        {settings?.availability !== "ready" ? (
          <p className="py-2 text-center text-sm" style={{ color: SMART.muted }}>
            {settings?.needsSql ? "需先跑 SQL 才能設定" : "設定不可用"}
          </p>
        ) : expenseUnavailable ? (
          <p className="py-2 text-center text-sm" style={{ color: SMART.muted }}>支出未知</p>
        ) : (
          <BarList rows={behaviorTotals} emptyText="本期沒有支出" />
        )}
      </SmartDetails>

      <SmartDetails title="預算" subtitle={periodMonth.slice(0, 7)}>
        {settings?.availability !== "ready" ? (
          <p className="py-2 text-center text-sm" style={{ color: SMART.muted }}>
            {settings?.needsSql ? "需先跑 SQL 才能設定預算" : "預算資料不足"}
          </p>
        ) : budgets.length === 0 ? (
          <p className="py-2 text-center text-sm" style={{ color: SMART.muted }}>本月未設定預算</p>
        ) : (
          <ul className="min-w-0 space-y-4">
            {budgets.map((row, index) => (
              <li key={`${row.label}-${index}`} className="min-w-0">
                <div className="flex min-w-0 flex-wrap justify-between gap-2 text-sm">
                  <span className="break-words">
                    {row.label}
                    {row.overBudget ? <span style={{ color: SMART.danger }}> · 已超支</span> : row.overWarn ? <span style={{ color: SMART.gold }}> · 接近上限</span> : null}
                  </span>
                  <span className="tabular-nums" style={{ color: SMART.muted }}>
                    {row.actualMinor === null ? "資料不足" : formatTwd(row.actualMinor)} / {formatTwd(row.budget.budgetAmountMinor)}
                  </span>
                </div>
                <ProgressBar ratio={row.ratio} label={row.label} />
                {row.note ? <p className="text-[12px]" style={{ color: SMART.muted }}>{row.note}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </SmartDetails>

      <div id="smart-recurring-due" className="min-w-0">
        <SmartDetails
          title="固定費用"
          subtitle={urgentDueCount > 0 ? `${urgentDueCount} 筆待處理` : "到期提醒・確認入帳"}
          defaultOpen={urgentDueCount > 0}
        >
          {settings?.availability !== "ready" ? (
            <p className="py-2 text-center text-sm" style={{ color: SMART.muted }}>
              {settings?.needsSql ? "需先跑 SQL 才能設定固定費用" : "固定費用資料不足"}
            </p>
          ) : due.length === 0 ? (
            <p className="py-2 text-center text-sm" style={{ color: SMART.muted }}>近期沒有到期</p>
          ) : (
            <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
              {due.map((row) => (
                <li key={`${row.recurring.id}-${row.periodMonth}`} className="flex min-w-0 flex-wrap items-center justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-words font-medium">
                      {row.recurring.name} · {formatTwd(row.recurring.amountMinor)}
                      {row.recurring.amountIsEstimate ? "（浮動）" : ""}
                    </p>
                    <p className="break-words text-[12px]" style={{ color: row.status === "overdue" ? SMART.danger : SMART.muted }}>
                      {row.periodMonth.slice(0, 7)} 期 · 到期 {row.dueYmd} ·{" "}
                      {row.status === "overdue" ? "已逾期" : row.status === "due-soon" ? "7 天內到期" : row.status === "posted" ? "已處理" : "即將到期"}
                      {row.recurring.vendor ? ` · ${row.recurring.vendor}` : ""}
                    </p>
                  </div>
                  {row.status !== "posted" ? (
                    <span className="smart-no-print flex shrink-0 flex-wrap gap-2">
                      <SmartButton
                        variant="primary"
                        disabled={!data.canWrite || busyId === row.recurring.id + row.periodMonth}
                        onClick={() =>
                          void actOnRecurring("postRecurring", row.recurring.id, row.periodMonth, row.recurring.amountMinor, row.recurring.amountIsEstimate)
                        }
                      >
                        確認入帳
                      </SmartButton>
                      <SmartButton
                        disabled={!data.canWrite || busyId === row.recurring.id + row.periodMonth}
                        onClick={() =>
                          void actOnRecurring("skipRecurring", row.recurring.id, row.periodMonth, row.recurring.amountMinor, false)
                        }
                      >
                        本期跳過
                      </SmartButton>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {settings?.availability === "ready" && !data.canWrite ? (
            <p className="text-[12px]" style={{ color: SMART.muted }}>入帳 / 跳過限店主與店長</p>
          ) : null}
        </SmartDetails>
      </div>

      <SmartSettingsPanel
          ctx={ctx}
          settings={settings}
          canWrite={data.canWrite}
          sections={["budget", "recurring", "category"]}
          onPayload={data.applySettings}
          onReload={data.reloadSettings}
        />
    </SmartShell>
  );
}

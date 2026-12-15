"use client";

/**
 * 支出 Smart: category groups, budget usage, recurring due (post/skip via
 * settings route), fixed/variable/direct tags from settings categories
 * (untagged stays 未標籤 — never guessed), expense list with supplier /
 * payment / receipt URL. Expense schema is not altered; there is no
 * status column, so status shows 未設定 rather than an invented state.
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
  SettingsUnavailableBanner,
  SmartBanner,
  SmartButton,
  SmartCard,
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
      label: key === "untagged" ? "未標籤（資料不足）" : BEHAVIOR_LABEL[key] ?? key,
      amountMinor,
      share: expenseTotalMinor > 0 ? amountMinor / expenseTotalMinor : 0,
    }));
  }, [ctx.scopedExpenses, tagBySystemCode, expenseTotalMinor]);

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
      <SettingsUnavailableBanner settings={settings} loading={data.loading} />
      {message ? <SmartBanner level="info">{message}</SmartBanner> : null}

      <section className="grid min-w-0 grid-cols-1 gap-3 min-[720px]:grid-cols-3">
        <SmartKpi tone="expense" label="支出總額" metric={m.expense} hint={rangeLabel(ctx.range)} />
        <SmartKpi
          format="count"
          label="支出筆數"
          metric={{ valueMinor: expenseUnavailable ? null : ctx.scopedExpenses.length, note: expenseUnavailable ? "支出未知" : undefined }}
          hint={expenseUnavailable ? "支出未知" : "本期支出筆數"}
        />
        <SmartKpi
          format="count"
          label="固定費用待處理"
          metric={{
            valueMinor:
              settings?.availability === "ready"
                ? due.filter((row) => row.status === "overdue" || row.status === "due-soon").length
                : null,
            note: settings?.availability === "ready" ? undefined : "財務設定不可用，資料不足",
          }}
          hint={settings?.availability === "ready" ? "逾期 + 7 天內到期" : "財務設定不可用，資料不足"}
        />
      </section>

      {props.onAddExpense ? (
        <div className="smart-no-print">
          <SmartButton variant="primary" disabled={!ctx.canCreateExpense} onClick={props.onAddExpense}>
            新增支出
          </SmartButton>
          {!ctx.canCreateExpense ? (
            <span className="ml-2 text-[12px]" style={{ color: SMART.muted }}>
              只有店主與店長可以新增
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-4 min-[1024px]:grid-cols-2">
        <SmartCard title="分類彙總" subtitle="系統分類；自訂子分類實際數需第二期 category_id">
          {expenseUnavailable ? (
            <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>支出未知，分類資料不足</p>
          ) : (
            <BarList
              rows={m.expenseByCategory.map((row) => ({
                key: row.category,
                label: row.label,
                amountMinor: row.amountMinor,
                share: row.share,
                hint: `${row.count} 筆`,
              }))}
              emptyText="此期間尚無支出"
            />
          )}
        </SmartCard>
        <SmartCard title="固定 / 變動 / 直接成本" subtitle="標籤來自財務設定分類；未標籤不猜">
          {settings?.availability !== "ready" ? (
            <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>
              財務設定不可用，成本性質標籤資料不足（先顯示上方系統分類）
            </p>
          ) : expenseUnavailable ? (
            <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>支出未知，資料不足</p>
          ) : (
            <BarList rows={behaviorTotals} emptyText="此期間尚無支出" />
          )}
        </SmartCard>
      </div>

      <SmartCard title="預算使用" subtitle={`${periodMonth.slice(0, 7)} · 實際數以系統分類對映`}>
        {settings?.availability !== "ready" ? (
          <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>
            {settings?.needsSql ? "需先跑 SQL 才能設定預算" : "預算資料不足"}
          </p>
        ) : budgets.length === 0 ? (
          <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>本月尚未設定預算</p>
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
      </SmartCard>

      <SmartCard title="固定費用到期" subtitle="人工確認入帳；跳過也會留紀錄，不會一直提醒">
        {settings?.availability !== "ready" ? (
          <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>
            {settings?.needsSql ? "需先跑 SQL 才能設定固定費用" : "固定費用資料不足"}
          </p>
        ) : due.length === 0 ? (
          <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>近期無固定費用到期</p>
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
                  <span className="smart-no-print flex shrink-0 gap-2">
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
          <p className="mt-2 text-[12px]" style={{ color: SMART.muted }}>入帳/跳過限店主與店長。</p>
        ) : null}
      </SmartCard>

      <SmartCard
        title="支出明細"
        subtitle="供應商/付款方式/憑證連結；狀態欄位尚未建立，顯示未設定"
        action={<ExportButtons table={expenseExportTable(rows, rangeLabel(ctx.range))} />}
      >
        <div className="smart-no-print mb-3 grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-2">
          <Field label="搜尋項目 / 廠商 / 備註">
            <input value={query} onChange={(e) => setQuery(e.target.value)} className={smartInputClass} style={smartInputStyle} />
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
        <p className="mb-2 break-words text-sm" style={{ color: SMART.muted }}>
          篩選 {rows.length} 筆 · 小計 {formatTwd(rows.reduce((sum, row) => sum + row.amountMinor, 0))}
          {query || category !== "ALL" ? "（篩選小計 ≠ 期間合計）" : ""}
          {" "}· 付款方式彙總：
          {m.expenseByPayment.map((row) => `${row.label} ${formatTwd(row.amountMinor)}`).join("、") || "資料不足"}
        </p>
        {expenseUnavailable ? (
          <p className="py-8 text-center text-sm" style={{ color: SMART.muted }}>支出未知，明細資料不足</p>
        ) : rows.length === 0 ? (
          <p className="py-8 text-center text-sm" style={{ color: SMART.muted }}>符合篩選的支出為 0 筆</p>
        ) : (
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            {rows.map((row) => (
              <li key={row.id} className="flex min-w-0 items-start justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <p className="break-words font-medium">{row.name}</p>
                  <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
                    {row.expenseDate} · {EXPENSE_CATEGORY_LABEL[row.category]}
                    {tagBySystemCode.get(row.category) ? ` · ${BEHAVIOR_LABEL[tagBySystemCode.get(row.category) ?? ""]}` : ""} ·{" "}
                    {row.paymentMethod ? EXPENSE_PAYMENT_METHOD_LABEL[row.paymentMethod] : "付款未設定"} · 狀態未設定
                  </p>
                  <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
                    供應商 {row.vendor || "—"}
                    {row.note ? ` · ${row.note}` : ""}
                    {row.receiptUrl ? (
                      <>
                        {" "}·{" "}
                        <a href={row.receiptUrl} target="_blank" rel="noreferrer" style={{ color: SMART.primary }}>
                          憑證
                        </a>
                      </>
                    ) : null}
                  </p>
                </div>
                <p className="shrink-0 tabular-nums" style={{ color: SMART.danger }}>{formatTwd(row.amountMinor)}</p>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[12px]" style={{ color: SMART.muted }}>
          支出占比（占淨實收）{formatSmartPercent(m.expenseRatio)}
        </p>
      </SmartCard>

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

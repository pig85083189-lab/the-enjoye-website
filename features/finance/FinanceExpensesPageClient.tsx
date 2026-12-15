"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { formatTwd } from "@/lib/commerce/money";
import {
  EXPENSE_LEDGER_UNAVAILABLE_MESSAGE,
  EXPENSE_WRITE_CLOSED_MESSAGE,
} from "@/lib/finance/domain";
import { buildFinanceExpenseRows } from "@/lib/finance/expense";
import { formatShortYmd, taipeiYmdFromInstant } from "@/lib/finance/period";
import { listMemberships } from "@/lib/tenant/organization-store";
import { ExpenseFormDialog } from "./ExpenseFormDialog";
import { FinanceWorkspace, type FinanceWorkspaceContext } from "./FinanceWorkspace";
import { ExpensesSmart } from "./smart";

function ExpensesBody({ ctx }: { ctx: FinanceWorkspaceContext }) {
  const nowYmd = taipeiYmdFromInstant(new Date());
  const [query, setQuery] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  // Single period source: the workspace 日/週/月/自訂 selector above, so this
  // list always matches 營運總覽 / 月報表 expense totals for the same period.
  const listRange = ctx.range;
  const staffNameById = useMemo(() => {
    const names: Record<string, string> = {};
    for (const row of listMemberships(ctx.organizationId)) {
      names[row.userId] = row.displayName;
    }
    return names;
  }, [ctx.organizationId]);
  const rows = buildFinanceExpenseRows({
    expenses: ctx.allExpenses,
    organizationId: ctx.organizationId,
    locationId: ctx.locationId,
    range: listRange,
    query,
    staffNameById,
  });

  const writeOpen = ctx.expenseRemoteWritePilot && ctx.expenseAvailability === "ready";
  const formDisabled = !ctx.canCreateExpense || !writeOpen;
  const addButton = writeOpen ? (
    <Button
      fullWidth
      variant={formDisabled ? "outline" : "primary"}
      disabled={formDisabled}
      aria-disabled={formDisabled}
      data-expense-add
      onClick={() => {
        if (formDisabled) return;
        setSheetOpen(true);
      }}
    >
      新增支出
    </Button>
  ) : null;

  return (
    <>
      <ExpensesSmart ctx={ctx} allRefunds={ctx.allRefunds} onAddExpense={writeOpen && ctx.canCreateExpense ? () => setSheetOpen(true) : undefined} />
      {ctx.expenseAvailability === "unavailable" ? (
        <Card padding="md">
          <p className="text-sm text-[#B15B5B]">{ctx.expenseMessage || EXPENSE_LEDGER_UNAVAILABLE_MESSAGE}</p>
        </Card>
      ) : null}
      {!ctx.expenseRemoteWritePilot && ctx.expenseAvailability !== "unavailable" ? (
        <Card padding="md">
          <p className="text-sm text-secondary-text" data-expense-write-closed>
            {EXPENSE_WRITE_CLOSED_MESSAGE}
          </p>
        </Card>
      ) : null}
      {writeOpen && !ctx.canCreateExpense ? (
        <Card padding="md">
          <p className="text-sm text-secondary-text" data-expense-role-closed>
            支出新增已開放，但你的角色不能新增支出（只有店主與店長可以新增）。
          </p>
        </Card>
      ) : null}
      <div className="space-y-3">
        <p className="text-sm text-secondary-text">
          本期 {rows.length} 筆支出 · 合計{" "}
          <span className="font-semibold tabular-nums text-text">
            {formatTwd(rows.reduce((sum, row) => sum + row.amountMinor, 0))}
          </span>
          （期間跟隨上方日/週/月/自訂，與總覽、月報表一致；搜尋時為搜尋結果合計）
        </p>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜尋項目 / 廠商 / 備註"
          className="min-h-11 w-full rounded-2xl border border-border bg-surface px-4 text-sm"
        />
        {addButton}
        <Card padding="none">
          <div className="hidden min-w-0 overflow-x-auto min-[1024px]:block">
            <table className="w-full min-w-0 text-left text-sm">
              <thead>
                <tr className="border-b border-border text-[12px] text-secondary-text">
                  <th className="px-4 py-3 font-medium">日期</th>
                  <th className="px-4 py-3 font-medium">分類</th>
                  <th className="px-4 py-3 font-medium">名稱</th>
                  <th className="px-4 py-3 font-medium">金額</th>
                  <th className="px-4 py-3 font-medium">付款方式</th>
                  <th className="px-4 py-3 font-medium">廠商</th>
                  <th className="px-4 py-3 font-medium">建立人</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-secondary-text">
                      此期間尚無支出紀錄
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => (
                    <tr key={row.id} className="border-t border-border">
                      <td className="px-4 py-3 tabular-nums">{formatShortYmd(row.expenseDate)}</td>
                      <td className="px-4 py-3">{row.categoryLabel}</td>
                      <td className="px-4 py-3">{row.name}</td>
                      <td className="px-4 py-3 tabular-nums">{formatTwd(row.amountMinor)}</td>
                      <td className="px-4 py-3">{row.paymentLabel}</td>
                      <td className="px-4 py-3 text-secondary-text">{row.vendor || "—"}</td>
                      <td className="px-4 py-3 text-secondary-text">{row.createdByLabel}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <ul className="divide-y divide-border min-[1024px]:hidden">
            {rows.length === 0 ? (
              <li className="px-4 py-10 text-center text-sm text-secondary-text">此期間尚無支出紀錄</li>
            ) : (
              rows.map((row) => (
                <li key={row.id} className="px-4 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-text">{row.name}</p>
                      <p className="text-[12px] text-secondary-text">
                        {formatShortYmd(row.expenseDate)} · {row.categoryLabel} · {row.paymentLabel}
                      </p>
                      <p className="text-[12px] text-secondary-text">
                        {row.vendor || "—"} · {row.createdByLabel}
                      </p>
                    </div>
                    <p className="shrink-0 tabular-nums text-sm text-[#B15B5B]">
                      {formatTwd(row.amountMinor)}
                    </p>
                  </div>
                </li>
              ))
            )}
          </ul>
        </Card>
      </div>
      {sheetOpen && writeOpen ? (
        <ExpenseFormDialog
          open
          organizationId={ctx.organizationId}
          locationId={ctx.locationId}
          defaultDate={nowYmd}
          canCreate={ctx.canCreateExpense}
          writeEnabled={writeOpen}
          onClose={() => setSheetOpen(false)}
          onCreated={() => ctx.refreshFinance()}
        />
      ) : null}
    </>
  );
}

export function FinanceExpensesPageClient({
  financeRemoteReadPilot,
  expenseRemoteWritePilot,
}: {
  financeRemoteReadPilot: boolean;
  expenseRemoteWritePilot: boolean;
}) {
  return (
    <FinanceWorkspace
      financeRemoteReadPilot={financeRemoteReadPilot}
      expenseRemoteWritePilot={expenseRemoteWritePilot}
      title="支出記帳"
      description={
        expenseRemoteWritePilot
          ? "記錄店舖支出。只有店主與店長可以新增。"
          : "記錄店舖支出。目前只能查看，還不能新增（新增開關未開啟）。"
      }
    >
      {(ctx) => <ExpensesBody ctx={ctx} />}
    </FinanceWorkspace>
  );
}

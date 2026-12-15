"use client";

import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { EXPENSE_WRITE_CLOSED_MESSAGE } from "@/lib/finance/domain";
import { taipeiYmdFromInstant } from "@/lib/finance/period";
import { ExpenseFormDialog } from "./ExpenseFormDialog";
import { FinanceWorkspace, type FinanceWorkspaceContext } from "./FinanceWorkspace";
import { ExpensesSmart } from "./smart";

function ExpensesBody({ ctx }: { ctx: FinanceWorkspaceContext }) {
  const nowYmd = taipeiYmdFromInstant(new Date());
  const [sheetOpen, setSheetOpen] = useState(false);

  const writeOpen = ctx.expenseRemoteWritePilot && ctx.expenseAvailability === "ready";
  // 新增入口只留 ExpensesSmart 一處；下方僅權限提示與原新增對話框。
  // 支出不可用提示已由 ExpensesSmart 顯示，不再重複。
  return (
    <>
      <ExpensesSmart ctx={ctx} allRefunds={ctx.allRefunds} onAddExpense={writeOpen && ctx.canCreateExpense ? () => setSheetOpen(true) : undefined} />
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
            只有店主與店長可新增支出。
          </p>
        </Card>
      ) : null}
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
      description="記錄店舖支出。"
    >
      {(ctx) => <ExpensesBody ctx={ctx} />}
    </FinanceWorkspace>
  );
}

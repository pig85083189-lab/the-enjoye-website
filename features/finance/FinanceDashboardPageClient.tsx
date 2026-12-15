"use client";

import { FinanceWorkspace } from "./FinanceWorkspace";
import { OverviewSmart } from "./smart";

export function FinanceDashboardPageClient({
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
      title="營運總覽"
      description="查看店舖的收入、支出與營運狀況"
    >
      {(ctx) => <OverviewSmart ctx={ctx} allRefunds={ctx.allRefunds} />}
    </FinanceWorkspace>
  );
}

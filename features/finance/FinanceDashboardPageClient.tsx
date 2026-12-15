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
      description="先看本期淨實收、支出與利益"
    >
      {(ctx) => <OverviewSmart ctx={ctx} allRefunds={ctx.allRefunds} />}
    </FinanceWorkspace>
  );
}

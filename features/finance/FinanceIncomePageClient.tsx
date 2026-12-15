"use client";

import Link from "next/link";
import { formatTwd } from "@/lib/commerce/money";
import { buildFinanceIncomeRows } from "@/lib/finance/income";
import { FINANCE_REFUND_SOURCE_LABEL } from "@/lib/finance/refund";
import { taipeiYmdFromInstant } from "@/lib/finance/period";
import { isFinanceStoredValueSyntheticId } from "@/lib/finance/stored-value";
import { Card } from "@/components/ui/Card";
import { FinanceWorkspace, type FinanceWorkspaceContext } from "./FinanceWorkspace";
import { IncomeSmart } from "./smart";

function IncomeBody({ ctx }: { ctx: FinanceWorkspaceContext }) {
  const rows = buildFinanceIncomeRows({
    transactions: ctx.transactions,
    organizationId: ctx.organizationId,
    locationId: ctx.locationId,
    range: ctx.range,
    customers: ctx.customers,
    staff: Object.entries(ctx.staffNameById).map(([id, displayName]) => ({
      id,
      displayName,
    })),
  });
  const collectedTotal = rows.reduce((sum, row) => sum + row.collectedMinor, 0);
  const refundUnavailable = ctx.refundAvailability === "unavailable";
  const refunds = ctx.scopedRefunds;

  return (
    <>
      <p className="text-sm text-secondary-text">
        本期 {rows.length} 筆已完成交易 · 收款合計{" "}
        <span className="font-semibold tabular-nums text-text">
          {formatTwd(collectedTotal)}
        </span>
        {refundUnavailable ? (
          <>（退款資料尚未啟用，尚未扣退款，不是淨實收）</>
        ) : (
          <>
            {" "}− 本期退款{" "}
            <span className="font-semibold tabular-nums text-text">
              {formatTwd(ctx.totals.refundMinor)}
            </span>
            {" "}= 淨實收{" "}
            <span className="font-semibold tabular-nums text-text">
              {formatTwd(ctx.totals.netCollectedMinor)}
            </span>
            （應與營運總覽、月報表一致；已作廢交易不計入收款、退款不重複扣）
          </>
        )}
      </p>
      <Card padding="none">
      <div className="hidden min-w-0 overflow-x-auto min-[1024px]:block">
        <table className="w-full min-w-0 text-left text-sm">
          <thead>
            <tr className="border-b border-border text-[12px] text-secondary-text">
              <th className="px-4 py-3 font-medium">日期</th>
              <th className="px-4 py-3 font-medium">交易編號</th>
              <th className="px-4 py-3 font-medium">客戶</th>
              <th className="px-4 py-3 font-medium">內容</th>
              <th className="px-4 py-3 font-medium">收入類型</th>
              <th className="px-4 py-3 font-medium">服務價值</th>
              <th className="px-4 py-3 font-medium">套票/儲值抵用</th>
              <th className="px-4 py-3 font-medium">實際收款</th>
              <th className="px-4 py-3 font-medium">付款方式</th>
              <th className="px-4 py-3 font-medium">經手人</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={10} className="px-4 py-10 text-center text-secondary-text">
                  此期間尚無收入紀錄
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.transactionId} className="border-t border-border">
                  <td className="px-4 py-3 tabular-nums text-secondary-text">
                    {row.dateLabel}
                    <span className="block text-[11px]">{row.timeLabel}</span>
                  </td>
                  <td className="px-4 py-3">
                    {isFinanceStoredValueSyntheticId(row.transactionId) ? (
                      <span className="font-medium text-text">{row.transactionNumber}</span>
                    ) : (
                      <Link
                        href={`/staff/transactions?id=${encodeURIComponent(row.transactionId)}`}
                        className="font-medium text-primary"
                      >
                        {row.transactionNumber}
                      </Link>
                    )}
                  </td>
                  <td className="px-4 py-3">{row.customerName}</td>
                  <td className="px-4 py-3">{row.content}</td>
                  <td className="px-4 py-3">{row.incomeKindLabel}</td>
                  <td className="px-4 py-3 tabular-nums">{formatTwd(row.serviceValueMinor)}</td>
                  <td className="px-4 py-3 tabular-nums text-secondary-text">
                    {row.packageOffsetMinor + row.storedValueOffsetMinor > 0
                      ? `−${formatTwd(row.packageOffsetMinor + row.storedValueOffsetMinor)}`
                      : "—"}
                  </td>
                  <td className="px-4 py-3 tabular-nums font-medium">{formatTwd(row.collectedMinor)}</td>
                  <td className="px-4 py-3">{row.paymentLabel}</td>
                  <td className="px-4 py-3 text-secondary-text">{row.staffName}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <ul className="divide-y divide-border min-[1024px]:hidden">
        {rows.length === 0 ? (
          <li className="px-4 py-10 text-center text-sm text-secondary-text">此期間尚無收入紀錄</li>
        ) : (
          rows.map((row) => {
            const body = (
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-text">{row.content}</p>
                  <p className="mt-0.5 text-[12px] text-secondary-text">
                    {row.customerName} · {row.incomeKindLabel} · {row.paymentLabel}
                  </p>
                  <p className="mt-0.5 text-[12px] text-secondary-text">
                    {row.transactionNumber} · {row.dateLabel}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-sm font-medium tabular-nums text-text">
                    實收 {formatTwd(row.collectedMinor)}
                  </p>
                  {row.serviceValueMinor > 0 ? (
                    <p className="text-[12px] text-secondary-text">
                      服務價值 {formatTwd(row.serviceValueMinor)}
                    </p>
                  ) : null}
                </div>
              </div>
            );
            return (
              <li key={row.transactionId} className="px-4 py-3">
                {isFinanceStoredValueSyntheticId(row.transactionId) ? (
                  <div className="block">{body}</div>
                ) : (
                  <Link
                    href={`/staff/transactions?id=${encodeURIComponent(row.transactionId)}`}
                    className="block"
                  >
                    {body}
                  </Link>
                )}
              </li>
            );
          })
        )}
      </ul>
      </Card>
      {!refundUnavailable ? (
        <Card padding="md">
          <h2 className="text-base font-semibold text-text">本期退款 / 作廢</h2>
          <p className="mt-1 text-[12px] text-secondary-text">
            退款在退款發生的期間扣減，並標示原交易日期；原交易已作廢者已排除在收款外，不重複扣；退回儲值餘額不計現金退款。
          </p>
          {refunds.length === 0 ? (
            <p className="py-6 text-center text-sm text-secondary-text">此期間尚無退款或作廢紀錄</p>
          ) : (
            <ul className="mt-2 divide-y divide-border">
              {refunds.map((row) => (
                <li key={row.id} className="flex items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-text">
                      {FINANCE_REFUND_SOURCE_LABEL[row.source]}
                      {row.originalTransactionNumber
                        ? ` · ${row.originalTransactionNumber}`
                        : ""}
                    </p>
                    <p className="text-[12px] text-secondary-text">
                      退款日 {row.refundYmd}
                      {row.originalCompletedAt
                        ? ` · 原交易 ${taipeiYmdFromInstant(row.originalCompletedAt)}`
                        : ""}
                      {row.originalStatus === "VOIDED"
                        ? " · 原交易已作廢，不重複扣"
                        : ""}
                      {row.storedValueReturnedMinor > 0
                        ? ` · 退回儲值 ${formatTwd(row.storedValueReturnedMinor)}（不計現金）`
                        : ""}
                    </p>
                  </div>
                  <p className="shrink-0 text-right text-sm tabular-nums text-[#B15B5B]">
                    {row.deductedMinor > 0 ? `−${formatTwd(row.deductedMinor)}` : "不扣減"}
                    {row.amountMinor !== row.deductedMinor ? (
                      <span className="block text-[12px] text-secondary-text">
                        退款金額 {formatTwd(row.amountMinor)}
                      </span>
                    ) : null}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
    </>
  );
}

export function FinanceIncomePageClient({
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
      title="收入紀錄"
      description="已完成交易、一般儲值入帳與儲值票購買的收款紀錄，退款在下方另外列出"
    >
      {(ctx) => <IncomeSmart ctx={ctx} allRefunds={ctx.allRefunds} />}
    </FinanceWorkspace>
  );
}

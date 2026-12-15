"use client";

/**
 * 收入 Smart: summary reconciliation, category tabs, search/filter
 * (staff/payment/status/amount/date), pagination, expandable detail,
 * CSV + Excel-compatible TSV/XLS + print/PDF (window.print).
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { formatTwd } from "@/lib/commerce/money";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "@/lib/commerce/domain";
import {
  FINANCE_INCOME_KIND_LABEL,
  type FinanceIncomeKind,
} from "@/lib/finance/domain";
import { FINANCE_REFUND_SOURCE_LABEL } from "@/lib/finance/refund";
import { isFinanceStoredValueSyntheticId } from "@/lib/finance/stored-value";
import {
  buildSmartIncomeRows,
  filterSmartIncomeRows,
  paginate,
  type SmartIncomeFilter,
} from "@/lib/finance/smart-metrics";
import { incomeExportTable } from "@/lib/finance/smart-export";
import {
  ExportButtons,
  Field,
  SMART,
  SmartBanner,
  SmartButton,
  SmartCard,
  SmartShell,
  SmartTabs,
  rangeLabel,
  smartInputClass,
  smartInputStyle,
  useSmartData,
  type SmartPageProps,
} from "./shared";

const PAGE_SIZE = 20;
type KindTab = FinanceIncomeKind | "ALL";

export function IncomeSmart(props: SmartPageProps) {
  const { ctx } = props;
  const data = useSmartData(props, ctx.range);
  const m = data.metrics;
  const [kind, setKind] = useState<KindTab>("ALL");
  const [query, setQuery] = useState("");
  const [staffId, setStaffId] = useState("ALL");
  const [payment, setPayment] = useState<PaymentMethod | "ALL">("ALL");
  const [status, setStatus] = useState<"COMPLETED" | "VOIDED" | "ALL">("COMPLETED");
  const [minAmount, setMinAmount] = useState("");
  const [maxAmount, setMaxAmount] = useState("");
  const [startYmd, setStartYmd] = useState(ctx.range.startYmd);
  const [endYmd, setEndYmd] = useState(ctx.range.endYmd);
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const rows = useMemo(
    () =>
      buildSmartIncomeRows({
        transactions: ctx.transactions,
        organizationId: ctx.organizationId,
        locationId: ctx.locationId,
        range: ctx.range,
        customerNameById: Object.fromEntries(ctx.customers.map((row) => [row.id, row.name])),
        staffNameById: ctx.staffNameById,
      }),
    [ctx],
  );
  const filter: SmartIncomeFilter = {
    query,
    kind,
    staffId,
    paymentMethod: payment,
    status,
    minMinor: minAmount.trim() ? Number(minAmount) : null,
    maxMinor: maxAmount.trim() ? Number(maxAmount) : null,
    startYmd: startYmd || null,
    endYmd: endYmd || null,
  };
  const filtered = useMemo(() => filterSmartIncomeRows(rows, filter), [rows, query, kind, staffId, payment, status, minAmount, maxAmount, startYmd, endYmd]); // eslint-disable-line react-hooks/exhaustive-deps
  const paged = paginate(filtered, page, PAGE_SIZE);
  const filteredCollected = filtered.reduce((sum, row) => sum + row.collectedMinor, 0);
  const refundUnavailable = ctx.refundAvailability === "unavailable";

  const resetPage = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setPage(1);
  };

  return (
    <SmartShell>
      <SmartCard
        title="收入摘要"
        subtitle={`${rangeLabel(ctx.range)} · 與營運總覽、月報表同一口徑`}
        action={<ExportButtons table={incomeExportTable(filtered, rangeLabel(ctx.range), refundUnavailable ? ["退款資料尚未啟用，尚未扣退款，不是淨實收"] : [])} />}
      >
        <p className="break-words text-sm leading-6">
          本期 {m.transactionCount} 筆已完成交易 · 毛收款{" "}
          <strong className="tabular-nums">{formatTwd(m.totals.collectedRevenueMinor)}</strong>
          {refundUnavailable ? (
            <>（退款資料尚未啟用，尚未扣退款，不是淨實收）</>
          ) : (
            <>
              {" "}− 退款 <strong className="tabular-nums">{formatTwd(m.totals.refundMinor)}</strong>
              {" "}= 淨實收 <strong className="tabular-nums">{formatTwd(m.totals.netCollectedMinor)}</strong>
            </>
          )}
          。篩選小計 {filtered.length} 筆 / {formatTwd(filteredCollected)}（篩選小計 ≠ 期間合計）。
        </p>
      </SmartCard>

      <div className="smart-no-print min-w-0 space-y-3">
        <SmartTabs
          ariaLabel="收入分類"
          value={kind}
          onChange={resetPage(setKind)}
          tabs={[
            { id: "ALL" as const, label: "全部" },
            ...(Object.keys(FINANCE_INCOME_KIND_LABEL) as FinanceIncomeKind[]).map((id) => ({
              id,
              label: FINANCE_INCOME_KIND_LABEL[id],
            })),
          ]}
        />
        <div className="grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-2 min-[1024px]:grid-cols-4">
          <Field label="搜尋（編號/客戶/內容/經手人）">
            <input value={query} onChange={(e) => resetPage(setQuery)(e.target.value)} className={smartInputClass} style={smartInputStyle} placeholder="關鍵字" />
          </Field>
          <Field label="經手人">
            <select value={staffId} onChange={(e) => resetPage(setStaffId)(e.target.value)} className={smartInputClass} style={smartInputStyle}>
              <option value="ALL">全部</option>
              {Object.entries(ctx.staffNameById).map(([id, name]) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
          </Field>
          <Field label="付款方式">
            <select value={payment} onChange={(e) => resetPage(setPayment)(e.target.value as PaymentMethod | "ALL")} className={smartInputClass} style={smartInputStyle}>
              <option value="ALL">全部</option>
              {(Object.keys(PAYMENT_METHOD_LABEL) as PaymentMethod[]).map((id) => (
                <option key={id} value={id}>{PAYMENT_METHOD_LABEL[id]}</option>
              ))}
            </select>
          </Field>
          <Field label="狀態">
            <select value={status} onChange={(e) => resetPage(setStatus)(e.target.value as typeof status)} className={smartInputClass} style={smartInputStyle}>
              <option value="COMPLETED">已完成</option>
              <option value="VOIDED">已作廢</option>
              <option value="ALL">全部狀態</option>
            </select>
          </Field>
          <Field label="實收最低（NT$）">
            <input inputMode="numeric" value={minAmount} onChange={(e) => resetPage(setMinAmount)(e.target.value)} className={smartInputClass} style={smartInputStyle} />
          </Field>
          <Field label="實收最高（NT$）">
            <input inputMode="numeric" value={maxAmount} onChange={(e) => resetPage(setMaxAmount)(e.target.value)} className={smartInputClass} style={smartInputStyle} />
          </Field>
          <Field label="日期起（期間內）">
            <input type="date" value={startYmd} min={ctx.range.startYmd} max={ctx.range.endYmd} onChange={(e) => resetPage(setStartYmd)(e.target.value)} className={smartInputClass} style={smartInputStyle} />
          </Field>
          <Field label="日期訖（期間內）">
            <input type="date" value={endYmd} min={ctx.range.startYmd} max={ctx.range.endYmd} onChange={(e) => resetPage(setEndYmd)(e.target.value)} className={smartInputClass} style={smartInputStyle} />
          </Field>
        </div>
      </div>

      <SmartCard title="收入明細" subtitle="點「明細」展開項目與付款；儲值合成列無交易連結">
        {paged.pageRows.length === 0 ? (
          <p className="py-8 text-center text-sm" style={{ color: SMART.muted }}>
            符合篩選的收入紀錄為 0 筆
          </p>
        ) : (
          <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
            {paged.pageRows.map((row) => {
              const expanded = expandedId === row.transaction.id;
              return (
                <li key={row.transaction.id} className="min-w-0 py-3">
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium">{row.content}</p>
                      <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
                        {row.ymd} · {row.customerName} · {FINANCE_INCOME_KIND_LABEL[row.incomeKind]} ·{" "}
                        {row.paymentMethods.map((method) => PAYMENT_METHOD_LABEL[method]).join("、") || "無需付款"} · 經手 {row.staffName}
                      </p>
                      <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
                        {isFinanceStoredValueSyntheticId(row.transaction.id) ? (
                          row.transaction.transactionNumber
                        ) : (
                          <Link href={`/staff/transactions?id=${encodeURIComponent(row.transaction.id)}`} style={{ color: SMART.primary }}>
                            {row.transaction.transactionNumber}
                          </Link>
                        )}
                        {row.transaction.status === "VOIDED" ? " · 已作廢（不計收款）" : ""}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-semibold tabular-nums">實收 {formatTwd(row.collectedMinor)}</p>
                      {row.packageOffsetMinor + row.storedValueOffsetMinor > 0 ? (
                        <p className="text-[12px] tabular-nums" style={{ color: SMART.muted }}>
                          抵用 −{formatTwd(row.packageOffsetMinor + row.storedValueOffsetMinor)}
                        </p>
                      ) : null}
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setExpandedId(expanded ? null : row.transaction.id)}
                        className="smart-no-print mt-1 min-h-11 rounded-full border px-3 text-[12px]"
                        style={{ borderColor: SMART.border, color: SMART.primary }}
                      >
                        {expanded ? "收起" : "明細"}
                      </button>
                    </div>
                  </div>
                  {expanded ? (
                    <div className="mt-2 min-w-0 break-words rounded-2xl px-3 py-2 text-[13px] leading-6" style={{ background: SMART.soft }}>
                      <p>服務價值 {formatTwd(row.serviceValueMinor)} · 折扣 {formatTwd(row.discountMinor)} · 套票抵用 {formatTwd(row.packageOffsetMinor)} · 儲值抵用 {formatTwd(row.storedValueOffsetMinor)}</p>
                      <ul className="mt-1 space-y-1">
                        {row.transaction.items.map((item) => (
                          <li key={item.id} className="flex min-w-0 flex-wrap justify-between gap-2">
                            <span className="min-w-0 break-words">{item.nameSnapshot} × {item.quantity}</span>
                            <span className="tabular-nums">{formatTwd(item.lineTotal)}</span>
                          </li>
                        ))}
                      </ul>
                      <p className="mt-1" style={{ color: SMART.muted }}>
                        付款：{row.transaction.payments.map((p) => `${PAYMENT_METHOD_LABEL[p.method]} ${formatTwd(p.amount)}`).join("、") || "無需付款"}
                      </p>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        <div className="smart-no-print mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span style={{ color: SMART.muted }}>
            第 {paged.page} / {paged.pageCount} 頁 · 共 {paged.total} 筆
          </span>
          <span className="flex gap-2">
            <SmartButton disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)}>上一頁</SmartButton>
            <SmartButton disabled={paged.page >= paged.pageCount} onClick={() => setPage(paged.page + 1)}>下一頁</SmartButton>
          </span>
        </div>
      </SmartCard>

      {refundUnavailable ? (
        <SmartBanner>退款資料尚未啟用，本頁收款尚未扣退款，不是淨實收。</SmartBanner>
      ) : (
        <SmartCard title="本期退款 / 作廢" subtitle="退款期扣減；原交易已作廢不重複扣；退回儲值不計現金">
          {ctx.scopedRefunds.length === 0 ? (
            <p className="py-6 text-center text-sm" style={{ color: SMART.muted }}>此期間尚無退款或作廢紀錄</p>
          ) : (
            <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
              {ctx.scopedRefunds.map((row) => (
                <li key={row.id} className="flex min-w-0 items-start justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-words font-medium">
                      {FINANCE_REFUND_SOURCE_LABEL[row.source]}
                      {row.originalTransactionNumber ? ` · ${row.originalTransactionNumber}` : ""}
                    </p>
                    <p className="break-words text-[12px]" style={{ color: SMART.muted }}>
                      退款日 {row.refundYmd}
                      {row.originalStatus === "VOIDED" ? " · 原交易已作廢，不重複扣" : ""}
                      {row.storedValueReturnedMinor > 0 ? ` · 退回儲值 ${formatTwd(row.storedValueReturnedMinor)}（不計現金）` : ""}
                    </p>
                  </div>
                  <p className="shrink-0 tabular-nums" style={{ color: SMART.danger }}>
                    {row.deductedMinor > 0 ? `−${formatTwd(row.deductedMinor)}` : "不扣減"}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </SmartCard>
      )}
    </SmartShell>
  );
}

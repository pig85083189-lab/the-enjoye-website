"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import {
  employeeServiceStats,
  employeeServiceStatsTotal,
  taipeiYmdOfInstant,
  type ConsumptionConfirmation,
  type EmployeeCategorySale,
  type EmployeePendingCheckout,
  type EmployeeRosterEntry,
} from "@/lib/customer-confirmation/domain";
import { cn } from "@/lib/utils";

type Payload = {
  availability: "ready" | "unavailable";
  message?: string;
  rows?: ConsumptionConfirmation[];
  roster?: EmployeeRosterEntry[];
  rosterError?: string;
  categorySales?: EmployeeCategorySale[];
  categorySalesError?: string;
  error?: string;
};

const READERS = new Set(["OWNER", "MANAGER", "ACCOUNTANT"]);

/**
 * 結帳頁「員工服務消費統計」：四格摘要下方，不改原結帳列表。
 * 現有員工自動全部列出（零筆也顯示）；療程只算客人已確認，
 * 產品／儲值／套票算已完成結帳，目前未結帳只顯示筆數不計金額。
 * 薪水敏感數字：只有 OWNER / MANAGER / ACCOUNTANT 看得到。
 */
export function EmployeeServiceStats({
  organizationId,
  locationId,
  role,
  refreshKey,
  pendingCheckouts,
}: {
  organizationId: string;
  locationId: string;
  role: string | null | undefined;
  refreshKey: number;
  pendingCheckouts: readonly EmployeePendingCheckout[];
}) {
  const normalizedRole = role?.trim().toUpperCase() ?? "";
  const canRead = READERS.has(normalizedRole);
  const [month, setMonth] = useState(() =>
    taipeiYmdOfInstant(new Date().toISOString()).slice(0, 7),
  );
  const [date, setDate] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [payload, setPayload] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!canRead || !organizationId || organizationId === "ssr" || !locationId) {
      return;
    }
    setLoading(true);
    try {
      const response = await fetch("/api/staff/customer-confirmations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "list",
          organizationId,
          locationId,
          month,
        }),
      });
      const data = (await response.json()) as Payload;
      if (!response.ok) {
        setError(data.error ?? "員工服務消費統計讀取失敗，請稍後再試。");
        return;
      }
      setPayload(data);
      setError("");
    } catch {
      setError("員工服務消費統計讀取失敗，請檢查網路後再試。");
    } finally {
      setLoading(false);
    }
  }, [canRead, organizationId, locationId, month]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const stats = useMemo(
    () =>
      employeeServiceStats(
        payload?.rows ?? [],
        date || null,
        payload?.roster ?? [],
        payload?.categorySales ?? [],
        pendingCheckouts,
      ),
    [payload, date, pendingCheckouts],
  );
  const effectiveKey =
    selectedKey && stats.some((entry) => entry.key === selectedKey)
      ? selectedKey
      : null;
  const visible = effectiveKey
    ? stats.filter((entry) => entry.key === effectiveKey)
    : stats;
  const total = employeeServiceStatsTotal(visible);
  const [year, monthNumber] = month.split("-");
  const periodLabel = date
    ? `${date.replaceAll("-", "/")}`
    : `${year}年${Number(monthNumber)}月`;

  if (!canRead) return null;

  return (
    <section
      aria-label="員工服務消費統計"
      className="mb-4 rounded-2xl border-2 border-[#7a1f2b] bg-surface p-3.5 sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[15px] font-bold text-text">員工服務消費統計</h2>
          <p className="mt-0.5 text-[12px] text-secondary-text">
            療程只算客人已確認；產品／儲值／套票算已完成結帳；未結帳只顯示筆數
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-[#7a1f2b] px-3 py-1 text-[12px] font-semibold text-white">
          {periodLabel}
        </span>
      </div>

      <div className="mt-3 flex flex-col gap-2 min-[720px]:flex-row min-[720px]:items-end">
        <label className="text-[12px] text-secondary-text">
          月份
          <input
            type="month"
            value={month}
            onChange={(event) => {
              setMonth(event.target.value);
              setDate("");
              setSelectedKey(null);
            }}
            className="mt-1 block min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-base text-text min-[720px]:w-auto"
          />
        </label>
        <label className="text-[12px] text-secondary-text">
          日期（不選看整月）
          <input
            type="date"
            value={date}
            min={`${month}-01`}
            max={`${month}-31`}
            onChange={(event) => setDate(event.target.value)}
            className="mt-1 block min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-base text-text min-[720px]:w-auto"
          />
        </label>
        {date ? (
          <button
            type="button"
            onClick={() => setDate("")}
            className="min-h-11 shrink-0 rounded-full border border-[#7a1f2b] px-4 text-[13px] font-semibold text-[#7a1f2b]"
          >
            看整月
          </button>
        ) : null}
        <button
          type="button"
          disabled={loading}
          onClick={() => void load()}
          className="min-h-11 shrink-0 rounded-full border border-border px-4 text-[13px] font-medium text-text disabled:opacity-50 min-[720px]:ml-auto"
        >
          {loading ? "更新中…" : "重新整理"}
        </button>
      </div>

      {error ? (
        <p className="mt-3 text-sm text-[#B07A4A]" role="alert">
          {error}
        </p>
      ) : payload?.availability === "unavailable" ? (
        <p className="mt-3 text-sm text-secondary-text">
          {payload.message ?? "客人消費確認尚未啟用，目前沒有統計資料。"}
        </p>
      ) : loading && !payload ? (
        <p className="mt-3 text-sm text-secondary-text">統計載入中…</p>
      ) : stats.length === 0 ? (
        <p className="mt-3 text-sm text-secondary-text">
          {periodLabel}尚無員工消費統計。
        </p>
      ) : (
        <>
          {payload?.rosterError ? (
            <p className="mt-3 text-sm text-[#B07A4A]" role="alert">
              員工名單讀取失敗，目前只顯示有紀錄的員工。
            </p>
          ) : null}
          {payload?.categorySalesError ? (
            <p className="mt-3 text-sm text-[#B07A4A]" role="alert">
              產品／儲值／套票統計讀取失敗，目前金額未含這三類（不是 NT$0）。
            </p>
          ) : null}

          <div className="mt-3 grid grid-cols-2 gap-2 min-[720px]:grid-cols-5">
            <SummaryChip label="療程" count={total.count} amount={total.amountMinor} />
            <SummaryChip label="產品" count={total.productCount} amount={total.productAmountMinor} />
            <SummaryChip label="儲值" count={total.storedValueCount} amount={total.storedValueAmountMinor} />
            <SummaryChip label="套票" count={total.packageCount} amount={total.packageAmountMinor} />
            <div className="rounded-xl bg-[#F6EDE0] px-3 py-2">
              <p className="text-[12px] font-semibold text-[#8A5A2B]">目前未結帳</p>
              <p className="text-[15px] font-bold text-[#8A5A2B]">
                {total.pendingCheckoutCount} 筆
              </p>
            </div>
          </div>

          <div
            className="mt-3 flex gap-1.5 overflow-x-auto pb-1"
            role="tablist"
            aria-label="選擇員工"
          >
            <button
              type="button"
              role="tab"
              aria-selected={effectiveKey === null}
              onClick={() => setSelectedKey(null)}
              className={cn(
                "min-h-9 shrink-0 rounded-full px-3.5 text-[13px] font-semibold",
                effectiveKey === null
                  ? "bg-[#7a1f2b] text-white"
                  : "border border-border bg-surface text-text",
              )}
            >
              全部員工
            </button>
            {stats.map((entry) => (
              <button
                key={entry.key}
                type="button"
                role="tab"
                aria-selected={effectiveKey === entry.key}
                onClick={() => setSelectedKey(entry.key)}
                className={cn(
                  "min-h-9 shrink-0 rounded-full px-3.5 text-[13px] font-semibold",
                  effectiveKey === entry.key
                    ? "bg-[#7a1f2b] text-white"
                    : "border border-border bg-surface text-text",
                )}
              >
                {entry.beauticianName}
                {entry.pendingCheckoutCount > 0
                  ? `・未結帳 ${entry.pendingCheckoutCount}`
                  : ""}
              </button>
            ))}
          </div>

          <ul className="mt-2 divide-y divide-border">
            {visible.map((entry) => (
              <li key={entry.key} className="py-2.5">
                <div className="flex items-center justify-between gap-3">
                  <p className="min-w-0 truncate text-[14px] font-semibold text-text">
                    {entry.beauticianName}
                    <span className="ml-2 text-[12px] font-normal text-secondary-text">
                      共 {entry.totalCount} 筆
                    </span>
                    {entry.pendingCheckoutCount > 0 ? (
                      <span className="ml-2 rounded-full bg-[#F6EDE0] px-2 py-0.5 text-[12px] font-semibold text-[#8A5A2B]">
                        未結帳 {entry.pendingCheckoutCount} 筆
                      </span>
                    ) : null}
                  </p>
                  <p className="shrink-0 text-[15px] font-bold text-[#7a1f2b]">
                    {formatTwd(entry.totalAmountMinor)}
                  </p>
                </div>
                <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[12px] text-secondary-text min-[720px]:grid-cols-4">
                  <span>
                    療程 {entry.confirmedCount} 筆・{formatTwd(entry.confirmedAmountMinor)}
                  </span>
                  <span>
                    產品 {entry.productCount} 筆・{formatTwd(entry.productAmountMinor)}
                  </span>
                  <span>
                    儲值 {entry.storedValueCount} 筆・{formatTwd(entry.storedValueAmountMinor)}
                  </span>
                  <span>
                    套票 {entry.packageCount} 筆・{formatTwd(entry.packageAmountMinor)}
                  </span>
                </div>
                <p className="mt-0.5 text-[12px] text-secondary-text">
                  課程計薪 {formatTwd(entry.confirmedCourseAmountMinor)}
                </p>
              </li>
            ))}
          </ul>

          <div className="mt-1 flex items-center justify-between gap-3 border-t border-border pt-2.5">
            <p className="text-[13px] font-semibold text-text">
              合計 {total.totalCount} 筆・未結帳 {total.pendingCheckoutCount} 筆
            </p>
            <p className="text-[15px] font-bold text-text">
              {formatTwd(total.totalAmountMinor)}
            </p>
          </div>
        </>
      )}
    </section>
  );
}

function SummaryChip({
  label,
  count,
  amount,
}: {
  label: string;
  count: number;
  amount: number;
}) {
  return (
    <div className="rounded-xl bg-[#F6F1EE] px-3 py-2">
      <p className="text-[12px] font-semibold text-secondary-text">
        {label} {count} 筆
      </p>
      <p className="text-[15px] font-bold text-text">{formatTwd(amount)}</p>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/Card";
import { PageHeader } from "@/components/ui/PageHeader";
import { formatTwd } from "@/lib/commerce/money";
import {
  CONFIRMATION_PAYMENT_LABEL,
  CONFIRMATION_STATUS_LABEL,
  type BeauticianConfirmationSummary,
  type ConfirmationStatus,
  type CustomerConfirmationDiagnostics,
  type ConsumptionConfirmation,
} from "@/lib/customer-confirmation/domain";
import { taipeiYmdFromInstant } from "@/lib/finance/period";
import { useOrganization } from "@/lib/tenant/OrganizationContext";

type Payload = {
  availability: "ready" | "unavailable";
  message?: string;
  generationEnabled?: boolean;
  diagnostics?: CustomerConfirmationDiagnostics;
  rows?: ConsumptionConfirmation[];
  summary?: BeauticianConfirmationSummary[];
  backfill?: {
    scanned: number;
    created: number;
    existing: number;
    recreated?: number;
    skippedMissingCustomerId?: number;
    repairedCustomerAppId?: number;
  } | null;
  error?: string;
};

const TABS: { id: ConfirmationStatus; label: string }[] = [
  { id: "PENDING", label: "待確認" },
  { id: "CONFIRMED", label: "已確認" },
  { id: "ISSUE", label: "有問題" },
];

export function CustomerConfirmationsPageClient() {
  const { organization, currentLocation, membership } = useOrganization();
  const [month, setMonth] = useState(() =>
    taipeiYmdFromInstant(new Date()).slice(0, 7),
  );
  const [tab, setTab] = useState<ConfirmationStatus>("PENDING");
  const [payload, setPayload] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState("");
  const role = membership?.role?.trim().toUpperCase() ?? "";
  const canWrite = role === "OWNER" || role === "MANAGER";
  const organizationId = organization.id;
  const locationId = currentLocation?.id ?? "";

  const load = useCallback(
    async (action: "list" | "backfill" | "reopen", confirmationId?: string) => {
      if (!organizationId || organizationId === "ssr" || !locationId) return;
      setLoading(true);
      try {
        const response = await fetch("/api/staff/customer-confirmations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            organizationId,
            locationId,
            month,
            confirmationId,
          }),
        });
        const data = (await response.json()) as Payload;
        if (!response.ok) {
          setFeedback(data.error ?? "客人消費確認讀取失敗，請稍後再試。");
          return;
        }
        setPayload(data);
        if (action === "backfill" && data.backfill) {
          setFeedback(
            `補產生完成：本月完成結帳 ${data.backfill.scanned} 筆，新產生待確認 ${data.backfill.created} 筆，已有紀錄 ${data.backfill.existing} 筆（不會重複產生）。` +
              (data.backfill.recreated
                ? ` 有 ${data.backfill.recreated} 筆作廢後重新結帳，已重新產生待確認。`
                : "") +
              (data.backfill.skippedMissingCustomerId
                ? ` 有 ${data.backfill.skippedMissingCustomerId} 筆交易缺少顧客編號，無法產生，請通知主管核對。`
                : "") +
              (data.backfill.repairedCustomerAppId
                ? ` 已修復 ${data.backfill.repairedCustomerAppId} 筆舊紀錄的會員編號。`
                : ""),
          );
        } else if (action === "reopen") {
          setTab("PENDING");
          setFeedback(
            "已改回待確認，客人會員首頁會再出現這筆，可以重新確認。",
          );
        } else {
          setFeedback("");
        }
      } catch {
        setFeedback("客人消費確認讀取失敗，請檢查網路後再試。");
      } finally {
        setLoading(false);
      }
    },
    [organizationId, locationId, month],
  );

  useEffect(() => {
    void load("list");
  }, [load]);

  const rows = useMemo(() => payload?.rows ?? [], [payload]);
  const counts = useMemo(() => {
    const result: Record<ConfirmationStatus, number> = {
      PENDING: 0,
      CONFIRMED: 0,
      ISSUE: 0,
    };
    for (const row of rows) if (!row.transactionVoided) result[row.status] += 1;
    return result;
  }, [rows]);
  const visible = rows.filter((row) => row.status === tab);
  const summary = payload?.summary ?? [];

  return (
    <div className="space-y-5 overflow-x-hidden">
      <PageHeader
        title="客人消費確認"
        description="先點上方「待確認／已確認／有問題」查看。客人退回的在「有問題」可改回待確認，不用作廢重開單。"
      />

      <div className="grid grid-cols-3 gap-2" role="tablist" aria-label="確認狀態">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={
              tab === item.id
                ? "min-h-12 rounded-lg bg-[#7a1f2b] px-2 text-base font-bold text-white"
                : item.id === "PENDING"
                  ? "min-h-12 rounded-lg border-2 border-[#7a1f2b] bg-surface px-2 text-base font-bold text-[#7a1f2b]"
                  : "min-h-12 rounded-lg border border-border bg-surface px-2 text-base font-semibold text-text"
            }
          >
            {item.label}（{counts[item.id]}）
          </button>
        ))}
      </div>

      {counts.ISSUE > 0 && tab !== "ISSUE" ? (
        <button
          type="button"
          onClick={() => setTab("ISSUE")}
          className="min-h-11 w-full rounded-lg border border-[#7a1f2b] bg-surface px-4 text-left text-sm font-semibold text-[#7a1f2b]"
        >
          有 {counts.ISSUE} 筆客人退回「有問題」，點這裡查看，可改回待確認讓客人重新確認。
        </button>
      ) : null}

      <Card padding="md">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm text-secondary-text">
            月份
            <input
              type="month"
              value={month}
              onChange={(event) => setMonth(event.target.value)}
              className="mt-1 block min-h-11 rounded-lg border border-border bg-surface px-3 text-base text-text"
            />
          </label>
          {canWrite && payload?.availability === "ready" ? (
            <button
              type="button"
              disabled={loading || !payload.generationEnabled}
              onClick={() => void load("backfill")}
              className="min-h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              補產生本月待確認
            </button>
          ) : null}
          {payload?.availability === "ready" && !payload.generationEnabled ? (
            <p className="text-sm text-secondary-text">
              自動產生尚未開啟（需開啟開關後，結帳完成才會自動產生；補產生也一樣）。
            </p>
          ) : null}
        </div>
        {feedback ? (
          <p className="mt-3 text-sm text-text" role="status">
            {feedback}
          </p>
        ) : null}
        {loading ? <p className="mt-3 text-sm text-secondary-text">載入中…</p> : null}
      </Card>

      {payload?.availability === "unavailable" ? (
        <Card padding="md">
          <p className="text-sm text-secondary-text">{payload.message}</p>
        </Card>
      ) : null}

      {payload?.availability === "ready" ? (
        <>
          {visible.length === 0 ? (
            <Card padding="md">
              <p className="text-sm text-secondary-text">
                本月沒有「{CONFIRMATION_STATUS_LABEL[tab]}」的紀錄。
              </p>
            </Card>
          ) : (
            visible.map((row) => (
              <Card key={row.id} padding="md">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-semibold text-text">
                    {row.detail.customerName}・{formatTwd(row.detail.totalMinor)}
                    {row.transactionVoided ? "（交易已作廢，不計績效）" : ""}
                    {!row.customerAppId
                      ? "（客人缺少會員編號，會員站以顧客編號對應顯示）"
                      : ""}
                  </p>
                  <p className="text-sm text-secondary-text">
                    {new Date(row.detail.completedAt).toLocaleString("zh-TW", {
                      timeZone: "Asia/Taipei",
                    })}
                  </p>
                </div>
                <p className="mt-1 text-sm text-secondary-text">
                  美容師：{row.detail.beauticianName}
                  {row.detail.beauticianSource === "CHECKOUT_HANDLER"
                    ? "（無預約，結帳經手人）"
                    : ""}
                  ・收據 {row.detail.transactionNumber}
                </p>
                <details className="mt-2">
                  <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-text">
                    看明細（課程／付款／扣堂／儲值）
                  </summary>
                  <ul className="space-y-1 text-sm text-secondary-text">
                    {row.detail.items.map((item, index) => (
                      <li key={index}>
                        {item.name} × {item.quantity}・{formatTwd(item.lineTotalMinor)}
                      </li>
                    ))}
                    {row.detail.discountMinor > 0 ? (
                      <li>折扣 −{formatTwd(row.detail.discountMinor)}</li>
                    ) : null}
                    {row.detail.payments.map((payment, index) => (
                      <li key={index}>
                        付款：{CONFIRMATION_PAYMENT_LABEL[payment.method] ?? payment.method}{" "}
                        {formatTwd(payment.amountMinor)}
                      </li>
                    ))}
                    {row.detail.packageSessions > 0 ? (
                      <li>扣堂：{row.detail.packageSessions} 堂</li>
                    ) : null}
                    {row.detail.storedValueMinor > 0 ? (
                      <li>儲值金支付：{formatTwd(row.detail.storedValueMinor)}</li>
                    ) : null}
                    {row.issueNote ? <li>客人問題：{row.issueNote}</li> : null}
                    {row.confirmedAt ? (
                      <li>
                        客人確認時間：
                        {new Date(row.confirmedAt).toLocaleString("zh-TW", {
                          timeZone: "Asia/Taipei",
                        })}
                      </li>
                    ) : null}
                  </ul>
                </details>
                {row.status === "ISSUE" && !row.transactionVoided ? (
                  <div className="mt-3">
                    <p className="mb-2 text-sm text-secondary-text">
                      客人退回有問題。處理好後改回待確認，客人會員首頁會再出現這筆，可重新確認；不用作廢原單、不用重新結帳。
                    </p>
                    {canWrite ? (
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => void load("reopen", row.id)}
                        className="min-h-11 w-full rounded-lg bg-[#7a1f2b] px-4 text-sm font-semibold text-white disabled:opacity-50 sm:w-auto"
                      >
                        改回待確認，讓客人重新確認
                      </button>
                    ) : (
                      <p className="text-sm text-secondary-text">
                        改回待確認限店主／店長操作。
                      </p>
                    )}
                  </div>
                ) : null}
              </Card>
            ))
          )}

        </>
      ) : payload ? null : (
        <Card padding="md">
          <p className="text-sm text-secondary-text">載入中…</p>
        </Card>
      )}

      {payload?.availability === "ready" ? (
          <Card padding="md">
            <h2 className="mb-1 text-base font-semibold text-text">
              美容師月底彙總（績效只算已確認）
            </h2>
            <p className="mb-3 text-sm text-secondary-text">
              已確認金額／堂數才是薪水與績效依據；待確認、有問題另外列，不計入。
            </p>
            {summary.length === 0 ? (
              <p className="text-sm text-secondary-text">本月還沒有確認紀錄。</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-secondary-text">
                      <th className="py-2 pr-3 font-medium">美容師</th>
                      <th className="py-2 pr-3 font-medium">已確認（計績效）</th>
                      <th className="py-2 pr-3 font-medium">待確認（不計）</th>
                      <th className="py-2 font-medium">有問題（不計）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.map((entry) => (
                      <tr
                        key={entry.beauticianStaffId || entry.beauticianName}
                        className="border-b border-border last:border-0"
                      >
                        <td className="py-2 pr-3 font-medium text-text">
                          {entry.beauticianName}
                        </td>
                        <td className="py-2 pr-3 text-text">
                          {entry.confirmedCount} 筆・消費 {formatTwd(entry.confirmedAmountMinor)}
                          ・課程計薪 {formatTwd(entry.confirmedCourseAmountMinor)}
                          {entry.confirmedSessions > 0
                            ? `・扣堂 ${entry.confirmedSessions} 堂`
                            : ""}
                          {entry.confirmedStoredValueMinor > 0
                            ? `・儲值支付 ${formatTwd(entry.confirmedStoredValueMinor)}`
                            : ""}
                        </td>
                        <td className="py-2 pr-3 text-secondary-text">
                          {entry.pendingCount} 筆・{formatTwd(entry.pendingAmountMinor)}
                          {entry.pendingSessions > 0
                            ? `・扣堂 ${entry.pendingSessions} 堂`
                            : ""}
                        </td>
                        <td className="py-2 text-secondary-text">
                          {entry.issueCount} 筆・{formatTwd(entry.issueAmountMinor)}
                          {entry.issueSessions > 0
                            ? `・扣堂 ${entry.issueSessions} 堂`
                            : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
      ) : null}

      {payload?.diagnostics ? (
        <Card padding="md">
          <details>
            <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-text">
              產生狀態診斷（一般不用看）
            </summary>
            <ul className="space-y-1 text-sm text-secondary-text">
              <li>
                自動產生開關：
                {payload.diagnostics.generationEnabled
                  ? "已開啟"
                  : payload.diagnostics.envState === "missing"
                    ? "未開啟（env 未設定）"
                    : "未開啟（env 值不是 1）"}
              </li>
              <li>
                Booking 連線：
                {payload.diagnostics.clientConfigured
                  ? `可用（來源 ${
                      payload.diagnostics.clientSource === "course_cms_booking"
                        ? "COURSE_CMS_BOOKING_*"
                        : "主要 env"
                    }）`
                  : `不可用（代碼 ${payload.diagnostics.clientReason}；已設定名稱：${
                      payload.diagnostics.presentEnvNames.join("、") || "無"
                    }）`}
              </li>
              <li>
                最近產生：
                {payload.diagnostics.latestConfirmationAt
                  ? new Date(payload.diagnostics.latestConfirmationAt).toLocaleString(
                      "zh-TW",
                      { timeZone: "Asia/Taipei" },
                    )
                  : "尚無紀錄"}
                {payload.diagnostics.pendingCount !== null
                  ? `・目前待確認 ${payload.diagnostics.pendingCount} 筆`
                  : ""}
              </li>
            </ul>
          </details>
        </Card>
      ) : null}
    </div>
  );
}

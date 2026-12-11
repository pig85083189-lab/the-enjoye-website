"use client";

/** 儲值票購買：一次收款（儲值＋福袋）→ 抽折扣 → 本金綁票入帳。短標籤，店員操作。 */
import { useEffect, useRef, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import type { PaymentMethod } from "@/lib/commerce/domain";

type Activity = {
  id: string;
  name: string;
  topUpAmount: number;
  bagPrice: number;
  totalAmount: number;
};

type Result = {
  ticketName: string;
  payRate: number;
  topUpAmount: number;
  bagPrice: number;
  totalAmount: number;
  remainingBalance: number;
  alreadyPurchased?: boolean;
};

const rateLabel = (rate: number) =>
  rate % 10 === 0 ? `${rate / 10} 折` : `${rate} 折`;

export function StoredValueTicketPurchase({
  memberKey,
  method,
  disabled,
  onDone,
}: {
  /** 會員電話（發票綁定用，結帳以電話對會員） */
  memberKey: string;
  method: PaymentMethod;
  disabled: boolean;
  onDone: () => void;
}) {
  const [activities, setActivities] = useState<Activity[] | null>(null);
  const [setupMessage, setSetupMessage] = useState("");
  const [activityId, setActivityId] = useState("");
  const [received, setReceived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const paymentReference = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/staff/tickets", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ action: "listStoredValueTicketActivities" }),
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (data.setupRequired) {
          setSetupMessage(data.message || "SQL 未執行，先不要收款。");
          setActivities([]);
          return;
        }
        if (!response.ok) throw new Error(data.error || "讀取失敗");
        const rows = (Array.isArray(data.activities) ? data.activities : []) as Activity[];
        setActivities(rows);
        setActivityId((current) => current || rows[0]?.id || "");
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setActivities([]);
          setMessage("讀取失敗，請重開。先不要收款。");
        }
      });
    return () => controller.abort();
  }, []);

  const activity = activities?.find((row) => row.id === activityId) ?? null;
  const methodMap: Record<string, string> = {
    CASH: "CASH",
    CARD: "CREDIT_CARD",
    CREDIT_CARD: "CREDIT_CARD",
    TRANSFER: "BANK_TRANSFER",
    BANK_TRANSFER: "BANK_TRANSFER",
    OTHER: "OTHER",
  };

  async function purchase() {
    if (!activity || busy || disabled || setupMessage || !received) return;
    if (
      !window.confirm(
        `確認一次收款 ${formatTwd(activity.totalAmount)}？儲值 ${formatTwd(activity.topUpAmount)} + 福袋 ${formatTwd(activity.bagPrice)}，付款後抽獎。`,
      )
    )
      return;
    paymentReference.current ??= `sv-ticket:${crypto.randomUUID()}`;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/staff/tickets", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "purchaseStoredValueTicket",
          activityId: activity.id,
          memberKey,
          paymentReference: paymentReference.current,
          paymentMethod: methodMap[method] ?? "OTHER",
          paymentConfirmed: true,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.purchase) {
        if (data.setupRequired) setSetupMessage(data.error);
        throw new Error(data.error || "購買未完成，勿重複收款，請查票券紀錄。");
      }
      setResult(data.purchase as Result);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "購買未完成，勿重複收款，請查票券紀錄。",
      );
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <section className="mt-4 space-y-3 rounded-2xl border border-[#eaded1] bg-[#faf5ee] p-4 text-sm">
        <p className="text-base font-semibold text-[#81152F]">
          抽中 {rateLabel(result.payRate)} · {result.ticketName}
        </p>
        <p>
          已收 {formatTwd(result.totalAmount)}（儲值 {formatTwd(result.topUpAmount)} + 福袋{" "}
          {formatTwd(result.bagPrice)}）
        </p>
        <p>票券餘額 {formatTwd(result.remainingBalance)} · 課程 {rateLabel(result.payRate)}</p>
        <button
          type="button"
          className="min-h-11 w-full rounded-xl bg-[#81152F] px-3 font-semibold text-white"
          onClick={onDone}
        >
          完成並關閉
        </button>
      </section>
    );
  }

  return (
    <section className="mt-4 space-y-3 rounded-2xl border border-[#eaded1] bg-[#faf5ee] p-3.5 text-sm">
      <h3 className="font-semibold text-[#81152F]">儲值票</h3>
      {setupMessage ? (
        <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 font-medium text-amber-900">
          {setupMessage}
        </p>
      ) : activities === null ? (
        <p role="status">讀取級距…</p>
      ) : activities.length === 0 ? (
        <p role="status">無進行中儲值活動。先到活動遊戲設計開始活動。</p>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {activities.map((row) => (
            <button
              key={row.id}
              type="button"
              aria-pressed={activityId === row.id}
              disabled={busy || disabled}
              onClick={() => {
                setActivityId(row.id);
                setReceived(false);
                paymentReference.current = null;
              }}
              className={`min-w-0 rounded-xl border px-3 py-2.5 text-left disabled:opacity-50 ${
                activityId === row.id
                  ? "border-[#81152F] bg-[#81152F] text-white"
                  : "border-[#e5d5c6] bg-white text-[#59392f]"
              }`}
            >
              <span className="block font-semibold">儲值 {formatTwd(row.topUpAmount)}</span>
              <span className="mt-1 block text-xs">
                + 福袋 {formatTwd(row.bagPrice)} · 一次 {formatTwd(row.totalAmount)}
              </span>
            </button>
          ))}
        </div>
      )}
      {activity && !setupMessage ? (
        <>
          <p className="text-lg font-semibold text-[#81152F]">
            一次應收 {formatTwd(activity.totalAmount)}
          </p>
          <label className="flex items-start gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={received}
              disabled={busy || disabled}
              onChange={(event) => setReceived(event.target.checked)}
              className="mt-0.5"
            />
            已一次收款
          </label>
          <button
            type="button"
            disabled={busy || disabled || !received}
            className="min-h-12 w-full rounded-2xl bg-[#81152F] px-3 font-semibold text-white disabled:opacity-50"
            onClick={() => void purchase()}
          >
            {busy
              ? "抽獎中…"
              : `確認收款 ${formatTwd(activity.totalAmount)} 並抽獎`}
          </button>
        </>
      ) : null}
      {message ? (
        <p role="alert" className="text-[#81152F]">
          {message}
        </p>
      ) : null}
    </section>
  );
}

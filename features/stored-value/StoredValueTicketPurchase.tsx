"use client";

/**
 * 儲值票購買：一次收款（儲值＋福袋）→ 依活動抽獎方式分流。
 * 會員站抽：發資格，客人到會員站用選定遊戲抽，抽中本金全額綁票；
 * 店家自動抽：購買完成馬上抽，本金綁票入帳。短標籤，店員操作。
 */
import { useEffect, useRef, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import type { PaymentMethod } from "@/lib/commerce/domain";

type Activity = {
  id: string;
  name: string;
  gameType?: string;
  drawMode?: string;
  memberDrawSetupRequired?: boolean;
  memberDrawSetupMessage?: string;
  topUpAmount: number;
  bagPrice: number;
  totalAmount: number;
};

type Result = {
  ticketName: string | null;
  payRate: number | null;
  topUpAmount: number;
  bagPrice: number;
  totalAmount: number;
  remainingBalance: number | null;
  gameType?: string;
  drawMode?: string;
  status?: string;
  alreadyPurchased?: boolean;
};

const gameLabels: Record<string, string> = {
  buy_bag_draw: "買福袋抽獎",
  wheel: "幸運轉盤",
  scratch: "刮刮樂",
  fortune_board: "好運環遊（大富翁）",
  direct: "直接發送",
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
  const [loadError, setLoadError] = useState("");
  const [emptyReason, setEmptyReason] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [activityId, setActivityId] = useState("");
  const [received, setReceived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const paymentReference = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setActivities(null);
    setSetupMessage("");
    setLoadError("");
    setEmptyReason("");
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
          setSetupMessage(
            data.message || data.error || "SQL 未執行，先不要收款。",
          );
          setActivities([]);
          return;
        }
        if (!response.ok) {
          setActivities([]);
          if (response.status === 401) {
            setLoadError("登入已失效，請重新登入員工帳號。先不要收款。");
          } else if (response.status === 403) {
            setLoadError(
              "此員工帳號沒有儲值票權限。請店主確認角色（店主／店長／櫃檯／員工）與啟用狀態。先不要收款。",
            );
          } else {
            setLoadError(
              `儲值活動讀取失敗（${data.error || `伺服器錯誤 ${response.status}`}）。先不要收款，請稍後重新讀取或通知店主。`,
            );
          }
          return;
        }
        const rows = (Array.isArray(data.activities) ? data.activities : []) as Activity[];
        setActivities(rows);
        setEmptyReason(typeof data.emptyReason === "string" ? data.emptyReason : "");
        setActivityId((current) =>
          rows.some((row) => row.id === current) ? current : rows[0]?.id || "",
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setActivities([]);
          setLoadError(
            "連線失敗，無法讀取儲值活動級距。先不要收款，請檢查網路後重新讀取。",
          );
        }
      });
    return () => controller.abort();
  }, [reloadKey]);

  const activity = activities?.find((row) => row.id === activityId) ?? null;
  const memberDraw = Boolean(
    activity && activity.gameType !== "direct" && activity.drawMode !== "store",
  );
  const gameLabel = gameLabels[activity?.gameType ?? ""] ?? "抽獎";
  const activitySetupMessage = activity?.memberDrawSetupRequired
    ? activity.memberDrawSetupMessage || "SQL 未執行，先不要收款。"
    : "";
  const methodMap: Record<string, string> = {
    CASH: "CASH",
    CARD: "CREDIT_CARD",
    CREDIT_CARD: "CREDIT_CARD",
    TRANSFER: "BANK_TRANSFER",
    BANK_TRANSFER: "BANK_TRANSFER",
    OTHER: "OTHER",
  };

  async function purchase() {
    if (!activity || busy || disabled || setupMessage || activitySetupMessage || !received)
      return;
    if (
      !window.confirm(
        memberDraw
          ? `確認一次收款 ${formatTwd(activity.totalAmount)}？儲值 ${formatTwd(activity.topUpAmount)} + 福袋 ${formatTwd(activity.bagPrice)}，付款後發抽獎資格，客人到會員站用「${gameLabel}」抽獎。`
          : `確認一次收款 ${formatTwd(activity.totalAmount)}？儲值 ${formatTwd(activity.topUpAmount)} + 福袋 ${formatTwd(activity.bagPrice)}，付款後馬上抽獎。`,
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
        if (response.status === 401)
          throw new Error("登入已失效，請重新登入員工帳號。勿重複收款，請查票券紀錄。");
        if (response.status === 403)
          throw new Error(
            "此員工帳號沒有儲值票權限。請店主確認角色（店主／店長／櫃檯／員工）與啟用狀態。勿重複收款，請查票券紀錄。",
          );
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
    const pendingDraw = result.status === "pending_draw" || result.payRate == null;
    return (
      <section className="mt-4 space-y-3 rounded-2xl border border-[#eaded1] bg-[#faf5ee] p-4 text-sm">
        <p className="text-base font-semibold text-[#81152F]">
          {pendingDraw
            ? `已發抽獎資格 · 請客人到會員站用「${gameLabels[result.gameType ?? ""] ?? "抽獎"}」抽獎`
            : `抽中 ${rateLabel(result.payRate ?? 0)} · ${result.ticketName ?? "儲值票"}`}
        </p>
        <p>
          已收 {formatTwd(result.totalAmount)}（儲值 {formatTwd(result.topUpAmount)} + 福袋{" "}
          {formatTwd(result.bagPrice)}）
        </p>
        <p>
          {pendingDraw
            ? `儲值 ${formatTwd(result.topUpAmount)} 已收款，抽中後全額綁在票上，資格不會不見。`
            : `票券餘額 ${formatTwd(result.remainingBalance ?? result.topUpAmount)} · 課程 ${rateLabel(result.payRate ?? 0)}`}
        </p>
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
      ) : loadError ? (
        <div role="alert" className="space-y-2 rounded-lg bg-amber-50 px-3 py-2 font-medium text-amber-900">
          <p>{loadError}</p>
          <button
            type="button"
            className="min-h-11 rounded-lg bg-white px-3 font-semibold text-[#81152F]"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            重新讀取
          </button>
        </div>
      ) : activities === null ? (
        <p role="status">讀取級距…</p>
      ) : activities.length === 0 ? (
        <div role="status" className="space-y-2 rounded-lg bg-amber-50 px-3 py-2 font-medium text-amber-900">
          <p>
            {emptyReason ||
              "無進行中儲值活動。先到活動遊戲設計開始活動。先不要收款。"}
          </p>
          <button
            type="button"
            className="min-h-11 rounded-lg bg-white px-3 font-semibold text-[#81152F]"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            重新讀取
          </button>
        </div>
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
              <span className="mt-1 block text-xs">
                {gameLabels[row.gameType ?? ""] ?? "抽獎"} ·{" "}
                {row.gameType !== "direct" && row.drawMode !== "store"
                  ? "會員站抽"
                  : "店家自動抽"}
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
          <p className="text-[13px]">
            {memberDraw
              ? `付款後發資格，客人到會員站用「${gameLabel}」抽獎。`
              : "付款後馬上抽獎，抽中票進客人票券包。"}
          </p>
          {activitySetupMessage ? (
            <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 font-medium text-amber-900">
              {activitySetupMessage}
            </p>
          ) : null}
          <label className="flex items-start gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={received}
              disabled={busy || disabled || Boolean(activitySetupMessage)}
              onChange={(event) => setReceived(event.target.checked)}
              className="mt-0.5"
            />
            已一次收款
          </label>
          <button
            type="button"
            disabled={busy || disabled || !received || Boolean(activitySetupMessage)}
            className="min-h-12 w-full rounded-2xl bg-[#81152F] px-3 font-semibold text-white disabled:opacity-50"
            onClick={() => void purchase()}
          >
            {busy
              ? memberDraw
                ? "發資格中…"
                : "抽獎中…"
              : memberDraw
                ? `確認收款 ${formatTwd(activity.totalAmount)} 並發抽獎資格`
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

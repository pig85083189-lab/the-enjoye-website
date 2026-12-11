"use client";

/**
 * 結帳時選票券（核銷在結帳裡，不用去別頁）。
 * 選好會員後，顯示這位會員可用的票，選一張馬上算折扣與新合計。
 * 計價規則與伺服器共用 lib/tickets/ticket-redemption，結帳時伺服器會再驗證一次。
 */
import { useEffect, useMemo, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import type { TicketDefinition, TicketKind } from "@/lib/tickets/ticket-definitions";
import {
  quoteTicketRedemption,
  type RedemptionLine,
  type RedemptionQuote,
} from "@/lib/tickets/ticket-redemption";

export type CheckoutTicketChoice = {
  walletEntryId: string;
  memberKey: string;
  ticket: TicketDefinition;
  quote: RedemptionQuote;
};

type WalletEntry = {
  id: string;
  memberKey: string;
  remainingUses: number | null;
  remainingBalance: number | null;
  ticket: TicketDefinition;
};

export function CheckoutTicketPicker({
  customerId,
  memberPhone = "",
  memberName = "",
  kinds,
  lines,
  disabled = false,
  blockedReason = "",
  onChange,
}: {
  customerId: string;
  /** 結帳畫面已知的會員電話／姓名，幫後端把發券時填的電話對到這位會員。 */
  memberPhone?: string;
  memberName?: string;
  kinds: TicketKind[];
  lines: RedemptionLine[];
  disabled?: boolean;
  /** 有其他優惠已選時傳入原因，票券不能同時用（一筆結帳一個優惠來源）。 */
  blockedReason?: string;
  onChange: (choice: CheckoutTicketChoice | null) => void;
}) {
  const [wallet, setWallet] = useState<WalletEntry[] | null>(null);
  const [message, setMessage] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const kindsKey = kinds.join(",");
  const linesKey = JSON.stringify(lines);

  useEffect(() => {
    setSelectedId("");
    onChange(null);
    if (!customerId) {
      setWallet(null);
      return;
    }
    const controller = new AbortController();
    setWallet(null);
    setMessage("正在讀取會員票券…");
    const params = new URLSearchParams({ customerId });
    if (memberPhone) params.set("memberPhone", memberPhone);
    if (memberName) params.set("memberName", memberName);
    fetch("/api/staff/tickets?" + params.toString(), {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setWallet([]);
          setMessage(data.error || "讀取會員票券失敗，請重新整理再試。");
          return;
        }
        if (data.setupRequired) {
          setWallet([]);
          setMessage(data.message || "票券表還沒建立，請先執行票券 SQL。");
          return;
        }
        const rows = (Array.isArray(data.wallet) ? data.wallet : []) as WalletEntry[];
        setWallet(rows.filter((row) => kindsKey.split(",").includes(row.ticket.kind)));
        setMessage(typeof data.message === "string" ? data.message : "");
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setWallet([]);
          setMessage("讀取會員票券失敗，請重新整理再試。");
        }
      });
    return () => controller.abort();
    // onChange 由父層傳入，不列入相依避免重複讀取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, memberPhone, memberName, kindsKey]);

  const parsedLines = useMemo<RedemptionLine[]>(
    () => JSON.parse(linesKey) as RedemptionLine[],
    [linesKey],
  );

  const options = useMemo(
    () =>
      (wallet ?? []).map((entry) => {
        const quote = parsedLines.length
          ? quoteTicketRedemption({
              ticket: entry.ticket,
              remainingUses: entry.remainingUses,
              remainingBalance: entry.remainingBalance,
              lines: parsedLines,
              today: new Date().toISOString().slice(0, 10),
            })
          : "先加入商品或課程，才能試算這張票";
        return { entry, quote };
      }),
    [wallet, parsedLines],
  );

  const selected = options.find((option) => option.entry.id === selectedId);
  const selectedQuote =
    selected && typeof selected.quote !== "string" ? selected.quote : null;

  // 購物車／明細改變時，重新通知父層最新試算；不適用就自動取消選票。
  useEffect(() => {
    if (!selectedId) return;
    if (!selected || typeof selected.quote === "string") {
      setSelectedId("");
      onChange(null);
      if (selected && typeof selected.quote === "string")
        setMessage(selected.quote + "，已取消選票。");
      return;
    }
    onChange({
      walletEntryId: selected.entry.id,
      memberKey: selected.entry.memberKey,
      ticket: selected.entry.ticket,
      quote: selected.quote,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, linesKey, wallet]);

  if (!customerId) return null;

  return (
    <section
      className="mt-3 space-y-2 rounded-lg border border-[#ebdbb8] bg-[#faf5ed] p-3"
      aria-label="結帳使用票券"
    >
      <h4 className="text-sm font-semibold">結帳使用票券</h4>
      {blockedReason ? (
        <p role="status" className="text-sm">
          {blockedReason}
        </p>
      ) : wallet === null ? (
        <p role="status" className="text-sm">
          {message || "正在讀取會員票券…"}
        </p>
      ) : options.length === 0 ? (
        <p role="status" className="text-sm">
          {message || "這位會員目前沒有可用在這次結帳的票券。"}
        </p>
      ) : (
        <>
          <label className="block text-sm">
            選一張票（一次結帳用一張）
            <select
              className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
              value={selectedId}
              disabled={disabled}
              onChange={(event) => {
                setMessage("");
                setSelectedId(event.target.value);
                if (!event.target.value) onChange(null);
              }}
            >
              <option value="">不使用票券</option>
              {options.map(({ entry, quote }) => (
                <option
                  key={entry.id}
                  value={entry.id}
                  disabled={typeof quote === "string"}
                >
                  {entry.ticket.name}
                  {entry.remainingUses != null
                    ? entry.ticket.kind === "course" && entry.remainingUses === 1
                      ? " · 一張票用一堂、用完失效"
                      : ` · 剩 ${entry.remainingUses} ${entry.ticket.kind === "course" ? "堂" : "次"}`
                    : ""}
                  {entry.remainingBalance != null
                    ? ` · 可用金額 ${formatTwd(entry.remainingBalance)}`
                    : ""}
                  {typeof quote === "string"
                    ? `（${quote}）`
                    : ` · 省下 ${formatTwd(quote.discountTotal)}`}
                </option>
              ))}
            </select>
          </label>
          {selectedQuote && selected ? (
            <p role="status" className="text-sm font-medium">
              已選「{selected.entry.ticket.name}」：原價{" "}
              {formatTwd(selectedQuote.originalTotal)} · 票券省下{" "}
              {formatTwd(selectedQuote.discountTotal)} · 應收{" "}
              {formatTwd(selectedQuote.payableTotal)}
              {selectedQuote.usesConsumed > 0
                ? ` · 本次扣 ${selectedQuote.usesConsumed} ${selected.entry.ticket.kind === "course" ? "堂" : "次"}，剩 ${selectedQuote.remainingUsesAfter ?? 0}${selectedQuote.remainingUsesAfter === 0 ? "，用完失效" : ""}`
                : ""}
              。結帳完成才會扣票。
            </p>
          ) : null}
          {message ? (
            <p role="alert" className="text-sm font-medium text-[#74243a]">
              {message}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

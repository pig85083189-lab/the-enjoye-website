"use client";

import { useEffect, useState } from "react";
import {
  ticketKindLabels,
  ticketSummary,
  type TicketDefinition,
} from "@/lib/tickets/ticket-definitions";

type WalletEntry = {
  id: string;
  memberKey: string;
  status: string;
  remainingUses: number | null;
  remainingBalance: number | null;
  ticket: TicketDefinition;
};

type Line = { name: string; unitPrice: string; quantity: string };

type Redemption = {
  id: string;
  member_key: string;
  checkout_reference: string;
  kind: string;
  original_total: number;
  discount_total: number;
  payable_total: number;
  uses_consumed: number;
  balance_consumed: number;
  status: string;
  created_at: string;
};

const inputClass =
  "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900";
const labelClass = "block text-sm font-medium text-stone-700";

async function post(body: object) {
  const response = await fetch("/api/staff/tickets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "操作失敗");
  return data;
}

export function TicketCheckoutClient() {
  const [memberKey, setMemberKey] = useState("");
  const [wallet, setWallet] = useState<WalletEntry[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [lines, setLines] = useState<Line[]>([{ name: "", unitPrice: "", quantity: "1" }]);
  const [checkoutReference, setCheckoutReference] = useState("");
  const [paymentConfirmed, setPaymentConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [redemptions, setRedemptions] = useState<Redemption[]>([]);
  const [returnConfirmId, setReturnConfirmId] = useState("");

  const selected = wallet.find((entry) => entry.id === selectedId) ?? null;
  const originalTotal = lines.reduce(
    (sum, line) => sum + (Number(line.unitPrice) || 0) * (Number(line.quantity) || 0),
    0,
  );

  async function loadRedemptions() {
    try {
      const data = await post({ action: "listRedemptions" });
      if (data.setupRequired) setMessage(data.message);
      setRedemptions(data.redemptions ?? []);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "讀取核銷紀錄失敗");
    }
  }

  useEffect(() => {
    void loadRedemptions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function searchWallet() {
    if (!memberKey.trim()) {
      setMessage("請先填會員姓名或電話（要和發券時填的一樣）");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(
        `/api/staff/tickets?memberKey=${encodeURIComponent(memberKey.trim())}`,
        { cache: "no-store" },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "查詢失敗");
      if (data.setupRequired) setMessage(data.message);
      setWallet(data.wallet ?? []);
      setSelectedId(data.wallet?.[0]?.id ?? "");
      setMessage(
        data.wallet?.length
          ? `找到 ${data.wallet.length} 張可用票券，選一張使用（一次結帳只用一張）。`
          : "這位會員目前沒有可用票券。請確認姓名或電話和發券時填的一樣。",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "查詢失敗");
    } finally {
      setBusy(false);
    }
  }

  async function redeem() {
    if (!selected) {
      setMessage("請先查詢會員並選一張票");
      return;
    }
    setBusy(true);
    setResult("");
    try {
      const data = await post({
        action: "redeem",
        walletEntryId: selected.id,
        memberKey: memberKey.trim(),
        checkoutReference: checkoutReference.trim(),
        paymentConfirmed,
        lines: lines.map((line) => ({
          name: line.name.trim(),
          unitPrice: Number(line.unitPrice),
          quantity: Number(line.quantity),
        })),
      });
      if (data.alreadyRedeemed) {
        setResult(data.message);
      } else {
        const quote = data.quote;
        setResult(
          `核銷成功：原價 $${quote.originalTotal.toLocaleString()}，折扣 $${quote.discountTotal.toLocaleString()}，應付 $${quote.payableTotal.toLocaleString()}。` +
            (quote.remainingUsesAfter != null
              ? `剩餘 ${quote.remainingUsesAfter} 堂／次。`
              : "") +
            (quote.remainingBalanceAfter != null
              ? `儲值券可用金額剩 $${quote.remainingBalanceAfter.toLocaleString()}。`
              : ""),
        );
      }
      setPaymentConfirmed(false);
      await searchWallet();
      await loadRedemptions();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "核銷失敗");
    } finally {
      setBusy(false);
    }
  }

  async function returnRedemption(id: string) {
    setBusy(true);
    try {
      const data = await post({ action: "returnRedemption", redemptionId: id, confirmed: true });
      setMessage(data.message ?? "票券已退回");
      setReturnConfirmId("");
      await loadRedemptions();
      if (memberKey.trim()) await searchWallet();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "退回失敗");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-6">
      <h1 className="text-2xl font-bold text-stone-900">票券結帳核銷</h1>
      <p className="mt-1 text-sm text-stone-500">
        客人用票券包裡的票結帳時在這裡核銷：一次結帳只用一張票，金額由系統計算。
        產品券打折、課程券扣堂數、儲值券扣可用金額（用完失效、無期限）。
      </p>
      <p className="mt-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
        請先依折扣後金額收款，再按核銷，並填收據編號避免重複核銷。
        這筆結帳退款或作廢時，在下方核銷紀錄按「退回票券」，堂數與金額會加回。
      </p>
      {message ? <p className="mt-3 text-sm text-stone-700">{message}</p> : null}
      {result ? (
        <p className="mt-3 rounded-xl bg-green-50 px-4 py-3 font-bold text-green-900">{result}</p>
      ) : null}

      <section className="mt-6 rounded-2xl border border-stone-200 bg-white p-5">
        <h2 className="font-bold text-stone-900">1. 查會員票券</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            className={`${inputClass} max-w-xs`}
            value={memberKey}
            placeholder="會員姓名或電話（和發券時一樣）"
            onChange={(e) => setMemberKey(e.target.value)}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void searchWallet()}
            className="rounded-xl bg-pink-700 px-4 py-2 font-bold text-white disabled:opacity-50"
          >
            查詢票券
          </button>
        </div>
        <ul className="mt-4 grid gap-2">
          {wallet.map((entry) => (
            <li key={entry.id}>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-dashed border-pink-300 bg-pink-50 p-3">
                <input
                  type="radio"
                  name="wallet-ticket"
                  checked={selectedId === entry.id}
                  onChange={() => setSelectedId(entry.id)}
                />
                <span>
                  <span className="font-bold text-stone-900">🎟 {entry.ticket.name}</span>
                  <span className="block text-xs text-stone-500">
                    {ticketKindLabels[entry.ticket.kind]} · {ticketSummary(entry.ticket)}
                    {entry.remainingUses != null ? ` · 剩 ${entry.remainingUses} 堂／次` : ""}
                    {entry.remainingBalance != null
                      ? ` · 可用金額 $${entry.remainingBalance.toLocaleString()}`
                      : ""}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-6 rounded-2xl border border-stone-200 bg-white p-5">
        <h2 className="font-bold text-stone-900">2. 填結帳品項</h2>
        <p className="mt-1 text-xs text-stone-500">
          {selected?.ticket.kind === "course"
            ? "課程券：數量填堂數，可混不同課程；不適用課程原價。"
            : selected?.ticket.kind === "stored_value"
              ? "儲值券：只折課程，折扣到可用金額用完為止，超過部分原價。"
              : "產品券：適用產品不限品項、不限數量整筆打折。"}
        </p>
        <div className="mt-3 grid gap-2">
          {lines.map((line, index) => (
            <div key={index} className="grid grid-cols-[1fr_110px_90px_auto] gap-2">
              <input
                className={inputClass}
                placeholder="商品或課程名稱"
                value={line.name}
                onChange={(e) =>
                  setLines(lines.map((item, i) => (i === index ? { ...item, name: e.target.value } : item)))
                }
              />
              <input
                className={inputClass}
                type="number"
                placeholder="單價"
                value={line.unitPrice}
                onChange={(e) =>
                  setLines(lines.map((item, i) => (i === index ? { ...item, unitPrice: e.target.value } : item)))
                }
              />
              <input
                className={inputClass}
                type="number"
                placeholder="數量／堂"
                value={line.quantity}
                onChange={(e) =>
                  setLines(lines.map((item, i) => (i === index ? { ...item, quantity: e.target.value } : item)))
                }
              />
              <button
                type="button"
                className="text-sm underline"
                onClick={() => setLines(lines.filter((_, i) => i !== index))}
              >
                刪除
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="mt-2 text-sm font-bold text-pink-700 underline"
          onClick={() => setLines([...lines, { name: "", unitPrice: "", quantity: "1" }])}
        >
          ＋ 加一項
        </button>
        <p className="mt-3 text-sm text-stone-600">
          原價合計 ${originalTotal.toLocaleString()}（折扣後金額按核銷後由系統顯示）
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className={labelClass}>
            收據編號或結帳備註（必填，避免重複核銷）
            <input
              className={inputClass}
              value={checkoutReference}
              placeholder="例：TX-20261211-0001"
              onChange={(e) => setCheckoutReference(e.target.value)}
            />
          </label>
          <label className="flex items-end gap-2 pb-2 text-sm text-stone-700">
            <input
              type="checkbox"
              checked={paymentConfirmed}
              onChange={(e) => setPaymentConfirmed(e.target.checked)}
            />
            已依折扣後金額收款
          </label>
        </div>
        <button
          type="button"
          disabled={busy || !selected}
          onClick={() => void redeem()}
          className="mt-4 w-full rounded-xl bg-pink-700 px-4 py-3 font-bold text-white disabled:opacity-50"
        >
          核銷這張票
        </button>
      </section>

      <section className="mt-6 rounded-2xl border border-stone-200 bg-white p-5">
        <h2 className="font-bold text-stone-900">核銷紀錄（退款時退回票券）</h2>
        {redemptions.length === 0 ? (
          <p className="mt-2 text-sm text-stone-500">還沒有核銷紀錄。</p>
        ) : (
          <ul className="mt-3 grid gap-2 text-sm">
            {redemptions.map((row) => (
              <li key={row.id} className="rounded-lg border border-stone-200 px-3 py-2">
                <span className="font-bold">{row.member_key}</span> · {row.checkout_reference} ·
                原價 ${row.original_total.toLocaleString()} · 應付 $
                {row.payable_total.toLocaleString()}
                {row.uses_consumed ? ` · 扣 ${row.uses_consumed} 堂／次` : ""}
                {row.balance_consumed ? ` · 扣儲值金額 $${row.balance_consumed.toLocaleString()}` : ""}
                <span className="ml-2 rounded-full bg-stone-100 px-2 py-0.5 text-xs">
                  {row.status === "returned" ? "已退回" : "已核銷"}
                </span>
                {row.status === "redeemed" ? (
                  returnConfirmId === row.id ? (
                    <span className="ml-2">
                      確定這筆已退款／作廢？
                      <button
                        type="button"
                        disabled={busy}
                        className="ml-2 font-bold text-pink-700 underline"
                        onClick={() => void returnRedemption(row.id)}
                      >
                        確定退回票券
                      </button>
                      <button type="button" className="ml-2 underline" onClick={() => setReturnConfirmId("")}>
                        取消
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="ml-2 font-bold text-pink-700 underline"
                      onClick={() => setReturnConfirmId(row.id)}
                    >
                      退回票券
                    </button>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

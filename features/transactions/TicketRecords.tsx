"use client";

import { useEffect, useState } from "react";

type Redemption = {
  id: string;
  member_key: string;
  ticket_name?: string | null;
  checkout_reference: string;
  kind: string;
  original_total: number;
  discount_total: number;
  payable_total: number;
  uses_consumed: number;
  balance_consumed: number;
  status: string;
  created_at: string;
  returned_at?: string | null;
};

const kindLabels: Record<string, string> = {
  stored_value: "儲值折扣券",
  product: "產品折扣券",
  course: "課程折扣券",
};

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

export function TicketRecords() {
  const [redemptions, setRedemptions] = useState<Redemption[]>([]);
  const [message, setMessage] = useState("正在讀取票券紀錄…");
  const [busy, setBusy] = useState(false);
  const [returnConfirmId, setReturnConfirmId] = useState("");

  async function load() {
    try {
      const data = await post({ action: "listRedemptions" });
      setRedemptions(data.redemptions ?? []);
      setMessage(
        data.setupRequired
          ? data.message
          : data.redemptions?.length
            ? ""
            : "還沒有票券使用紀錄。客人結帳時選票，紀錄會出現在這裡。",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "讀取票券紀錄失敗，請重新整理");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function returnRedemption(id: string) {
    setBusy(true);
    try {
      const data = await post({ action: "returnRedemption", redemptionId: id, confirmed: true });
      setMessage(data.message ?? "票券已退回，堂數／次數／儲值金額已加回。");
      setReturnConfirmId("");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "退回失敗，請稍後再試");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-5">
      <h2 className="text-lg font-bold text-stone-900">票券紀錄</h2>
      <p className="mt-1 text-sm text-stone-500">
        客人結帳時使用的票券會記錄在這裡。核銷在結帳時完成，這裡只看紀錄；
        這筆結帳退款或作廢時，按「退回票券」，堂數、次數或儲值金額會加回。
        退回票券只有 OWNER／MANAGER 可以操作。
      </p>
      {message ? (
        <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{message}</p>
      ) : null}
      {redemptions.length ? (
        <ul className="mt-4 grid gap-2 text-sm">
          {redemptions.map((row) => (
            <li key={row.id} className="rounded-xl border border-stone-200 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-stone-900">{row.member_key}</span>
                <span className="font-bold text-pink-700">
                  🎟 {row.ticket_name ?? kindLabels[row.kind] ?? "票券"}
                </span>
                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs">
                  {row.status === "returned" ? "已退回" : "已使用"}
                </span>
              </div>
              <p className="mt-1 text-stone-600">
                收據 {row.checkout_reference} · 原價 ${row.original_total.toLocaleString()} ·
                票券省下 ${row.discount_total.toLocaleString()} · 應付 $
                {row.payable_total.toLocaleString()}
                {row.uses_consumed ? ` · 扣 ${row.uses_consumed} 堂／次` : ""}
                {row.balance_consumed
                  ? ` · 扣儲值金額 $${row.balance_consumed.toLocaleString()}`
                  : ""}
              </p>
              <p className="mt-0.5 text-xs text-stone-500">
                使用時間 {new Date(row.created_at).toLocaleString("zh-TW")}
                {row.returned_at
                  ? ` · 退回時間 ${new Date(row.returned_at).toLocaleString("zh-TW")}`
                  : ""}
              </p>
              {row.status === "redeemed" ? (
                returnConfirmId === row.id ? (
                  <p className="mt-2">
                    確定這筆結帳已退款或作廢，要把票退回客人？
                    <button
                      type="button"
                      disabled={busy}
                      className="ml-2 font-bold text-pink-700 underline disabled:opacity-50"
                      onClick={() => void returnRedemption(row.id)}
                    >
                      確定退回票券
                    </button>
                    <button
                      type="button"
                      className="ml-2 underline"
                      onClick={() => setReturnConfirmId("")}
                    >
                      取消
                    </button>
                  </p>
                ) : (
                  <button
                    type="button"
                    className="mt-2 font-bold text-pink-700 underline"
                    onClick={() => setReturnConfirmId(row.id)}
                  >
                    退回票券
                  </button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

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
  purchase_quantity?: number | null;
  purchase_unit_price?: number | null;
  purchase_payment_method?: string | null;
  balance_after?: number | null;
  status: string;
  created_at: string;
  returned_at?: string | null;
};

type DrawRecord = {
  id: string; member_key: string; ticket_name?: string | null;
  payment_reference: string; status: string; created_at: string;
};

type Qualification = {
  id: string; activity_name?: string | null; member_name?: string | null;
  member_phone?: string | null; source_receipt_number: string;
  qualification_index: number; status: string; won_ticket_name?: string | null;
  created_at: string; drawn_at?: string | null; cancelled_at?: string | null;
};

type StoredPurchase = {
  id: string;
  member_key: string;
  ticket_name: string | null;
  pay_rate: number | null;
  top_up_amount: number;
  bag_price: number;
  total_amount: number;
  payment_method: string;
  payment_reference: string;
  remaining_balance: number | null;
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
  const [purchases, setPurchases] = useState<StoredPurchase[]>([]);
  const [draws, setDraws] = useState<DrawRecord[]>([]);
  const [qualifications, setQualifications] = useState<Qualification[]>([]);
  const [returnPurchaseId, setReturnPurchaseId] = useState("");
  const [message, setMessage] = useState("正在讀取票券紀錄…");
  const [busy, setBusy] = useState(false);
  const [returnConfirmId, setReturnConfirmId] = useState("");

  async function load() {
    try {
      const data = await post({ action: "listRedemptions" });
      setRedemptions(data.redemptions ?? []);
      setPurchases(data.purchases ?? []);
      setDraws(data.draws ?? []);
      setQualifications(data.qualifications ?? []);
      setMessage(
        data.setupRequired
          ? data.message
          : data.qualificationSetupRequired
            ? data.qualificationSetupMessage
          : data.storedSetupRequired
            ? data.storedSetupMessage
            : data.redemptions?.length || data.purchases?.length || data.draws?.length || data.qualifications?.length
              ? ""
              : "還沒有票券紀錄。",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "讀取票券紀錄失敗，請重新整理");
    }
  }

  async function returnPurchase(id: string) {
    setBusy(true);
    try {
      const data = await post({ action: "returnStoredValuePurchase", purchaseId: id, confirmed: true });
      setMessage(data.message ?? "已退回購買，儲值票已收回。");
      setReturnPurchaseId("");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "退回失敗");
    } finally {
      setBusy(false);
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
        儲值票購買、抽中折扣、剩餘與每次扣款都在這裡。退回只有 OWNER／MANAGER；已使用過不能整筆退回，請人工退款。
      </p>
      {message ? (
        <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{message}</p>
      ) : null}
{qualifications.length ? (
        <ul className="mt-4 grid gap-2 text-sm">
          {qualifications.map((row) => (
            <li key={row.id} className="rounded-xl border border-stone-200 px-4 py-3">
              <b>{row.member_name ?? row.member_phone ?? "會員"}</b> · 抽獎資格
              {row.activity_name ? `（${row.activity_name}）` : ""} ·{" "}
              {row.status === "pending" ? "未抽" : row.status === "drawn" ? `已抽${row.won_ticket_name ? `：${row.won_ticket_name}` : ""}` : "已取消"}
              <span className="block text-xs text-stone-500">
                來源收據 {row.source_receipt_number} · 第 {row.qualification_index} 次 · 發放 {new Date(row.created_at).toLocaleString("zh-TW")}
                {row.drawn_at ? ` · 抽獎 ${new Date(row.drawn_at).toLocaleString("zh-TW")}` : ""}
                {row.cancelled_at ? ` · 取消 ${new Date(row.cancelled_at).toLocaleString("zh-TW")}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
{draws.length ? (
        <ul className="mt-4 grid gap-2 text-sm">
          {draws.map((row) => (
            <li key={row.id} className="rounded-xl border border-stone-200 px-4 py-3">
              <b>{row.member_key}</b> · 買福袋抽中 {row.ticket_name ?? "票券"}
              <span className="block text-xs text-stone-500">
                收據 {row.payment_reference.split(":")[1] ?? row.payment_reference} · {row.status === "returned" ? "已收回" : row.status === "available" ? "未使用" : "已使用"} · {new Date(row.created_at).toLocaleString("zh-TW")}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {purchases.length ? (
        <ul className="mt-4 grid gap-2 text-sm">
          {purchases.map((row) => (
            <li key={row.id} className="rounded-xl border border-stone-200 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-stone-900">{row.member_key}</span>
                <span className="font-bold text-pink-700">
                  🎟 {row.ticket_name ?? "待會員站抽獎"}
                </span>
                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs">
                  {row.status === "returned"
                    ? "已退回"
                    : row.status === "pending_draw"
                      ? "已收款・待抽獎"
                      : "儲值票購買"}
                </span>
              </div>
              <p className="mt-1 text-stone-600">
                儲值 ${row.top_up_amount.toLocaleString()} + 福袋 ${row.bag_price.toLocaleString()} = $
                {row.total_amount.toLocaleString()}
                {row.pay_rate != null
                  ? ` · 抽中 ${row.pay_rate % 10 === 0 ? row.pay_rate / 10 : row.pay_rate} 折`
                  : " · 抽中後儲值全額綁票"}
                {row.remaining_balance != null ? ` · 剩 $${row.remaining_balance.toLocaleString()}` : ""}
                {" "}· {({ CASH: "現金", CREDIT_CARD: "刷卡", BANK_TRANSFER: "轉帳", OTHER: "其他" } as Record<string, string>)[row.payment_method] ?? row.payment_method}
              </p>
              <p className="mt-0.5 text-xs text-stone-500">
                {new Date(row.created_at).toLocaleString("zh-TW")}
                {row.returned_at ? ` · 退回 ${new Date(row.returned_at).toLocaleString("zh-TW")}` : ""}
              </p>
              {row.status === "active" || row.status === "pending_draw" ? (
                returnPurchaseId === row.id ? (
                  <p className="mt-2">
                    {row.status === "pending_draw"
                      ? "確定已退款？退回後抽獎資格會取消。"
                      : "確定已退款？未使用才可退回。"}
                    <button type="button" disabled={busy} className="ml-2 font-bold text-pink-700 underline disabled:opacity-50" onClick={() => void returnPurchase(row.id)}>
                      確定退回購買
                    </button>
                    <button type="button" className="ml-2 underline" onClick={() => setReturnPurchaseId("")}>取消</button>
                  </p>
                ) : (
                  <button type="button" className="mt-2 font-bold text-pink-700 underline" onClick={() => setReturnPurchaseId(row.id)}>
                    退回購買
                  </button>
                )
              ) : null}
            </li>
          ))}
        </ul>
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
                  {row.status === "returned"
                    ? "已退回"
                    : row.purchase_quantity
                      ? "已購買堂數"
                      : "已使用"}
                </span>
              </div>
              <p className="mt-1 text-stone-600">
                {row.purchase_quantity ? (
                  <>
                    購買 {row.purchase_quantity} 堂 · 每堂 $
                    {(row.purchase_unit_price ?? 0).toLocaleString()} · 總額 $
                    {row.payable_total.toLocaleString()} · 收據／付款編號{" "}
                    {row.checkout_reference}
                    {row.purchase_payment_method
                      ? ` · 付款方式 ${({ CASH: "現金", CARD: "刷卡", TRANSFER: "轉帳", OTHER: "其他" } as Record<string, string>)[row.purchase_payment_method] ?? row.purchase_payment_method}`
                      : ""}
                    {" "}· 抽到的票已用完，買到的堂數已入帳
                  </>
                ) : (
                  <>
                    收據 {row.checkout_reference} · 原價 ${row.original_total.toLocaleString()} ·
                    票券省下 ${row.discount_total.toLocaleString()} · 應付 $
                    {row.payable_total.toLocaleString()}
                    {row.uses_consumed ? ` · 扣 ${row.uses_consumed} 堂／次` : ""}
                    {row.balance_consumed
                      ? ` · 扣儲值票 $${row.balance_consumed.toLocaleString()}${row.balance_after != null ? `，剩 $${row.balance_after.toLocaleString()}` : ""}`
                      : ""}
                  </>
                )}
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
                    {row.purchase_quantity
                      ? "確定這筆購買已退款？抽到的票會退回客人，買到的未用堂數會收回；已用過堂數會被拒絕。"
                      : "確定這筆結帳已退款或作廢，要把票退回客人？"}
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
                    {row.purchase_quantity ? "退回購買" : "退回票券"}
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

"use client";

import { useEffect, useRef, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import type { PaymentMethod } from "@/lib/commerce/domain";

const endpoint = "/api/staff/stored-value/top-up-bag";

type Offer = { activityId: string; version: number; title: string; tier: string; bagPrice: number };
type Order = { id: string; tier: string; state: string; unknown: string | null; planned: number;
  bagPrice: number; principal: number | null; rate: number | null; prize: string | null };
type Props = {
  organizationId: string; locationId: string; customerId: string; planned: number | null;
  method: PaymentMethod; onHoldChange: (hold: boolean) => void;
};

export function TopUpBagOperations({ organizationId, locationId, customerId, planned, method, onHoldChange }: Props) {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [notice, setNotice] = useState("");
  const [reason, setReason] = useState("");
  const sending = useRef(false);
  const retryId = useRef<string | null>(null);
  const storageKey = "enjoye-top-up-bag:" + [organizationId, locationId, customerId].join(":");
  const terminal = order?.state === "settled" || order?.state === "cancelled";
  const held = busy || recovering || Boolean(order && order.state !== "cancelled");
  useEffect(() => {
    onHoldChange(held);
    return () => onHoldChange(false);
  }, [held, onHoldChange]);

  useEffect(() => {
    if (busy || terminal) return;
    const controller = new AbortController();
    let releaseClosed = false;
    async function refresh() {
      if (releaseClosed) return;
      try {
        const params = new URLSearchParams({ organizationId, locationId, customerId, planned: String(planned ?? "") });
        let previousId: string | null = null;
        try { previousId = sessionStorage.getItem(storageKey); } catch {}
        if (previousId) {
          params.set("orderId", previousId);
          setRecovering(true);
        }
        const get = async () => {
          const result = await fetch(endpoint + "?" + params.toString(), { cache: "no-store", signal: controller.signal });
          if (!result.ok) throw new Error();
          return await result.json() as { offer?: Offer; order?: Order; disabled?: boolean } | null;
        };
        let current = await get();
        if (previousId && !current) {
          params.delete("orderId");
          current = await get();
        }
        if (controller.signal.aborted) return;
        setRecovering(false);
        releaseClosed = current?.disabled === true;
        setOffer(current?.offer ?? null);
        if (current?.order) {
          setOrder(current.order);
          try { sessionStorage.setItem(storageKey, current.order.id); } catch {}
        }
      } catch {
        if (!controller.signal.aborted) setOffer(null);
      }
    }
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 4000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [organizationId, locationId, customerId, planned, busy, terminal, storageKey]);

  async function send(action: string, amount?: number) {
    if (sending.current) return;
    if (action === "open") retryId.current ??= crypto.randomUUID();
    const orderId = order?.id ?? retryId.current;
    if (!orderId) return;
    try { sessionStorage.setItem(storageKey, orderId); } catch {}
    sending.current = true;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId, locationId, customerId, orderId, action, planned, method, amount, reason,
          activityId: offer?.activityId, version: offer?.version,
          manualPaymentConfirmed: amount !== undefined,
        }),
      });
      const result = await response.json() as Order & { error?: string };
      if (!response.ok || result.id !== orderId) throw new Error(result.error ?? "交易待確認，請勿重複收款");
      if (result.state === "cancelled") {
        retryId.current = null;
        try { sessionStorage.removeItem(storageKey); } catch {}
        setOrder(null);
      } else {
        setOrder(result);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "交易待確認，請勿重複收款");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (!offer && !order && !notice && !recovering) return null;
  const bag = order?.state === "pending_bag";
  const principal = order?.state === "drawn";
  const amount = bag ? order.bagPrice : principal ? order.principal : null;
  const phase = bag ? "bag" : "principal";
  return (
    <section className="mt-4 space-y-2 rounded-2xl border border-[#EBDBB8] bg-[#FAF5ED] p-3 text-sm">
      <h3 className="font-semibold text-[#81152F]">儲值福袋</h3>
      {recovering && !order && <p role="status">正在核對原福袋交易，請勿再次收款。</p>}
      {!order && offer && <>
        <p>{offer.title}・{offer.tier}・{formatTwd(offer.bagPrice)}</p>
        <button type="button" className="font-semibold text-[#81152F]" disabled={busy || recovering} onClick={() => { void send("open"); }}>
          加購福袋
        </button>
      </>}
      {order && <>
        <p>{order.tier}・預計儲值 {formatTwd(order.planned)}・福袋 {formatTwd(order.bagPrice)}</p>
        {order.principal !== null && <>
          <p>{order.prize}・應收本金 {formatTwd(order.principal)}・含福袋合計 {formatTwd(order.principal + order.bagPrice)}</p>
          <p>完成後儲值入帳 {formatTwd(order.planned)}・活動優惠 {formatTwd(order.planned - order.principal)}</p>
        </>}
        {order.state === "bag_paid" && <p role="status">福袋已收款，等待會員抽獎。</p>}
        {order.state === "settled" && <p role="status">已完成儲值入帳。</p>}
        {order.state === "review" && <p role="status">交易待審查，請勿另行收款或重建交易。</p>}
        {amount !== null && (bag || principal) && (
          order.unknown === phase ? <div>
            <p>請先核對這筆款項是否已收。結果不明時請勿再次收款。</p>
            <button type="button" className="font-semibold text-[#81152F]" disabled={busy}
              onClick={() => { void send(phase, amount); }}>確認已實收 {formatTwd(amount)}</button>
          </div> : <button type="button" className="font-semibold text-[#81152F]" disabled={busy}
            onClick={() => { void send("unknown-" + phase); }}>準備收款 {formatTwd(amount)}</button>
        )}
        {!terminal && order.state !== "review" && <div className="flex flex-wrap gap-2">
          <input value={reason} onChange={event => setReason(event.target.value)} placeholder="取消或送審原因"
            aria-label="取消或送審原因" className="rounded border border-[#EBDBB8] px-2" maxLength={500} />
          <button type="button" disabled={busy || !reason.trim()} onClick={() => { void send("review"); }}>取消或送審</button>
        </div>}
      </>}
      {notice && <p role="alert" className="text-[#81152F]">{notice}</p>}
    </section>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { formatTwd } from "@/lib/commerce/money";
import type { PaymentMethod } from "@/lib/commerce/domain";

const endpoint = "/api/staff/stored-value/top-up-bag";

type Offer = { activityId: string; version: number; title: string; tier: string; bagPrice: number };
type Order = { id: string; tier: string; state: string; unknown: string | null; planned: number; bagReceipt?:string|null; principalReceipt?:string|null; unknownSince?:string|null; courseBenefit?:boolean;needsRuleConfirmation?:boolean;
  bagPrice: number; principal: number | null; rate: number | null; prize: string | null };
type Props = {
  organizationId: string; locationId: string; customerId: string; planned: number | null;
  method: PaymentMethod; onHoldChange: (hold: boolean) => void; onDone: () => void;
};

export function TopUpBagOperations({ organizationId, locationId, customerId, planned, method, onHoldChange, onDone }: Props) {
  const {membership}=useOrganization();
  const manager=["OWNER","MANAGER"].includes(membership?.role??"");
  const [lookup,setLookup]=useState("");
  const [offer, setOffer] = useState<Offer | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [notice, setNotice] = useState("");
  const [reason, setReason] = useState("");
  const [refundReference,setRefundReference]=useState("");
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
          conversionConfirmed:action==="convert-course-benefit",reference:refundReference,refundConfirmed:action==="refund-bag",unpaidConfirmed:action==="confirm-unpaid",unknownSince:order?.unknownSince,
          activityId: offer?.activityId, version: offer?.version,
          manualPaymentConfirmed: amount !== undefined,
        }),
      });
      const result = await response.json() as Order & { error?: string;refunded?:boolean };
      if (!response.ok || result.id !== orderId) throw new Error(result.error ?? "交易待確認，請勿重複收款");
      if (result.state === "cancelled") {
        retryId.current = null;
        try { sessionStorage.removeItem(storageKey); } catch {}
        setOrder(null);
        if(result.refunded)setNotice("退款已登錄，抽獎資格已取消。");
        else if(action==="confirm-unpaid")setNotice("已確認未收款，福袋請求已取消。");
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

  async function findOrder() {
    const selected=lookup.trim();
    if(!manager||!selected||busy||order)return;
    setBusy(true);setNotice("");
    try {
      const params=new URLSearchParams({organizationId,locationId,customerId,orderId:selected});
      const response=await fetch(endpoint+"?"+params,{cache:"no-store"});
      const data=await response.json();
      if(!response.ok||!data?.order)throw Error(data?.error??"找不到此會員及分店的原福袋交易");
      setOrder(data.order);
      try { sessionStorage.setItem(storageKey,data.order.id); } catch {}
    }catch(error){setNotice(error instanceof Error?error.message:"福袋交易讀取失敗");}
    finally{setBusy(false);}
  }
  if (!offer && !order && !notice && !recovering && !manager) return null;
  const bag = order?.state === "pending_bag";
  const principal = order?.state === "drawn" && !order.needsRuleConfirmation;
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
      {!order && manager && <details>
        <summary className="cursor-pointer">查詢原福袋交易</summary>
        <div className="flex flex-wrap gap-2">
          <input value={lookup} onChange={event=>setLookup(event.target.value)} maxLength={36}
            aria-label="福袋交易或收據編號" placeholder="交易或收據 ID" className="rounded border px-2" />
          <button type="button" disabled={busy||!lookup.trim()} onClick={()=>void findOrder()}>查詢</button>
        </div>
      </details>}
      {order && <>
        {manager && <p className="break-all">交易 ID：{order.id}</p>}
        <p>{order.tier}・預計儲值 {formatTwd(order.planned)}・福袋 {formatTwd(order.bagPrice)}</p>
        {order.needsRuleConfirmation && order.state==="drawn" && <div className="space-y-2">
          <p>舊版本金已停止收款。原抽獎及福袋收據保留，等待主管確認全額本金及主課程折扣。</p>
          {manager&&order.id==="37efcf25-231e-4816-aeb4-2bdf29d99064"&&
            <button type="button" disabled={busy} className="underline" onClick={()=>{
              if(window.confirm("確認原福袋 NT$500 已收、尚未收本金。續辦本金 NT$6,600，付款後建立主課程 82 折的活動儲值批次。現在只轉換方案。"))void send("convert-course-benefit");
            }}>確認指定交易的續辦方案</button>}
        </div>}
        {!order.needsRuleConfirmation && order.principal !== null && <>
          <p>應收本金 {formatTwd(order.principal)}・含已收福袋共 {formatTwd(order.principal + order.bagPrice)}</p>
          <p>完成後儲值入帳 {formatTwd(order.planned)}・{order.courseBenefit
            ? `活動批次主課程實付 ${order.rate}%`
            : `活動優惠 ${formatTwd(order.planned - order.principal)}`}</p>
        </>}
        {order.state === "bag_paid" && <p role="status">福袋已收款，等待會員抽獎。</p>}
        {order.state === "settled" && <div className="flex items-center gap-2">
          <p role="status">已完成儲值入帳。</p>
          <button type="button" className="underline" onClick={()=>{
            try { sessionStorage.removeItem(storageKey); } catch {}
            onDone();
          }}>完成並關閉</button>
        </div>}
        {order.state === "review" && <p role="status">交易待審查，請勿另行收款或重建交易。</p>}
        {manager && order.unknown && <details>
          <summary className="cursor-pointer">主管核對未收款</summary>
          <p>請先查核原付款方式。登錄未收款會取消原福袋請求，或解除本金的待核對狀態。</p>
          <div className="flex flex-wrap gap-2">
            <input value={refundReference} onChange={event=>setRefundReference(event.target.value)} maxLength={200}
              aria-label="未收款憑證" placeholder="核對憑證編號" className="rounded border px-2" />
            <input value={reason} onChange={event=>setReason(event.target.value)} maxLength={500}
              aria-label="未收款原因" placeholder="核對說明" className="rounded border px-2" />
            <button type="button" disabled={busy||!refundReference.trim()||!reason.trim()} onClick={()=>{
              if(window.confirm("已確認原交易未收款？"))void send("confirm-unpaid");
            }}>登錄未收款</button>
          </div>
        </details>}
        {manager && order.state === "review" && order.bagReceipt && !order.prize && !order.unknown && <details>
          <summary className="cursor-pointer">主管登錄未抽獎退款</summary>
          <p>原付款方式退回福袋費用後，再登錄實際退款憑證。</p>
          <div className="flex flex-wrap gap-2">
            <input value={refundReference} onChange={event=>setRefundReference(event.target.value)}
              aria-label="退款憑證" placeholder="退款憑證編號" maxLength={200} className="rounded border px-2" />
            <input value={reason} onChange={event=>setReason(event.target.value)}
              aria-label="退款原因" placeholder="退款原因" maxLength={500} className="rounded border px-2" />
            <button type="button" disabled={busy||!refundReference.trim()||!reason.trim()} onClick={()=>{
              if(window.confirm("已依原付款方式退回 "+formatTwd(order.bagPrice)+"？"))void send("refund-bag",order.bagPrice);
            }}>確認已退款</button>
          </div>
        </details>}
        {amount !== null && (bag || principal) && (
          order.unknown === phase ? <div>
            <p>請先核對這筆款項是否已收。結果不明時請勿再次收款。</p>
            <button type="button" className="font-semibold text-[#81152F]" disabled={busy}
              onClick={() => { void send(phase, amount); }}>確認已實收 {formatTwd(amount)}</button>
          </div> : <button type="button" className="font-semibold text-[#81152F]" disabled={busy}
            onClick={() => { void send("unknown-" + phase); }}>準備收款 {formatTwd(amount)}</button>
        )}
        {order.state !== "cancelled" && order.state !== "review" && (!terminal || manager) && <div className="flex flex-wrap gap-2">
          <input value={reason} onChange={event => setReason(event.target.value)} placeholder="取消或送審原因"
            aria-label="取消或送審原因" className="rounded border border-[#EBDBB8] px-2" maxLength={500} />
          <button type="button" disabled={busy || !reason.trim()} onClick={() => { void send("review"); }}>{terminal?"申請退款審查":"取消或送審"}</button>
        </div>}
      </>}
      {notice && <p role="alert" className="text-[#81152F]">{notice}</p>}
    </section>
  );
}

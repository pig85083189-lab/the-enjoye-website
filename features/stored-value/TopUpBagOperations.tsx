"use client";

import { useEffect, useRef, useState } from "react";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { formatTwd } from "@/lib/commerce/money";
import type { PaymentMethod } from "@/lib/commerce/domain";

const endpoint = "/api/staff/stored-value/top-up-bag";

type Offer = { activityId: string; version: number; title: string; tier: string; bagPrice: number };
type Tier = { activityId: string; name: string; minimum: number; maximum: number | null; price: number };
type Order = { id: string; tier: string; state: string; unknown: string | null; planned: number; bagReceipt?:string|null; principalReceipt?:string|null; unknownSince?:string|null; courseBenefit?:boolean;needsRuleConfirmation?:boolean;
  bagPrice: number; principal: number | null; rate: number | null; prize: string | null };
type Props = {
  organizationId: string; locationId: string; customerId: string; planned: number | null;
  method: PaymentMethod; visible: boolean; onPreset: (amount: number) => void; onHoldChange: (hold: boolean) => void; onCollectingChange: (collecting: boolean) => void; onDone: () => void;
};

export function TopUpBagOperations({ organizationId, locationId, customerId, planned, method, visible, onPreset, onHoldChange, onCollectingChange, onDone }: Props) {
  const {membership}=useOrganization();
  const manager=["OWNER","MANAGER"].includes(membership?.role??"");
  const [lookup,setLookup]=useState("");
  const [offerResult, setOffer] = useState<{ planned: number | null; value: Offer | null } | null>(null);
  const offer = offerResult?.planned === planned ? offerResult.value : null;
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [tierError, setTierError] = useState(false);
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
  const bag = order?.state === "pending_bag";
  const principal = order?.state === "drawn" && !order.needsRuleConfirmation;
  useEffect(() => {
    onCollectingChange(bag || principal);
    return () => onCollectingChange(false);
  }, [bag, principal, onCollectingChange]);
  const held = busy || recovering || Boolean(order && order.state !== "cancelled");
  useEffect(() => {
    onHoldChange(held);
    return () => onHoldChange(false);
  }, [held, onHoldChange]);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ organizationId, locationId, customerId, view: "tiers" });
    setTierError(false);
    void fetch(endpoint + "?" + params, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data: { tiers: Tier[] } = await response.json();
        if (!controller.signal.aborted) setTiers(data.tiers);
      })
      .catch(() => { if (!controller.signal.aborted) setTierError(true); });
    return () => controller.abort();
  }, [visible, organizationId, locationId, customerId]);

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
        setOffer({ planned, value: current?.offer ?? null });
        if (current?.order) {
          setOrder(current.order);
          try { sessionStorage.setItem(storageKey, current.order.id); } catch {}
        }
      } catch {
        if (!controller.signal.aborted) setOffer({ planned, value: null });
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
  if (!visible) return null;
  const amount = bag ? order.bagPrice : principal ? order.principal : null;
  // One-payment collection: staff collects top-up + bag fee in a single payment
  // before the draw. The backend still records two receipts (bag now, principal
  // after the draw), so the amount sent per step is unchanged; only the amount
  // staff is told to collect differs.
  const collectAmount = bag && order ? order.planned + order.bagPrice : amount;
  const phase = bag ? "bag" : "principal";
  return (
    <section className="mt-4 space-y-3 rounded-2xl border border-[#eaded1] bg-[#faf5ee] p-3.5 text-sm">
      <h3 className="font-semibold text-[#81152F]">{order ? order.tier : "活動級距"}</h3>
      {recovering && !order && <p role="status">正在核對原福袋交易，請勿再次收款。</p>}
      {!order && tiers.length > 0 && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {tiers.map(tier => {
            const selected = offer?.activityId === tier.activityId && offer.tier === tier.name;
            return (
              <button key={tier.activityId + ":" + tier.name} type="button" aria-pressed={selected}
                disabled={busy || recovering} onClick={() => onPreset(tier.minimum)}
                className={`min-w-0 rounded-xl border px-3 py-2.5 text-left disabled:opacity-50 ${selected
                  ? "border-[#81152F] bg-[#81152F] text-white" : "border-[#e5d5c6] bg-white text-[#59392f]"}`}>
                <span className="block font-semibold">{tier.name}</span>
                <span className="mt-1 block text-xs">
                  {formatTwd(tier.minimum)}{tier.maximum == null ? " 起" : tier.minimum === tier.maximum ? "" : ` 至 ${formatTwd(tier.maximum)}`}
                </span>
                <span className="mt-1 block text-xs">福袋 {formatTwd(tier.price)}・一次應收 {formatTwd(tier.minimum + tier.price)}{tier.maximum === null || tier.minimum !== tier.maximum ? " 起" : ""}</span>
              </button>
            );
          })}
        </div>
      )}
      {!order && tierError && <p role="status">暫時無法載入級距，請重新切換活動儲值。</p>}
      {!order && !offer && !recovering && <p className="text-xs text-secondary-text">選擇級距或輸入金額。符合目前活動條件時即可加購。</p>}
      {!order && offer && <>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <p>{offer.title} · {offer.tier}</p>
          <p className="text-lg font-semibold text-[#81152F]">一次應收 {planned ? formatTwd(planned + offer.bagPrice) : formatTwd(offer.bagPrice)}</p>
        </div>
        <button type="button" className="min-h-11 w-full rounded-xl bg-[#81152F] px-3 font-semibold text-white disabled:opacity-50"
          disabled={busy || recovering} onClick={() => { void send("open"); }}>
          加購福袋（一次付清，付款後抽獎）
        </button>
        <p className="text-xs text-secondary-text">會員一次付清儲值金額加福袋費用，儲值金全額入帳；抽中的折扣只用於日後課程，該筆儲值金用完後失效。</p>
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
        <div className="grid grid-cols-2 gap-2">
          <div><p className="text-xs">本次儲值</p><p className="text-lg font-semibold">{formatTwd(order.planned)}</p></div>
          <div><p className="text-xs">福袋費用</p><p className="text-lg font-semibold">{formatTwd(order.bagPrice)}</p></div>
        </div>
        {order.needsRuleConfirmation && order.state==="drawn" && <div className="space-y-2">
          <p>舊版本金已停止收款。原抽獎及福袋收據保留，等待主管確認全額本金及主課程折扣。</p>
          {manager&&order.id==="37efcf25-231e-4816-aeb4-2bdf29d99064"&&
            <button type="button" disabled={busy} className="underline" onClick={()=>{
              if(window.confirm("確認原福袋 NT$500 已收、尚未收本金。續辦本金 NT$6,600，付款後建立主課程 82 折的活動儲值批次。現在只轉換方案。"))void send("convert-course-benefit");
            }}>確認指定交易的續辦方案</button>}
        </div>}
        {amount !== null && <div className="rounded-xl border border-[#eaded1] bg-white p-3">
          <p className="text-xs text-secondary-text">{bag ? "一次應收（儲值＋福袋）" : "本金入帳確認"}</p>
          <p className="text-2xl font-semibold tabular-nums text-[#81152F]">{formatTwd(collectAmount ?? amount)}</p>
          {bag && <p>儲值 {formatTwd(order.planned)} 全額入帳＋福袋 {formatTwd(order.bagPrice)}，一次收清後會員再抽獎。</p>}
          {!bag && order.courseBenefit && order.rate !== null && <p>主課程專屬 {order.rate / 10} 折（只用於課程，該筆儲值金用完失效）</p>}
          {!bag && <p>本金已於一次收款時收取，請勿再向會員收款；若尚未收取，請先收取後再確認入帳。</p>}
        </div>}
        {order.state === "bag_paid" && <p role="status">已一次收款，等待會員抽獎。抽獎後請回來確認本金入帳，勿再收款。</p>}
        {order.state === "settled" && <div className="flex items-center gap-2">
          <p role="status">已完成儲值入帳。</p>
          <button type="button" className="underline" onClick={()=>{
            try { sessionStorage.removeItem(storageKey); } catch {}
            onDone();
          }}>完成並關閉</button>
        </div>}
        {order.state === "review" && <p role="status">交易待審查，請勿另行收款或重建交易。</p>}
        {manager && order.unknown && <details className="border-t border-[#eaded1] pt-2">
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
        {manager && order.state === "review" && order.bagReceipt && !order.prize && !order.unknown && <details className="border-t border-[#eaded1] pt-2">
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
            <button type="button" className="mt-2 min-h-11 w-full rounded-xl bg-[#81152F] px-3 font-semibold text-white disabled:opacity-50" disabled={busy}
              onClick={() => { void send(phase, amount); }}>{bag ? `確認已一次實收 ${formatTwd(collectAmount ?? amount)}` : `確認本金入帳 ${formatTwd(amount)}（已收款）`}</button>
          </div> : <button type="button" className="mt-2 min-h-11 w-full rounded-xl bg-[#81152F] px-3 font-semibold text-white disabled:opacity-50" disabled={busy}
            onClick={() => { void send("unknown-" + phase); }}>{bag ? `準備一次收款 ${formatTwd(collectAmount ?? amount)}` : `確認本金入帳 ${formatTwd(amount)}（已收款）`}</button>
        )}
        <details className="space-y-2 border-t border-[#eaded1] pt-2">
          <summary className="cursor-pointer font-medium">交易資訊及異常處理</summary>
          {manager && <p className="break-all">交易編號 {order.id}</p>}
          {order.bagReceipt && <p className="break-all">福袋收據 {order.bagReceipt}</p>}
          {order.principalReceipt && <p className="break-all">本金收據 {order.principalReceipt}</p>}
          {order.state !== "cancelled" && order.state !== "review" && (!terminal || manager) && <div className="flex flex-wrap gap-2">
          <input value={reason} onChange={event => setReason(event.target.value)} placeholder="取消或送審原因"
            aria-label="取消或送審原因" className="rounded border border-[#EBDBB8] px-2" maxLength={500} />
          <button type="button" disabled={busy || !reason.trim()} onClick={() => { void send("review"); }}>{terminal?"申請退款審查":"取消或送審"}</button>
          </div>}
        </details>
      </>}
      {notice && <p role="alert" className="text-[#81152F]">{notice}</p>}
    </section>
  );
}

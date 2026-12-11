"use client";

import { useRef, useState, useEffect, useMemo, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { formatTwd } from "@/lib/commerce/money";
import { OilBagCheckout } from "./OilBagCheckout";
import { CheckoutTicketPicker, type CheckoutTicketChoice } from "@/features/tickets/CheckoutTicketPicker";
import type { Product } from "@/lib/products/domain";

const path = "/api/staff/products/receipts";
const field = "min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm";
const methods = { CASH: "現金", CARD: "刷卡", TRANSFER: "轉帳", OTHER: "其他" };
type Member = { id: string; name: string; phoneHint: string; lineStatus: string };
const memberLabel = (m: Member) => `${m.name} · ${m.phoneHint ? "手機末碼 "+m.phoneHint : "未留電話"} · ${m.lineStatus === "verified" ? "LINE 已驗證" : m.lineStatus === "unverified" ? "LINE 未驗證" : "LINE 待確認"}`;
type Receipt = {
  id: string; transaction_number: string; status: string; completed_at: string;
  total_minor: number; standalone: boolean; topUpBagReceipt?: boolean;
  packageRefundStage?: "reserved" | "review" | "refunded" | null;
  packageRefundReason?: string | null;
  activityPackageReview?: "available" | "review";
  canRecordPackageRefund?: boolean;
  paidBagReview?: "available" | "review";
  retailBagRefundStage?: "reserved" | "review" | null;
  transaction_items: { id: string; name_snapshot: string; quantity: number; line_total_minor: number }[];
};
type Sale = {
  action: "settle"; requestId: string; customerId: string; locationId: string;
  paymentConfirmed: true; method: keyof typeof methods; amountMinor: number;
  items: { productId: string; quantity: number; awardId?: string }[];
  ticketWalletEntryId?: string;
  paidBag?: {activityId:string;bookingReceiptId?:string};
  payments?: {method: keyof typeof methods; amount: number}[];
};

type PaidBagOption = {id:string;title:string;kind:"oil"|"course";productId:string;price:number};

type AwardChoice = { awardId: string; productId: string; name: string; saving: number };

class ReceiptRequestError extends Error {
  constructor(message: string, readonly rolledBack: boolean) { super(message); }
}

async function request<T>(params: Record<string, string>, payload?: object): Promise<T> {
  const response = await fetch(path + "?" + new URLSearchParams(params), {
    cache: "no-store",
    ...(payload && { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: params.organizationId, ...payload }) }),
  });
  const data = await response.json();
  if (!response.ok) throw new ReceiptRequestError(data.error || "商品交易操作未完成", data.rolledBack === true);
  return data;
}

export function ProductSalesPanel({
  organizationId, locationId, products, canRefund, onStockChanged, historyOnly = false, defaultOpen = false,
  stockByProductId,
}: {
  organizationId: string; locationId: string; products: readonly Product[];
  canRefund: boolean; onStockChanged: () => void; historyOnly?: boolean; defaultOpen?: boolean;
  /** Current-location stock per product id, derived from the inventory ledger in ProductsPageClient. */
  stockByProductId?: Readonly<Record<string, number>>;
}) {
  const [tab,setTab]=useState<"general"|"buy"|"offer">("general");
  const [productSearch,setProductSearch]=useState("");
  const [category,setCategory]=useState("");
  const [offerCount,setOfferCount]=useState<number|null>(null);
  const [paidOptions,setPaidOptions]=useState<PaidBagOption[]>([]);
  const [paidActivity,setPaidActivity]=useState("");
  const [bookingReceipt,setBookingReceipt]=useState("");
  // Product ids attached to a free-bag release. Finance rejects them in a standalone
  // settle (paid_bag_requires_dedicated_checkout), so they must never enter the
  // general cart; they are bought only through the OilBagCheckout flow below.
  // The id list comes from GET bagProductIds, but a failed/empty read must NOT be
  // treated as "no bag exists" (that is exactly how the bag slipped back into the
  // cart in Production): the catalog product named 精油自由福袋 is therefore also
  // protected by name from the very first render, with no server round-trip.
  const [bagProductIds,setBagProductIds]=useState<string[]>([]);
  const [designatedIds,setDesignatedIds]=useState<string[]>([]);
  const [drawRetry,setDrawRetry]=useState<{transactionId:string;message:string}|null>(null);
  const [bagIdsState,setBagIdsState]=useState<"loading"|"ready"|"failed">("loading");
  useEffect(()=>{
    const controller=new AbortController();
    fetch(path+"?"+new URLSearchParams({organizationId,paidBagOptions:"1"}),{cache:"no-store",signal:controller.signal})
      .then(r=>r.ok?r.json():null)
      .then(r=>{if(!controller.signal.aborted)setPaidOptions(Array.isArray(r?.options)?r.options:[]);})
      .catch(()=>{if(!controller.signal.aborted)setPaidOptions([]);});
    fetch(path+"?"+new URLSearchParams({organizationId,bagProductIds:"1"}),{cache:"no-store",signal:controller.signal})
      .then(r=>{if(!r.ok) throw new Error("bag ids unavailable"); return r.json();})
      .then(r=>{if(!controller.signal.aborted){
        setBagProductIds(Array.isArray(r?.bagProductIds)?r.bagProductIds.filter((id:unknown):id is string=>typeof id==="string"):[]);
        setDesignatedIds(Array.isArray(r?.designatedProductIds)?r.designatedProductIds.filter((id:unknown):id is string=>typeof id==="string"):[]);
        setBagIdsState("ready");
      }})
      .catch(()=>{if(!controller.signal.aborted){setBagProductIds([]);setBagIdsState("failed");}});
    return ()=>controller.abort();
  },[organizationId]);
  const protectedIds=useMemo(()=>new Set<string>([
    ...bagProductIds,
    ...products.filter(product=>product.name==="精油自由福袋" && !designatedIds.includes(product.id)).map(product=>product.id),
  ]),[bagProductIds,products,designatedIds]);
  const legacyOptions=paidOptions.filter(row=>row.id!=="5dae009b-e979-4822-9d38-b282531e6e2b");
  const paidChoice=legacyOptions.find(row=>row.id===paidActivity);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Member[]>([]);
  const [member, setMember] = useState<Member | null>(null);
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [method, setMethod] = useState<keyof typeof methods>("CASH");
  const [confirmed, setConfirmed] = useState(false);
  const [refund, setRefund] = useState<Receipt | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Sale | null>(null);
  const running = useRef(false);
  const [choices, setChoices] = useState<AwardChoice[] | null>(null);
  const [secondMethod, setSecondMethod] = useState<keyof typeof methods | "">("");
  const [firstAmount, setFirstAmount] = useState(0);
  const [awards, setAwards] = useState<Record<string,string>>({});
  const [ticketChoice, setTicketChoice] = useState<CheckoutTicketChoice | null>(null);
  function clearQuote() {
    setChoices(null);
    setAwards({});
    setSecondMethod("");
    setFirstAmount(0);
    setConfirmed(false);
  }

  const active = products.filter(product => product.isActive && product.currency === "TWD"
    && (paidChoice?.productId===product.id || !protectedIds.has(product.id))
    && (!paidOptions.some(option=>option.productId===product.id)||paidChoice?.productId===product.id));
  // A bag added before the protected list finished loading must not linger in
  // the cart: drop it (except the selected paid-bag activity product) and tell
  // staff to use the bag purchase flow instead.
  useEffect(()=>{
    const removed=Object.keys(cart).filter(id=>protectedIds.has(id) && id!==paidChoice?.productId);
    if(!removed.length) return;
    setCart(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>!removed.includes(id))));
    clearQuote();
    setNotice("已將福袋商品移出一般購物車，請改用購買福袋流程單獨結帳。");
  },[cart,protectedIds,paidChoice?.productId]);
  const lines = Object.entries(cart).map(([id, quantity]) => ({
    id, quantity, product: active.find(product => product.id === id),
  }));
  const subtotal = lines.reduce((sum, line) => sum + (line.product?.priceMinor ?? 0) * line.quantity, 0);
  const categories = [...new Set(active.map(product => product.category).filter((value): value is string => Boolean(value)))];
  const visibleProducts = active.filter(product => (!category || product.category === category)
    && `${product.name} ${product.sku ?? ""} ${product.category ?? ""}`.toLocaleLowerCase().includes(productSearch.trim().toLocaleLowerCase()));
  function changeQty(productId: string, next: number) {
    if (next <= 0) {
      setCart(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== productId)));
    } else {
      setCart(previous => ({ ...previous, [productId]: Math.min(next, 999) }));
    }
    clearQuote();
  }

  const saving = (choices ?? []).reduce((sum, choice) =>
    sum + (awards[choice.productId] === choice.awardId ? choice.saving : 0), 0);
  const ticketSaving = ticketChoice && saving === 0 ? ticketChoice.quote.discountTotal : 0;
  const total = subtotal - saving - ticketSaving;
  const splitMethod = saving > 0 && total > 1 ? secondMethod : "";
  const validPaid = !paidChoice || (lines.some(line=>line.id===paidChoice.productId)
    && (paidChoice.kind==="course" ? lines.length===1 && /^[0-9a-f-]{36}$/i.test(bookingReceipt.trim()) : lines.length>1));
  const validSplit = !splitMethod || (method !== splitMethod && Number.isInteger(firstAmount) && firstAmount > 0 && firstAmount < total);

  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try { await task(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "商品交易操作未完成"); }
    finally { running.current = false; setBusy(false); }
  }

  async function readHistory(customerId: string, target: number) {
    const data = await request<{ receipts: Receipt[]; hasMore: boolean; packageHistoryUnavailable?: boolean }>({
      organizationId, customerId, page: String(target), ...(canRefund ? { includeBagPackages: "1" } : {}),
    });
    setReceipts(data.receipts);
    if (data.packageHistoryUnavailable) setError("福袋套票紀錄暫時無法查詢。");
    setPage(target);
    setMore(data.hasMore);
  }

  function search(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      setMatches([]);
      const data = await request<{ members: Member[] }>({ organizationId, memberQuery: query.trim() });
      setMatches(data.members);
      setNotice(data.members.length ? "" : "找不到符合姓名或電話的正式會員。");
    });
  }

  function choose(customer: Member) {
    if (pending) return;
    if (member?.id!==customer.id) {
      setCart({});setPaidActivity("");setBookingReceipt("");setTab("general");setOfferCount(null);
    }
    setMember(customer);
    setTicketChoice(null);
    clearQuote();
    setReceipts(null);
    setMore(false);
    setConfirmed(false);
    setRefund(null);
    setNotice("");
    if (historyOnly) void run(() => readHistory(customer.id, 0));
  }

  function pay(event: FormEvent) {
    event.preventDefault();
    if (!member || !locationId || running.current) return;
    let attempt = pending;
    if (!attempt) {
      if (lines.some(line => protectedIds.has(line.id) && line.id !== paidChoice?.productId)) {
        setError("福袋商品請使用購買福袋流程單獨結帳，請先將福袋從購物車移除。");
        return;
      }
      if (!confirmed || !validSplit || !validPaid || !lines.length || lines.some(line => !line.product)) return;
      attempt = {
        action: "settle", requestId: crypto.randomUUID(), customerId: member.id, locationId,
        paymentConfirmed: true, method, amountMinor: total,
        ...(paidChoice&&{paidBag:{activityId:paidChoice.id,...(paidChoice.kind==="course"&&{bookingReceiptId:bookingReceipt.trim()})}}),
        ...(splitMethod && {payments:[{method,amount:firstAmount},{method:splitMethod,amount:total-firstAmount}]}),
        items: lines.map(line => ({ productId: line.id, quantity: line.quantity, ...(awards[line.id] && { awardId: awards[line.id] }) })),
        ...(ticketChoice && saving === 0 && { ticketWalletEntryId: ticketChoice.walletEntryId }),
      };
    }
    const sale = attempt;
    setPending(sale);
    void run(async () => {
      let result: { transactionId?: string; draws?: {ticketName:string}[]; drawError?: string } = {};
      try {
        result = await request({ organizationId }, sale);
      } catch (cause) {
        if (cause instanceof ReceiptRequestError && cause.rolledBack) {
          setPending(null);
          clearQuote();
          onStockChanged();
        }
        throw cause;
      }
      setPending(null);
      setPaidActivity("");
      setBookingReceipt("");
      setCart({});
      clearQuote();
      
      setConfirmed(false);
      setTicketChoice(null);
      const drawnNames = (result.draws ?? []).map((draw) => draw.ticketName);
      setDrawRetry(result.drawError && result.transactionId
        ? { transactionId: result.transactionId, message: result.drawError } : null);
      setNotice(drawnNames.length
        ? `結帳完成，抽中：${drawnNames.join("、")}。已進會員票券包，下次結帳可用。`
        : sale.ticketWalletEntryId ? "商品結帳已完成，票券已扣次。" : "商品結帳已完成。");
      onStockChanged();
      if (historyOnly) await readHistory(sale.customerId, 0);
    });
  }

  function reverse(event: FormEvent) {
    event.preventDefault();
    if (!refund || !member || !reason.trim()) return;
    void run(async () => {
      if (refund.paidBagReview === "available") {
        await request({organizationId},{action:"requestPaidBagRefundReview",amountMinor:refund.total_minor,
          transactionId:refund.id,reason:reason.trim()});
        setRefund(null);
        setReason("");
        setNotice("已暫停此筆福袋抽獎及優惠使用，等待主管審查。");
        await readHistory(member.id,page);
        return;
      }
      if (refund.activityPackageReview === "available") {
        const response = await fetch("/api/staff/packages/checkout-transaction",{
          method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
            organizationId,action:"AWARD_REFUND_REVIEW",receiptId:refund.id,reason:reason.trim(),
          }),
        });
        const result=await response.json();
        if(!response.ok)throw Error(result.error||"退款審查登記失敗");
        setRefund(null);setReason("");setNotice("已提交套票權益退款審查，並暫停扣堂。");
        await readHistory(member.id,page);
        return;
      }
      const isPackage = refund.packageRefundStage !== undefined;
      const preparing = isPackage && refund.packageRefundStage === null;
      const prepareRetail = refund.retailBagRefundStage === null;
      const result = await request<{ stage?: string }>({ organizationId }, {
        action: prepareRetail ? "prepareRetailBagRefund" : !isPackage ? "void" : preparing ? "preparePackageRefund" : "confirmPackageRefund",
        transactionId: refund.id, reason: reason.trim(), amountMinor: refund.total_minor, refundConfirmed: !preparing,
      });
      setRefund(null);
      setReason("");
      if (prepareRetail) {
        setNotice(result.stage === "review" ? "此福袋已抽獎，已轉主管個案審查。"
          : "已暫停此筆福袋抽獎，依原收款方式全額退款後，請回到本筆交易登錄。");
      } else if (!isPackage) {
        setNotice("退款已登錄，應回補的庫存已回補。");
        onStockChanged();
      } else {
        setNotice(result.stage === "review" ? "此套票有使用或異動紀錄，已轉主管個案審查。"
          : result.stage === "reserved" ? "已暫停套票扣堂。依原收款方式全額退款後，請返回此筆交易登錄。若款項已退回，只需登錄原交易。"
          : "全額退款已登錄，套票已撤銷。");
      }
      await readHistory(member.id, page);
    });
  }

  return <Card padding="lg" className="space-y-4">
    <details className="space-y-4" open={defaultOpen}>
      <summary className="cursor-pointer font-semibold text-text">{historyOnly ? "商品及福袋交易管理" : "商品結帳"}</summary>
      <form onSubmit={search} className="flex flex-wrap items-end gap-2">
        <label className="min-w-40 flex-1 text-sm">會員姓名或手機號碼
          <input className={field} value={query} maxLength={60} onChange={event => setQuery(event.target.value)}
            disabled={busy || Boolean(pending)}/>
        </label>
        <Button type="submit" disabled={busy || query.trim().length < 2 || Boolean(pending)}>查詢會員</Button>
      </form>
      {matches.length > 0 && <ul className="flex flex-wrap gap-2">
        {matches.map(candidate => <li key={candidate.id}>
          <Button type="button" variant="secondary" disabled={busy || Boolean(pending)}
            onClick={() => choose(candidate)}>{memberLabel(candidate)}</Button>
        </li>)}
      </ul>}
      {member && <>
        <div className="text-sm font-medium">目前會員 {memberLabel(member)}
          {offerCount!==null && <span className="block">可使用的精油福袋優惠 {offerCount} 份</span>}
        </div>
        {!historyOnly && <>
        <nav aria-label="商品結帳類型" className="grid grid-cols-3 gap-1">
          {([["general","一般商品"],["buy","購買福袋"],["offer","福袋優惠"]] as const).map(([id,label])=>
            <button key={id} type="button" aria-pressed={tab===id} disabled={busy||Boolean(pending)}
              onClick={()=>setTab(id)} className={"min-h-11 break-words rounded-lg border px-1 text-sm "+(tab===id?"bg-[#74243a] text-white":"bg-white")}>
              {label}
            </button>)}
        </nav>
        <div hidden={tab!=="general"}>
        <form onSubmit={pay} className="space-y-3 rounded-xl border border-border p-3">
          <h3 className="font-semibold">商品單獨結帳</h3>
          <fieldset disabled={busy || Boolean(pending)} className="space-y-3">
            {member.lineStatus==="verified" && legacyOptions.length>0 && <section className="space-y-2 rounded-lg border border-border p-2">
              <label>付費福袋活動
                <select className={field} value={paidActivity} onChange={event=>{
                  setPaidActivity(event.target.value);
                  setBookingReceipt("");
                  clearQuote();
                }}><option value="">一般商品結帳</option>
                  {legacyOptions.map(row=><option key={row.id} value={row.id}>{row.title} · {formatTwd(row.price)}</option>)}
                </select>
              </label>
              {paidChoice && <Button type="button" onClick={()=>{
                setCart(previous=>({... (paidChoice.kind==="course"?{}:previous),[paidChoice.productId]:1}));
                clearQuote();
              }}>加入此活動福袋</Button>}
              {paidChoice?.kind==="course"&&<label>已付款療程收據 UUID
                <input className={field} value={bookingReceipt} onChange={event=>{setBookingReceipt(event.target.value);setConfirmed(false);}}/>
              </label>}
            </section>}

            <section className="space-y-2 rounded-xl border border-[#e7d9bf] bg-[#faf5ed] p-3">
              <h4 className="font-semibold text-[#74243a]">精油自由福袋 · 每袋 NT$500</h4>
              <p className="text-sm">付款確認後發放 1 次抽獎資格／袋。福袋需單獨結帳，不與一般商品合併為同一筆收據；一般商品購物車內容不受影響。</p>
              {member.lineStatus!=="verified" && <p className="text-sm">需先選擇已驗證 LINE 的會員才能購買福袋。</p>}
              <Button type="button" variant="secondary" onClick={()=>{
                const target=document.getElementById("oil-bag-purchase");
                if(target)target.scrollIntoView({behavior:"smooth",block:"start"});
                else setTab("buy");
              }}>前往購買福袋</Button>
            </section>

            <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
              <div className="min-w-0 flex-1 space-y-3">
                <label className="block text-sm">搜尋商品
                  <input className={field} value={productSearch} placeholder="搜尋商品名稱、SKU" onChange={e=>{setProductSearch(e.target.value);}}/>
                </label>
                <div className="flex flex-wrap gap-2" role="group" aria-label="商品分類">
                  <button key="all" type="button" aria-pressed={category===""} onClick={()=>setCategory("")}
                    className={"min-h-9 rounded-full border px-3.5 text-[13px] "+(category===""?"border-[#74243a] bg-[#74243a] text-white":"border-border bg-surface text-text")}>全部</button>
                  {categories.map(value=><button key={value} type="button" aria-pressed={category===value} onClick={()=>setCategory(value)}
                    className={"min-h-9 rounded-full border px-3.5 text-[13px] "+(category===value?"border-[#74243a] bg-[#74243a] text-white":"border-border bg-surface text-text")}>{value}</button>)}
                </div>
                {visibleProducts.length===0 ? <p className="text-sm text-secondary-text">找不到符合的商品，試試調整搜尋或分類。</p> : (
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                  {visibleProducts.map(product=>{
                    const quantity=cart[product.id]??0;
                    const stock=stockByProductId?.[product.id];
                    return <article key={product.id} data-product-card data-product-id={product.id}
                      className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-surface">
                      <div className="relative flex h-[104px] items-center justify-center bg-primary-light text-3xl font-semibold text-primary" aria-hidden>
                        {product.name.slice(0,1)}
                        {stock!==undefined && <span className="absolute right-2 top-2 rounded-full bg-[#74243a] px-2 py-0.5 text-[11px] font-medium text-white">庫存 {stock}</span>}
                      </div>
                      <div className="flex flex-1 flex-col p-3">
                        <p className="min-h-[2.6rem] text-sm font-medium leading-snug">{product.name}</p>
                        <p className="mt-1 truncate text-xs text-secondary-text">{[product.sku,product.category].filter(Boolean).join(" · ")||"未分類"}</p>
                        <p className="mb-2 mt-1 text-base font-semibold">{formatTwd(product.priceMinor)}</p>
                        {quantity>0 ? (
                          <div className="mt-auto flex items-center justify-between pt-2">
                            <button type="button" aria-label={`減少 ${product.name} 數量`} onClick={()=>changeQty(product.id,quantity-1)}
                              className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-surface text-base">−</button>
                            <span className="text-sm font-semibold tabular-nums" aria-label={`${product.name} 數量`}>{quantity}</span>
                            <button type="button" aria-label={`增加 ${product.name} 數量`} onClick={()=>changeQty(product.id,quantity+1)}
                              className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-surface text-base">+</button>
                          </div>
                        ) : (
                          <Button type="button" className="mt-auto" disabled={Object.keys(cart).length>=30} onClick={()=>{
                            setCart(previous=>({...previous,[product.id]:1}));
                            clearQuote();
                          }}>加入購物車</Button>
                        )}
                      </div>
                    </article>;
                  })}
                </div>)}
              </div>

              <aside className="w-full shrink-0 rounded-2xl border border-border bg-surface p-4 lg:sticky lg:top-4 lg:w-[320px]" aria-label="購物車">
                <h4 className="font-semibold">購物車 · {lines.length} 項</h4>
                {lines.length===0 ? <p className="mt-2 text-sm text-secondary-text">尚未加入商品，點商品卡片加入購物車。</p> : (
                <ul className="mt-2 space-y-2">
                  {lines.map(line=><li key={line.id} className="flex items-start justify-between gap-2 border-t border-border pt-2 text-sm">
                    <span className="min-w-0 break-words">{line.product?.name ?? "商品已無法販售"} × {line.quantity}
                      {line.product && <span className="block text-xs text-secondary-text">{formatTwd(line.product.priceMinor)}／件 · 小計 {formatTwd(line.product.priceMinor*line.quantity)}</span>}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <button type="button" aria-label={`減少 ${line.product?.name ?? "商品"} 數量`} onClick={()=>changeQty(line.id,line.quantity-1)}
                        className="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-surface">−</button>
                      <span className="w-6 text-center tabular-nums">{line.quantity}</span>
                      <button type="button" aria-label={`增加 ${line.product?.name ?? "商品"} 數量`} onClick={()=>changeQty(line.id,line.quantity+1)}
                        className="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-surface">+</button>
                      <button type="button" className="pl-1 text-xs text-secondary-text underline" onClick={()=>{
                        setCart(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>id!==line.id)));
                        clearQuote();
                      }}>移除</button>
                    </span>
                  </li>)}
                </ul>)}
                <div className="mt-3 space-y-1 border-t border-border pt-3 text-sm">
                  <p className="flex justify-between gap-2"><span>會員</span><span className="min-w-0 break-words text-right">{member.name}</span></p>
                  <p className="flex justify-between gap-2"><span>小計</span><span>{formatTwd(subtotal)}</span></p>
                  {saving>0 && <p className="flex justify-between gap-2"><span>福袋優惠省下</span><span>−{formatTwd(saving)}</span></p>}
                  {ticketSaving>0 && <p className="flex justify-between gap-2"><span>票券省下（{ticketChoice?.ticket.name}）</span><span>−{formatTwd(ticketSaving)}</span></p>}
                  <p className="flex justify-between gap-2 text-base font-semibold"><span>合計</span><span>{formatTwd(total)}</span></p>
                </div>
                {!paidChoice && lines.length > 0 && <CheckoutTicketPicker
                  customerId={member.id}
                  memberName={member.name}
                  kinds={["product"]}
                  lines={lines.filter(line=>line.product).map(line=>({name:line.product!.name,unitPrice:line.product!.priceMinor,quantity:line.quantity}))}
                  disabled={busy || Boolean(pending)}
                  blockedReason={saving>0 ? "已使用福袋優惠，一筆結帳只能用一個優惠來源；取消福袋優惠後才能選票券。" : ""}
                  onChange={(choice)=>{setTicketChoice(choice);setConfirmed(false);}}
                />}
                {!paidChoice && !ticketChoice && member.lineStatus === "verified" && lines.length > 0 && <section className="mt-3 space-y-2 rounded-lg border border-[#ebdbb8] bg-[#faf5ed] p-3">
                  <Button type="button" variant="secondary" onClick={() => void run(async () => {
                    clearQuote();
                    const result = await request<{ choices: AwardChoice[] }>({ organizationId }, {
                      action: "quoteAwards", customerId: member.id,
                      items: lines.map(line => ({productId: line.id, quantity: line.quantity})),
                    });
                    setChoices(result.choices);
                  })}>查詢商品可用中獎權益</Button>
                  {choices?.length === 0 && <p role="status">本次商品沒有可用權益。</p>}
                  {choices && lines.filter(line=>choices.some(choice=>choice.productId===line.id)).map(line=><label key={line.id} className="block text-sm">
                    {line.product?.name} · 一份權益適用一件
                    <select className={field} value={awards[line.id] ?? ""} onChange={e=>{
                      setAwards({...awards,[line.id]:e.target.value});setConfirmed(false);
                    }}>
                      <option value="">不使用</option>
                      {choices.filter(choice=>choice.productId===line.id).map(choice=><option key={choice.awardId}
                        value={choice.awardId} disabled={Object.entries(awards).some(([product,award])=>product!==line.id&&award===choice.awardId)}>
                        {choice.name} · 省下 {formatTwd(choice.saving)}
                      </option>)}
                    </select>
                  </label>)}
                  {saving>0 && <p role="status">原價 {formatTwd(subtotal)} · 省下 {formatTwd(saving)} · 應收 {formatTwd(total)}</p>}
                </section>}
                <label className="mt-3 block text-sm">收款方式
                  <select className={field} value={method} onChange={event => {
                    setMethod(event.target.value as keyof typeof methods);
                    setConfirmed(false);
                  }}>
                    {Object.entries(methods).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
                {saving>0 && total>1 && <label className="mt-3 block text-sm">第二種收款方式
                  <select className={field} value={splitMethod} onChange={event=>{
                    setSecondMethod(event.target.value as keyof typeof methods | "");setConfirmed(false);
                  }}>
                    <option value="">單一方式</option>
                    {Object.entries(methods).filter(([id])=>id!==method).map(([id,label])=><option key={id} value={id}>{label}</option>)}
                  </select>
                </label>}
                {splitMethod && <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <label className="text-sm">第一筆收款金額
                    <input className={field} type="number" min={1} max={total-1} value={firstAmount||""} onChange={event=>{
                      setFirstAmount(Number(event.target.value));setConfirmed(false);
                    }}/>
                  </label>
                  <p>第二筆收款金額 {formatTwd(Math.max(0,total-firstAmount))}</p>
                </div>}
                <label className="mt-3 flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/>
                  已確認會員 {memberLabel(member)}，實收 {formatTwd(total)}
                </label>
                {error && <p role="alert" className="mt-3 text-sm font-medium text-[#74243a]">{error}</p>}
                {bagIdsState==="failed" && <p role="alert" className="mt-3 text-sm font-medium text-[#74243a]">福袋商品清單暫時無法讀取，福袋請改用購買福袋流程單獨結帳。</p>}
                <Button type="submit" fullWidth className="mt-3" disabled={busy || !locationId || (!pending && (!confirmed || !validSplit || !validPaid || !lines.length))}>
                  {pending && !busy ? "用原交易編號重試" : `完成商品結帳 · ${formatTwd(total)}`}
                </Button>
              </aside>
            </div>
          </fieldset>
        </form>
        </div>
        {tab!=="general" && member.lineStatus!=="verified" && <p>請先選擇已驗證 LINE 的會員。</p>}
        </>}
        {member.lineStatus === "verified" && locationId && <div id="oil-bag-purchase" className="scroll-mt-4"><OilBagCheckout
          key={organizationId + ":" + locationId + ":" + member.id}
          organizationId={organizationId} locationId={locationId} customerId={member.id} products={products} mode={historyOnly ? "history" : tab === "general" ? "buy" : tab} onOfferCount={setOfferCount} onOpenOffers={()=>setTab("offer")}
          onSettled={onStockChanged} /></div>}

        {!historyOnly && <a href="/staff/transactions">查看交易紀錄與退款</a>}
        {historyOnly && <>
        <details className="space-y-2">
          <summary className="font-semibold">會員商品購買紀錄</summary>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(() => readHistory(member.id, 0))}>更新紀錄</Button>
          {receipts?.length === 0 && <p className="text-sm text-secondary-text">查無商品購買紀錄。</p>}
          {receipts?.map(receipt => <article key={receipt.id} className="space-y-1 rounded-xl border border-border p-3 text-sm">
            <p>{receipt.transaction_number} · {receipt.packageRefundStage === "refunded" ? "已退款" :
              (receipt.paidBagReview === "review" || receipt.activityPackageReview === "review" || receipt.packageRefundStage === "review" || receipt.retailBagRefundStage === "review") ? "退款審查中" :
              (receipt.packageRefundStage === "reserved" || receipt.retailBagRefundStage === "reserved") ? "待登錄退款" :
              receipt.status === "VOIDED" ? "已作廢" : "已結帳"}</p>
            <time dateTime={receipt.completed_at}>{new Date(receipt.completed_at).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })}</time>
            {receipt.transaction_items.map(line => <p key={line.id}>{line.name_snapshot} × {line.quantity} · {formatTwd(line.line_total_minor)}</p>)}
            {receipt.topUpBagReceipt && receipt.status==="COMPLETED" && <p className="break-all">
              儲值福袋退款請在同分店的儲值視窗查詢原交易。收據 ID：{receipt.id}
            </p>}
            {canRefund && !receipt.topUpBagReceipt && (receipt.paidBagReview === "available" || receipt.activityPackageReview === "available" || receipt.standalone || receipt.retailBagRefundStage === null || (receipt.retailBagRefundStage === "reserved" && receipt.canRecordPackageRefund) || receipt.packageRefundStage === null || (receipt.packageRefundStage === "reserved" && receipt.canRecordPackageRefund)) && receipt.status === "COMPLETED" &&
              <Button type="button" variant="secondary" disabled={busy || Boolean(pending)} onClick={() => {
                setRefund(receipt); setReason(receipt.packageRefundReason ?? "");
              }}>{receipt.paidBagReview === "available" || receipt.activityPackageReview === "available" ? "提交權益退款審查" : receipt.retailBagRefundStage === null ? "檢查福袋退款資格" : receipt.packageRefundStage === null ? "檢查套票退款資格" : "登錄整筆退款"}</Button>}
            {receipt.packageRefundStage === "reserved" && !receipt.canRecordPackageRefund && <p>由原登記主管處理。</p>}
            {(receipt.packageRefundStage === "review" || receipt.activityPackageReview === "review") && <p>主管個案審查 · {receipt.packageRefundReason}</p>}
          </article>)}
          {(page > 0 || more) && <div className="flex gap-2">
            <Button type="button" variant="secondary" disabled={busy || page === 0} onClick={() => void run(() => readHistory(member.id, page - 1))}>上一頁</Button>
            <Button type="button" variant="secondary" disabled={busy || !more} onClick={() => void run(() => readHistory(member.id, page + 1))}>下一頁</Button>
          </div>}
        </details>
        {refund && <form onSubmit={reverse} className="space-y-2 rounded-xl border border-border p-3 text-sm">
          {refund.paidBagReview === "available" ? <p>提交後會暫停此筆福袋抽獎及優惠，等待主管核對原交易。</p> : refund.activityPackageReview === "available" ? <p>提交後會暫停此套票扣堂，等待主管查核原交易及使用紀錄。</p> : refund.retailBagRefundStage === null ? <p>先檢查福袋使用狀態。符合全額退款資格時，系統會暫停此筆抽獎。</p> : refund.packageRefundStage === null
            ? <p>先檢查 {refund.transaction_number} 的使用紀錄。符合全額退款資格時，系統會暫停扣堂。</p>
            : <p>請確認 {refund.transaction_number} 已依原收款方式退回 {formatTwd(refund.total_minor)}，再登錄{refund.packageRefundStage === "reserved" ? "撤銷套票" : "回補"}。</p>}
          <label className="block">退款原因<input required className={field} maxLength={500} value={reason}
            onChange={event => setReason(event.target.value)}/></label>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || !reason.trim()}>{refund.paidBagReview === "available" || refund.activityPackageReview === "available" ? "確認進入退款審查" : refund.retailBagRefundStage === null || refund.packageRefundStage === null ? "檢查並保留退款" : refund.packageRefundStage === "reserved" ? "確認已退款並撤銷套票" : "確認已退款並回補"}</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setRefund(null)}>返回</Button>
          </div>
        </form>}
        </>}
      </>}
      {notice && <p role="status" className="text-sm text-secondary-text">{notice}</p>}
      {drawRetry && <div className="space-y-2"><p role="alert" className="text-sm font-medium text-[#74243a]">{drawRetry.message}</p>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(async () => {
          const result = await request<{draws?:{ticketName:string}[];drawError?:string}>({organizationId},
            {action:"retryDesignatedDraw",transactionId:drawRetry.transactionId});
          if (result.drawError) { setDrawRetry({...drawRetry,message:result.drawError}); return; }
          setDrawRetry(null);
          setNotice(`抽中：${(result.draws??[]).map((d)=>d.ticketName).join("、")}。已進會員票券包。`);
        })}>重試抽獎（不再付款）</Button></div>}
      {error && <p role="alert" className="text-sm text-text">{error}</p>}
    </details>
  </Card>;
}



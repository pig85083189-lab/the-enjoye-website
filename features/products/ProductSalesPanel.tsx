"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { formatTwd } from "@/lib/commerce/money";
import type { Product } from "@/lib/products/domain";

const path = "/api/staff/products/receipts";
const field = "min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm";
const methods = { CASH: "現金", CARD: "刷卡", TRANSFER: "轉帳", OTHER: "其他" };
type Member = { id: string; name: string; phoneHint: string; lineStatus: string };
const memberLabel = (m: Member) => `${m.name} · ${m.phoneHint ? "手機末碼 "+m.phoneHint : "未留電話"} · ${m.lineStatus === "verified" ? "LINE 已驗證" : m.lineStatus === "unverified" ? "LINE 未驗證" : "LINE 待確認"} · ${m.id.slice(-6)}`;
type Receipt = {
  id: string; transaction_number: string; status: string; completed_at: string;
  total_minor: number; standalone: boolean;
  packageRefundStage?: "reserved" | "review" | "refunded" | null;
  packageRefundReason?: string | null;
  canRecordPackageRefund?: boolean;
  retailBagRefundStage?: "reserved" | "review" | null;
  transaction_items: { id: string; name_snapshot: string; quantity: number; line_total_minor: number }[];
};
type Sale = {
  action: "settle"; requestId: string; customerId: string; locationId: string;
  paymentConfirmed: true; method: keyof typeof methods; amountMinor: number;
  items: { productId: string; quantity: number }[];
};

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
  organizationId, locationId, products, canRefund, onStockChanged,
}: {
  organizationId: string; locationId: string; products: readonly Product[];
  canRefund: boolean; onStockChanged: () => void;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Member[]>([]);
  const [member, setMember] = useState<Member | null>(null);
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [selection, setSelection] = useState("");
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

  const active = products.filter(product => product.isActive && product.currency === "TWD");
  const lines = Object.entries(cart).map(([id, quantity]) => ({
    id, quantity, product: active.find(product => product.id === id),
  }));
  const total = lines.reduce((sum, line) => sum + (line.product?.priceMinor ?? 0) * line.quantity, 0);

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
    setMember(customer);
    setReceipts(null);
    setMore(false);
    setConfirmed(false);
    setRefund(null);
    setNotice("");
    void run(() => readHistory(customer.id, 0));
  }

  function pay(event: FormEvent) {
    event.preventDefault();
    if (!member || !locationId || running.current) return;
    let attempt = pending;
    if (!attempt) {
      if (!confirmed || !lines.length || lines.some(line => !line.product)) return;
      attempt = {
        action: "settle", requestId: crypto.randomUUID(), customerId: member.id, locationId,
        paymentConfirmed: true, method, amountMinor: total,
        items: lines.map(line => ({ productId: line.id, quantity: line.quantity })),
      };
    }
    const sale = attempt;
    setPending(sale);
    void run(async () => {
      try {
        await request({ organizationId }, sale);
      } catch (cause) {
        if (cause instanceof ReceiptRequestError && cause.rolledBack) {
          setPending(null);
          setConfirmed(false);
          onStockChanged();
        }
        throw cause;
      }
      setPending(null);
      setCart({});
      setSelection("");
      setConfirmed(false);
      setNotice("商品結帳已完成。");
      onStockChanged();
      await readHistory(sale.customerId, 0);
    });
  }

  function reverse(event: FormEvent) {
    event.preventDefault();
    if (!refund || !member || !reason.trim()) return;
    void run(async () => {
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
    <details className="space-y-4">
      <summary className="cursor-pointer font-semibold text-text">商品結帳與會員購買紀錄</summary>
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
        <div className="text-sm font-medium">目前會員 {memberLabel(member)}</div>
        <form onSubmit={pay} className="space-y-3 rounded-xl border border-border p-3">
          <h3 className="font-semibold">商品單獨結帳</h3>
          <fieldset disabled={busy || Boolean(pending)} className="space-y-2">
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-40 flex-1 text-sm">選擇商品
                <select className={field} value={selection} onChange={event => setSelection(event.target.value)}>
                  <option value="">請選擇</option>
                  {active.map(product => <option key={product.id} value={product.id}>{product.name} · {formatTwd(product.priceMinor)}</option>)}
                </select>
              </label>
              <Button type="button" disabled={!selection || Object.keys(cart).length >= 30} onClick={() => {
                setCart(previous => ({ ...previous, [selection]: Math.min((previous[selection] ?? 0) + 1, 999) }));
                setConfirmed(false);
              }}>加入商品</Button>
            </div>
            {lines.map(line => <div key={line.id} className="flex items-center justify-between gap-2 text-sm">
              <span>{line.product?.name ?? "商品已無法販售"}</span>
              <label>數量 <input type="number" min={1} max={999} required value={line.quantity}
                className="w-20 rounded-lg border border-border px-2 py-1"
                onChange={event => {
                  setCart(previous => ({ ...previous, [line.id]: Number(event.target.value) }));
                  setConfirmed(false);
                }}/></label>
              <Button type="button" variant="secondary" onClick={() => {
                setCart(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== line.id)));
                setConfirmed(false);
              }}>移除</Button>
            </div>)}
            <label className="block text-sm">收款方式
              <select className={field} value={method} onChange={event => {
                setMethod(event.target.value as keyof typeof methods);
                setConfirmed(false);
              }}>
                {Object.entries(methods).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/>
              已確認會員 {memberLabel(member)}，實收 {formatTwd(total)}
            </label>
          </fieldset>
          <Button type="submit" disabled={busy || !locationId || (!pending && (!confirmed || !lines.length))}>
            {pending && !busy ? "用原交易編號重試" : "完成商品結帳"}
          </Button>
        </form>
        <section className="space-y-2">
          <h3 className="font-semibold">會員商品購買紀錄</h3>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(() => readHistory(member.id, 0))}>更新紀錄</Button>
          {receipts?.length === 0 && <p className="text-sm text-secondary-text">查無商品購買紀錄。</p>}
          {receipts?.map(receipt => <article key={receipt.id} className="space-y-1 rounded-xl border border-border p-3 text-sm">
            <p>{receipt.transaction_number} · {receipt.packageRefundStage === "refunded" ? "已退款" :
              (receipt.packageRefundStage === "review" || receipt.retailBagRefundStage === "review") ? "退款審查中" :
              (receipt.packageRefundStage === "reserved" || receipt.retailBagRefundStage === "reserved") ? "待登錄退款" :
              receipt.status === "VOIDED" ? "已作廢" : "已結帳"}</p>
            <time dateTime={receipt.completed_at}>{new Date(receipt.completed_at).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })}</time>
            {receipt.transaction_items.map(line => <p key={line.id}>{line.name_snapshot} × {line.quantity} · {formatTwd(line.line_total_minor)}</p>)}
            {canRefund && (receipt.standalone || receipt.retailBagRefundStage === null || (receipt.retailBagRefundStage === "reserved" && receipt.canRecordPackageRefund) || receipt.packageRefundStage === null || (receipt.packageRefundStage === "reserved" && receipt.canRecordPackageRefund)) && receipt.status === "COMPLETED" &&
              <Button type="button" variant="secondary" disabled={busy || Boolean(pending)} onClick={() => {
                setRefund(receipt); setReason(receipt.packageRefundReason ?? "");
              }}>{receipt.retailBagRefundStage === null ? "檢查福袋退款資格" : receipt.packageRefundStage === null ? "檢查套票退款資格" : "登錄整筆退款"}</Button>}
            {receipt.packageRefundStage === "reserved" && !receipt.canRecordPackageRefund && <p>由原登記主管處理。</p>}
            {receipt.packageRefundStage === "review" && <p>主管個案審查 · {receipt.packageRefundReason}</p>}
          </article>)}
          {(page > 0 || more) && <div className="flex gap-2">
            <Button type="button" variant="secondary" disabled={busy || page === 0} onClick={() => void run(() => readHistory(member.id, page - 1))}>上一頁</Button>
            <Button type="button" variant="secondary" disabled={busy || !more} onClick={() => void run(() => readHistory(member.id, page + 1))}>下一頁</Button>
          </div>}
        </section>
        {refund && <form onSubmit={reverse} className="space-y-2 rounded-xl border border-border p-3 text-sm">
          {refund.retailBagRefundStage === null ? <p>先檢查福袋使用狀態。符合全額退款資格時，系統會暫停此筆抽獎。</p> : refund.packageRefundStage === null
            ? <p>先檢查 {refund.transaction_number} 的使用紀錄。符合全額退款資格時，系統會暫停扣堂。</p>
            : <p>請確認 {refund.transaction_number} 已依原收款方式退回 {formatTwd(refund.total_minor)}，再登錄{refund.packageRefundStage === "reserved" ? "撤銷套票" : "回補"}。</p>}
          <label className="block">退款原因<input required className={field} maxLength={500} value={reason}
            onChange={event => setReason(event.target.value)}/></label>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || !reason.trim()}>{refund.retailBagRefundStage === null || refund.packageRefundStage === null ? "檢查並保留退款" : refund.packageRefundStage === "reserved" ? "確認已退款並撤銷套票" : "確認已退款並回補"}</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setRefund(null)}>返回</Button>
          </div>
        </form>}
      </>}
      {notice && <p role="status" className="text-sm text-secondary-text">{notice}</p>}
      {error && <p role="alert" className="text-sm text-text">{error}</p>}
    </details>
  </Card>;
}

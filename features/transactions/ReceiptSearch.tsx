"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { formatTwd } from "@/lib/commerce/money";

type Receipt = {
  id: string;
  transaction_number: string;
  completed_at: string;
  status: string;
  total_minor: number;
  source?: "booking" | "finance" | "wallet" | "package";
  event?: "wallet" | "package";
  eventType?: string;
  delta?: number;
  originalReceipt?: string | null;
  managementKey?: string;
  bookingWalletOrigin?: string;
  bookingWalletPending?: boolean;
  member: { full_name: string | null } | null;
  lines?: { name_snapshot: string; quantity: number; line_total_minor: number }[];
  payments?: { method: string; amount_minor: number }[];
};
type Refund = {source:string;status:string;amount:number|null;recordedAt:string|null;bagOrdinal:number|null};
type Result = { refunds?: Refund[]; refundUnavailable?: boolean; nextCursor?: string | null; evidenceUnavailable?: boolean; receipts: Receipt[]; more: boolean; locations: { id: string; app_id: string | null; name: string }[] };
const tenderLabels: Record<string, string> = {CASH:"現金", CARD:"信用卡", TRANSFER:"轉帳", STORED_VALUE:"儲值金扣款", OTHER:"其他"};
function eventLabel(row:Receipt) {
  if (row.event==="package") return (row.eventType==="REDEMPTION" ? "套票扣堂" : "套票堂數沖銷")+" · "+(row.delta ?? 0)+" 堂";
  const label=row.eventType==="PAYMENT" ? "儲值金扣款" : row.eventType==="REVERSAL" ? "儲值金沖銷" : "儲值金入帳";
  return label+" · "+formatTwd(row.delta ?? 0);
}
const refundSources:Record<string,string>={oil:"精油福袋",course:"課程福袋",package:"套票",top_up:"儲值福袋"};
const refundStatuses:Record<string,string>={pending:"待審查",review:"待審查",approved:"等待退款",reserved:"退款處理中",completed:"已退款",refunded:"已退款",recorded:"已記錄退款",rejected:"不核准",exception:"待核對"};
const inputClass = "min-w-0 rounded border border-border bg-surface p-2";

export function ReceiptSearch() {
  const { organization, membership } = useOrganization();
  return <ScopedReceiptSearch key={organization.id + ":" + (membership?.locationIds ?? []).join(",")} organizationId={organization.id} />;
}

function ScopedReceiptSearch({ organizationId }: { organizationId: string }) {
  const [query, setQuery] = useState("source=all&page=1");
  const [detail, setDetail] = useState<{id:string;source?:string}|null>(null);
  const [cursors, setCursors] = useState<string[]>([""]);
  const [view, setView] = useState<{ key: string; result?: Result; error?: string }>();
  const [locations, setLocations] = useState<Result["locations"]>([]);
  const key = query + "&detail=" + (detail?.id ?? "") + "&detailSource=" + (detail?.source ?? "");
  const current = view?.key === key ? view : undefined;
  const params = new URLSearchParams(query);
  const page = Number(params.get("page"));
  useEffect(() => {
    const controller = new AbortController();
    const screen = new URLSearchParams(query);
    screen.set("organizationId", organizationId);
    screen.set("view", "receipts");
    if (detail) {
      screen.set("detail", detail.id);
      if (detail.source) screen.set("detailSource",detail.source);
    }
    fetch("/api/staff/transactions?" + screen, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(response.status === 403 ? "沒有查閱收據的權限。" : "收據讀取失敗，請重新搜尋。");
        return await response.json() as Result;
      }).then(result => {
        if (controller.signal.aborted) return;
        setView({ key, result });
        setLocations(result.locations);
      }).catch(error => {
        if (!controller.signal.aborted) setView({ key, error: error.message });
      });
    return () => controller.abort();
  }, [organizationId, query, detail, key]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = new URLSearchParams();
    for (const [name, value] of new FormData(event.currentTarget)) {
      if (typeof value === "string" && value) next.set(name, value);
    }
    next.set("page", "1");
    setDetail(null);
    setCursors([""]);
    setQuery(next.toString());
  }
  function go(nextPage: number) {
    const next = new URLSearchParams(query);
    next.set("page", String(nextPage));
    if (params.get("source")==="all") {
      const cursor = nextPage > page ? current?.result?.nextCursor : cursors[nextPage-1];
      if (cursor == null) return;
      if (cursor) next.set("cursor",cursor);
      else next.delete("cursor");
      if (nextPage > page) setCursors(previous=>[...previous.slice(0,page),cursor]);
    }
    setDetail(null);
    setQuery(next.toString());
  }

  return <section className="min-w-0 space-y-3 rounded-xl border border-border bg-surface p-4" aria-label="正式收據搜尋">
    <h2 className="font-semibold">正式收據搜尋</h2>
    <form onSubmit={submit} className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <label className="grid min-w-0 gap-1">資料來源<select className={inputClass} name="source" defaultValue="all"><option value="all">全部收據</option><option value="booking">Booking</option><option value="finance">Finance</option></select></label>
      <label className="grid min-w-0 gap-1">會員姓名或電話<input className={inputClass} name="member" maxLength={60} /></label>
      <label className="grid min-w-0 gap-1">收據編號<input className={inputClass} name="receipt" maxLength={80} /></label>
      <label className="grid min-w-0 gap-1">門市<select className={inputClass} name="location"><option value="">授權門市</option>{locations.filter(l=>l.app_id).map(l=><option key={l.id} value={l.app_id!}>{l.name}</option>)}</select></label>
      <label className="grid min-w-0 gap-1">起始日<input className={inputClass} name="from" type="date" /></label>
      <label className="grid min-w-0 gap-1">結束日<input className={inputClass} name="to" type="date" /></label>
      <label className="grid min-w-0 gap-1">付款方式<select className={inputClass} name="method"><option value="">全部</option>{Object.entries(tenderLabels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label className="grid min-w-0 gap-1">分類<select className={inputClass} name="type"><option value="">全部</option><option value="SERVICE">課程</option><option value="PRODUCT">商品</option><option value="PACKAGE_PURCHASE">套票</option><option value="STORED_VALUE_TOP_UP">儲值</option><option value="CUSTOM">其他</option><option value="WALLET_EVENT">儲值異動</option><option value="PACKAGE_EVENT">套票堂數異動</option></select></label>
      <label className="grid min-w-0 gap-1">狀態<select className={inputClass} name="status"><option value="">全部</option><option value="COMPLETED">已完成</option><option value="VOIDED">已作廢</option></select></label>
      <button className={inputClass} type="submit">搜尋收據</button>
    </form>
    {params.get("source")==="finance" && <p>Finance 原始收據包含財務入帳證據。跨庫核對成功的儲值金扣款會標示原交易。</p>}
    {current?.result?.evidenceUnavailable && <p role="status">跨庫證據暫時無法核對。仍可查看原始收據。</p>}
    {!current && <p role="status">載入收據…</p>}
    {current?.error && <p role="alert">{current.error}</p>}
    {current?.result?.receipts.length === 0 && <p>{detail ? "無法查閱此收據。" : current.result.more ? "本頁的付款證據已對應原交易，可繼續下一頁。" : "沒有符合條件的收據。"}</p>}
    {current?.result?.receipts.map(row => <article key={(row.source??"")+row.id} className="min-w-0 break-words rounded border border-border p-3">
      <p>{row.member?.full_name || "會員"} · {new Date(row.completed_at).toLocaleDateString("zh-TW", {timeZone:"Asia/Taipei"})}</p>
      {row.event ? <p>{eventLabel(row)}</p> : <p>{row.status === "VOIDED" ? "已作廢" : row.status === "COMPLETED" ? "已完成" : row.status} · 收據金額 {formatTwd(row.total_minor)}</p>}
      {row.bookingWalletOrigin && <p>儲值金扣款證據 · <Link href={"/staff/transactions?id="+encodeURIComponent(row.bookingWalletOrigin)}>查看 Booking 原交易</Link></p>}
      {row.bookingWalletPending && <p>儲值金扣款證據 · 待核對原交易</p>}
      {!detail ? <button type="button" className="underline" onClick={()=>setDetail({id:row.id,source:row.source})}>查看明細</button> : <>
        {row.event ? <p>{row.originalReceipt ? "原收據 "+row.originalReceipt : "沒有可查閱的關聯收據。"}</p> : <p>收據編號 {row.transaction_number}</p>}
        {row.lines?.map((line,i)=><p key={i}>{line.name_snapshot} × {line.quantity} · {formatTwd(line.line_total_minor)}</p>)}
        {row.payments?.map((payment,i)=><p key={i}>{tenderLabels[payment.method] ?? payment.method} · {formatTwd(payment.amount_minor)}</p>)}
        {row.managementKey && <Link href={"/staff/transactions?id="+encodeURIComponent(row.managementKey)}>開啟原交易管理</Link>}
        {current?.result?.refundUnavailable && <p role="status">暫時無法查閱退款狀態。</p>}
        {current?.result?.refunds?.map((refund,i)=><p key={i}>
          {refundSources[refund.source] ?? "退款"} · {refundStatuses[refund.status] ?? refund.status}
          {refund.bagOrdinal!==null && " · 第 "+refund.bagOrdinal+" 袋"}
          {refund.amount!==null && " · "+formatTwd(refund.amount)}
          {refund.recordedAt && " · "+new Date(refund.recordedAt).toLocaleDateString("zh-TW",{timeZone:"Asia/Taipei"})}
        </p>)}
      </>}
    </article>)}
    {detail ? <button type="button" className={inputClass} onClick={()=>setDetail(null)}>返回收據清單</button> :
      <nav className="flex flex-wrap gap-2" aria-label="收據分頁">
        {page > 1 && <button type="button" className={inputClass} onClick={()=>go(page-1)}>上一頁</button>}
        {current?.result?.more && <button type="button" className={inputClass} onClick={()=>go(page+1)}>下一頁</button>}
      </nav>}
  </section>;
}




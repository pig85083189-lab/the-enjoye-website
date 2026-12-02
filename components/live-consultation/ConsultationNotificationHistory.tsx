"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { notificationReasons, notificationStatuses } from "@/lib/live-consultation/notification-status";

type Notification = {
  id: string;
  member_label: string;
  status: keyof typeof notificationStatuses;
  created_at: string;
  sent_at: string | null;
  last_processed_at: string | null;
  retry_count: number;
  failure_reason: string | null;
  can_requeue: boolean;
};
const api = "/api/staff/live-consultations/notifications";
const formatDate = (date: string | null) => date
  ? new Intl.DateTimeFormat("zh-TW", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Taipei" }).format(new Date(date))
  : "—";
const field = "w-full rounded-xl border border-border bg-background px-3 py-2 text-sm";
const button = "rounded-xl border border-border bg-surface px-3 py-2 text-sm disabled:opacity-50";

export default function ConsultationNotificationHistory() {
  const [filters, setFilters] = useState("");
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<string | null>(null);
  const [rows, setRows] = useState<Notification[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [detail, setDetail] = useState<Notification | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const params = selection ? new URLSearchParams({ id: selection }) : new URLSearchParams(filters);
    if (!selection) params.set("page", String(page));
    setLoading(true);
    setError("");
    fetch(api + "?" + params, { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw Error();
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (selection) setDetail(data.rows[0] ?? null);
        else { setRows(data.rows); setHasMore(data.hasMore); }
      })
      .catch(() => { if (!controller.signal.aborted) setError("無法讀取通知紀錄，請重新整理。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, page, selection, revision]);

  async function requeue(id: string) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(api + "?" + new URLSearchParams({ id }), { method: "POST" });
      if (!response.ok) {
        setError(response.status === 409 ? "已超過安全重試條件，通知維持原狀。" : "無法重新處理，請稍後再試。");
        return;
      }
      setRevision(value => value + 1);
    } catch {
      setError("無法確認操作結果，請重新整理後再查看狀態。");
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-5 text-text">
    <Link href="/staff/live-consultations" className="text-sm text-primary">返回即時美容諮詢</Link>
    <div className="flex items-center justify-between">
      <h1 className="text-2xl font-semibold">諮詢通知紀錄</h1>
      <button type="button" className={button} onClick={() => setRevision(value => value + 1)}>重新整理</button>
    </div>
    {!selection && <form className="grid items-end gap-3 rounded-2xl border border-border bg-surface p-4 sm:grid-cols-2 lg:grid-cols-5"
      onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const params = new URLSearchParams();
        for (const key of ["start", "end", "status", "q"]) {
          const value = String(form.get(key) ?? "").trim();
          if (value) params.set(key, value);
        }
        setPage(0);
        setFilters(params.toString());
        setRevision(value => value + 1);
      }}>
      <label className="space-y-1 text-sm">開始日期<input type="date" name="start" className={field}/></label>
      <label className="space-y-1 text-sm">結束日期<input type="date" name="end" className={field}/></label>
      <label className="space-y-1 text-sm">狀態<select name="status" className={field}>
        <option value="">全部</option>
        {Object.entries(notificationStatuses).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label className="space-y-1 text-sm">會員搜尋<input name="q" maxLength={100} className={field}/></label>
      <button className={button}>查詢</button>
    </form>}
    {error && <p role="alert" className="text-sm text-secondary-text">{error}</p>}
    {loading ? <p role="status">載入中…</p> : selection ? <>
      <button type="button" className={button} onClick={() => { setSelection(null); setDetail(null); }}>返回列表</button>
      {detail && <div className="space-y-4 rounded-2xl border border-border bg-surface p-5">
        <h2 className="font-semibold">{detail.member_label}</h2>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          {Object.entries({
            類型: "LINE 諮詢回覆",
            狀態: notificationStatuses[detail.status],
            建立時間: formatDate(detail.created_at),
            發送時間: formatDate(detail.sent_at),
            最後處理: formatDate(detail.last_processed_at),
            重試次數: detail.retry_count,
            原因: detail.failure_reason ? notificationReasons[detail.failure_reason] ?? "原因未記錄" : "—",
          }).map(([label,value]) => <div key={label}><dt className="text-secondary-text">{label}</dt><dd>{value}</dd></div>)}
        </dl>
        {detail.can_requeue && <button type="button" className={button} disabled={busy} onClick={() => void requeue(detail.id)}>重新處理一次</button>}
      </div>}
    </> : <>
      <div className="overflow-auto rounded-2xl border border-border bg-surface">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="bg-primary-light text-text"><tr>{["會員", "建立時間", "發送時間", "類型", "狀態", "重試", ""].map(label => <th key={label} className="px-4 py-3">{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.id} className="border-t border-border">
            <td className="px-4 py-3">{row.member_label}</td><td className="px-4 py-3">{formatDate(row.created_at)}</td>
            <td className="px-4 py-3">{formatDate(row.sent_at)}</td><td className="px-4 py-3">LINE 諮詢回覆</td>
            <td className="px-4 py-3">{notificationStatuses[row.status]}</td><td className="px-4 py-3">{row.retry_count}</td>
            <td className="px-4 py-3"><button type="button" className="text-primary underline" onClick={() => setSelection(row.id)}>詳細紀錄</button></td>
          </tr>)}</tbody>
        </table>
        {!rows.length && <p className="p-4 text-sm text-secondary-text">沒有符合條件的通知。</p>}
      </div>
      <div className="flex items-center gap-3 text-sm">
        <button type="button" className={button} disabled={page === 0} onClick={() => setPage(value => value - 1)}>上一頁</button>
        <span>第 {page + 1} 頁</span>
        <button type="button" className={button} disabled={!hasMore} onClick={() => setPage(value => value + 1)}>下一頁</button>
      </div>
    </>}
  </section>;
}

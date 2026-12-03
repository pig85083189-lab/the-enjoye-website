"use client";

import { useEffect, useState } from "react";

type Campaign = {
  id: string;
  title: string;
  actor: string;
  mode: "pilot" | "scheduled" | "immediate";
  status: "pending" | "running" | "completed" | "cancelled";
  created_at: string;
  scheduled_at: string;
  started_at: string | null;
  expected_count: number;
  inbox_count: number;
  no_device_count: number;
  accepted: number;
  failed: number;
  retry: number;
  uncertain: number;
};
const statuses = { pending: "待發送", running: "發送中", completed: "已處理", cancelled: "已取消" };
const modes = { pilot: "單一會員測試", scheduled: "排程", immediate: "立即發送" };
const api = "/api/staff/member-broadcast/campaigns";
const format = (value: string | null) => value ? new Date(value).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" }) : "—";

export default function MemberBroadcastHistory({ scheduled }: { scheduled: boolean }) {
  const [rows, setRows] = useState<Campaign[]>([]);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    const refresh = () => {
    if (inFlight || controller.signal.aborted || document.visibilityState !== "visible") return;
    inFlight = true;
    fetch(api + "?" + new URLSearchParams({ page: String(page), scheduled: scheduled ? "1" : "0" }), {
      cache: "no-store", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!controller.signal.aborted) { setRows(data.rows); setMore(data.hasMore); setError(""); }
    }).catch(() => {
      if (!controller.signal.aborted) setError("無法讀取發送紀錄，請稍後重試。");
    }).finally(() => { inFlight = false; if (!controller.signal.aborted) setLoading(false); });
    };
    refresh();
    const timer = setInterval(refresh, 3000);
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [page, revision, scheduled]);

  async function cancel(id: string) {
    if (busy || !window.confirm("確定取消這筆尚未執行的排程？")) return;
    setBusy(id);
    setError("");
    try {
      const response = await fetch(api + "?id=" + encodeURIComponent(id), { method: "DELETE" });
      if (!response.ok) {
        setError(response.status === 409 ? "排程已開始或已取消，請重新整理。" : "無法取消排程。");
        return;
      }
      setLoading(true);
      setRevision(value => value + 1);
    } catch { setError("取消狀態暫時無法確認，請重新整理。"); }
    finally { setBusy(""); }
  }

  return <div className="space-y-3 text-sm">
    <button type="button" onClick={() => { setError(""); setLoading(true); setRevision(v => v + 1); }} className="rounded-xl border p-2">重新整理</button>
    {error && <p role="alert">{error}</p>}
    {loading ? <p role="status">讀取中…</p> : rows.length === 0 ? <p>目前沒有紀錄。</p> : rows.map(row =>
      <article className="space-y-2 rounded-xl border border-[#e8ded8] p-4" key={row.id}>
        <h3 className="font-semibold">{row.title} · {statuses[row.status]}</h3>
        <p>{modes[row.mode]} · 建立 {format(row.created_at)} · 預計 {format(row.scheduled_at)} · 開始 {format(row.started_at)}</p>
        <p>預計 {row.expected_count} 位 · 站內寫入 {row.inbox_count} 位 · 無有效裝置 {row.no_device_count} 位</p>
        <p>推播服務接受 {row.accepted} 台 · 失敗 {row.failed} 台 · 待重試 {row.retry} 台 · 結果待確認 {row.uncertain} 台</p>
        <p className="break-all text-xs">活動 {row.id} · 操作人員 {row.actor}</p>
        {row.mode === "scheduled" && row.status === "pending" &&
          <button type="button" disabled={!!busy} onClick={() => void cancel(row.id)} className="rounded-xl border p-2">取消排程</button>}
      </article>)}
    <div className="flex gap-3">
      <button type="button" disabled={page === 0 || loading} onClick={() => { setError(""); setLoading(true); setPage(value => value - 1); }}>上一頁</button>
      <span>第 {page + 1} 頁</span>
      <button type="button" disabled={!more || loading} onClick={() => { setError(""); setLoading(true); setPage(value => value + 1); }}>下一頁</button>
    </div>
  </div>;
}

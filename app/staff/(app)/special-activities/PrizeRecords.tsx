"use client";
import { useRef, useState } from "react";

type Prize = {
  id: string; member_id: string; member_name: string | null; prize_name: string;
  status: "pending" | "redeemed" | "expired" | "review"; created_at: string; expires_at: string | null;
  award_type?: string; uses_allowed?: number; uses_used?: number;
  redeemed_at: string | null; redeemed_by: string | null; redemption_reason: string | null;
};
const statusLabels = { pending: "待核銷", redeemed: "已核銷", expired: "已過期", review: "異常待審" };
const route = "/api/staff/special-activities/prize-records";
const date = (at: string) => new Date(at).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" });

export default function PrizeRecords({ activity }: { activity: string }) {
  const [rows, setRows] = useState<Prize[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [member, setMember] = useState("");
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const lock = useRef(false);

  async function load(next: number) {
    const response = await fetch(route + "?" + new URLSearchParams({ activity, member: member.trim(), page: String(next) }), { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw Error(payload.error || "查詢失敗");
    setRows(payload.rows);
    setPage(next);
    setMore(payload.hasMore === true);
  }
  async function run(operation: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try { await operation(); }
    catch (e) { setMessage(e instanceof Error ? e.message : "操作暫時無法完成"); }
    finally { lock.current = false; setBusy(false); }
  }
  function redeem(prize: Prize) {
    if (lock.current || !window.confirm("確認此會員已領取「" + prize.prize_name + "」？")) return;
    const reason = window.prompt("請填寫核銷原因")?.trim();
    if (!reason || reason.length > 500 || !window.confirm("確定登記此筆人工核銷？")) return;
    void run(async () => {
      const key = "award-pickup:" + prize.id + ":" + prize.uses_used + ":" + encodeURIComponent(reason);
      const requestId = prize.award_type === "pickup" ? sessionStorage.getItem(key) ?? crypto.randomUUID() : undefined;
      if (requestId) sessionStorage.setItem(key, requestId);
      const response = await fetch(route, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: prize.id, reason, requestId, expectedUses: prize.uses_used }) });
      const payload = await response.json();
      if (!response.ok) throw Error(payload.error || "核銷失敗");
      if (requestId) sessionStorage.removeItem(key);
      setRows(items => items?.filter(item => item.id !== prize.id) ?? null);
      await load(page);
      setMessage("已登記核銷。");
    });
  }

  return <div className="space-y-3 border-t pt-3 text-sm">
    <h3 className="font-semibold">會員得獎及人工核銷</h3>
    <div className="flex flex-wrap gap-2">
      <input className="rounded-lg border p-2" aria-label="會員編號" placeholder="會員編號，可留空" value={member}
        disabled={busy} onChange={e => { setMember(e.target.value); setRows(null); }} />
      <button className="rounded-lg border px-3 py-2" type="button" disabled={busy} onClick={() => void run(() => load(0))}>查詢得獎紀錄</button>
    </div>
    {message && <p role="status">{message}</p>}
    {rows?.length === 0 && <p>目前沒有得獎紀錄。</p>}
    {rows?.map(prize => <article className="space-y-1 rounded-lg border p-3" key={prize.id}>
      <p className="font-semibold">{prize.prize_name} · {statusLabels[prize.status]}</p>
      <p>{prize.member_name || prize.member_id} · {date(prize.created_at)}</p>
      {prize.expires_at && <p>使用期限 {date(prize.expires_at)}</p>}
      {prize.redeemed_at && <p>核銷時間 {date(prize.redeemed_at)} · 操作人員 {prize.redeemed_by} · {prize.redemption_reason}</p>}
      {prize.uses_allowed !== undefined && <p>已使用 {prize.uses_used}／{prize.uses_allowed} 次</p>}
      {prize.status === "pending" && (!prize.award_type || prize.award_type === "pickup") && <button className="rounded-lg border px-3 py-2" type="button" disabled={busy} onClick={() => redeem(prize)}>登記人工核銷</button>}
    </article>)}
    {rows && <div className="flex gap-3">
      <button type="button" disabled={busy || page === 0} onClick={() => void run(() => load(page - 1))}>上一頁</button>
      <span>第 {page + 1} 頁</span>
      <button type="button" disabled={busy || !more} onClick={() => void run(() => load(page + 1))}>下一頁</button>
    </div>}
  </div>;
}

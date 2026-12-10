"use client";
import { useEffect, useState } from "react";

type Sale = { state: "closed" | "open" | "paused"; revision: string | null; releaseId?: string | null };
const endpoint = "/api/staff/special-activities/course-bag-sale";
const labels = { closed: "正式開賣", open: "暫停販售", paused: "恢復販售" };
const statuses = { closed: "尚未正式開賣", open: "販售中", paused: "已暫停販售" };

export default function CourseBagSaleControl({ onReview }: { onReview: () => void }) {
  const [sale, setSale] = useState<Sale>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function load() {
    try {
      const res = await fetch(endpoint, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      setSale(data);
    } catch { setNotice("無法讀取販售狀態。"); }
  }
  useEffect(() => { void load(); }, []);
  async function toggle() {
    if (!sale || busy || !window.confirm(`確認${labels[sale.state]}？`)) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ open: sale.state !== "open", revision: sale.revision }) });
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      setSale(data);
    } catch (e) {
      await load();
      setNotice(e instanceof Error ? e.message : "暫時無法確認販售狀態。");
    } finally { setBusy(false); }
  }
  return <>
    <p>版本核准 {sale ? sale.releaseId ? "已核准" : "待核准" : "讀取中"}</p>
    <p>正式販售 {sale ? statuses[sale.state] : "讀取中"}</p>
    {sale && !sale.releaseId && <p>開售前須先核准正式優惠版本。</p>}
    <button type="button" onClick={onReview} className="mr-2 min-h-11 underline">前往福袋優惠設定</button>
    <button type="button" disabled={!sale?.releaseId || busy} onClick={() => void toggle()}
      className="rounded-xl bg-[#886652] px-4 py-2 text-white disabled:opacity-50">{sale ? labels[sale.state] : "讀取販售狀態"}</button>
    {notice && <p role="status">{notice}</p>}
  </>;
}

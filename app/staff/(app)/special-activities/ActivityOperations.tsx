"use client";
import { useState, useEffect } from "react";
import PrizeRecords from "./PrizeRecords";
import QualificationRules from "./QualificationRules";

type Summary = {
  members: number; granted: number; used: number; auditedGrants: number;
  redeemed: number; awaitingRedemption: number;
  prizes: { id: string; name: string; remaining: number; drawn: number }[];
};

export default function ActivityOperations({ activities, mode = "all" }: { activities: { id: string; title: string }[]; mode?: "all" | "members" | "stats" | "rules" }) {
  const [activity, setActivity] = useState(activities.length === 1 ? activities[0].id : "");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [checkout,setCheckout]=useState<null|{granted:number;revoked:number;expired:number;review:number;
    recentReviews:{transaction_id:string;version:number;quantity:number;reason:string}[]}>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    setBusy(true);
    setError("");
    setSummary(null);
    setCheckout(null);
    try {
      const response = await fetch("/api/staff/special-activities/operations?activity=" + encodeURIComponent(activity), { cache: "no-store" });
      if (!response.ok) throw Error();
      const payload=await response.json();
      setSummary(payload.summary);
      setCheckout(payload.checkout??null);
    } catch {
      setError("活動統計暫時無法讀取。");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { if (activity && mode !== "members" && mode !== "rules") void load(); }, [activity, mode]);
  return <section className="space-y-3 rounded-2xl border p-4">
    <h2 className="font-semibold">{mode === "members" ? "會員中獎紀錄" : mode === "rules" ? "參加資格設定" : "活動營運統計"}</h2>
    <div className="flex flex-wrap gap-3">
      <select aria-label="統計活動" className="rounded-lg border p-2" value={activity} disabled={busy}
        onChange={e => { setActivity(e.target.value); setSummary(null); setCheckout(null); setError(""); }}>
        <option value="">選擇活動</option>
        {activities.map(a => <option value={a.id} key={a.id}>{a.title}</option>)}
      </select>
      {(mode === "all" || mode === "stats") && <button className="rounded-lg border px-3 py-2" type="button" disabled={!activity || busy} onClick={() => void load()}>更新統計</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {(mode === "all" || mode === "stats") && summary && <div className="space-y-2 text-sm">
      <p>{summary.members} 位領取資格 · 已核發 {summary.granted} 次 · 已使用 {summary.used} 次 · 剩餘 {summary.granted - summary.used} 次</p>
      <p>已核銷 {summary.redeemed} 份 · 待核銷 {summary.awaitingRedemption} 份 · 新制核發紀錄 {summary.auditedGrants} 筆</p>
      <ul>{summary.prizes.map(p => <li key={p.id}>{p.name} · 已抽中 {p.drawn} 份 · 剩餘 {p.remaining} 份</li>)}</ul>
    </div>}
    {(mode === "all" || mode === "rules") && activity && <QualificationRules key={activity} activity={activity} diagnostics={checkout && <section className="space-y-2 text-sm">
      <h3 className="font-semibold">結帳自動核發紀錄</h3>
      <p>有效 {checkout.granted} 筆 · 已撤回 {checkout.revoked} 筆 · 已過期 {checkout.expired} 筆 · 待審 {checkout.review} 筆</p>
      {checkout.recentReviews.length>0&&<ul className="space-y-1">{checkout.recentReviews.map(e=>
        <li key={e.transaction_id} className="break-all">{e.reason==="transaction_reversed"?"交易已撤回":"資格已到期"} · 版本 {e.version} · {e.quantity} 次 · 交易 {e.transaction_id}</li>
      )}</ul>}
    </section>} />}
    {(mode === "all" || mode === "members") && activity && <PrizeRecords key={activity} activity={activity} />}
  </section>;
}

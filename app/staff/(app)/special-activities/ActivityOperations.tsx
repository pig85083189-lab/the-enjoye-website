"use client";
import { useState } from "react";
import PrizeRecords from "./PrizeRecords";
import QualificationRules from "./QualificationRules";

type Summary = {
  members: number; granted: number; used: number; auditedGrants: number;
  redeemed: number; awaitingRedemption: number;
  prizes: { id: string; name: string; remaining: number; drawn: number }[];
};

export default function ActivityOperations({ activities }: { activities: { id: string; title: string }[] }) {
  const [activity, setActivity] = useState("");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    setBusy(true);
    setError("");
    setSummary(null);
    try {
      const response = await fetch("/api/staff/special-activities/operations?activity=" + encodeURIComponent(activity), { cache: "no-store" });
      if (!response.ok) throw Error();
      setSummary((await response.json()).summary);
    } catch {
      setError("活動統計暫時無法讀取。");
    } finally {
      setBusy(false);
    }
  }
  return <section className="space-y-3 rounded-2xl border p-4">
    <h2 className="font-semibold">活動營運統計</h2>
    <div className="flex flex-wrap gap-3">
      <select aria-label="統計活動" className="rounded-lg border p-2" value={activity} disabled={busy}
        onChange={e => { setActivity(e.target.value); setSummary(null); setError(""); }}>
        <option value="">選擇活動</option>
        {activities.map(a => <option value={a.id} key={a.id}>{a.title}</option>)}
      </select>
      <button className="rounded-lg border px-3 py-2" type="button" disabled={!activity || busy} onClick={() => void load()}>查詢統計</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {summary && <div className="space-y-2 text-sm">
      <p>{summary.members} 位領取資格 · 已核發 {summary.granted} 次 · 已使用 {summary.used} 次 · 剩餘 {summary.granted - summary.used} 次</p>
      <p>已核銷 {summary.redeemed} 份 · 待核銷 {summary.awaitingRedemption} 份 · 新制核發紀錄 {summary.auditedGrants} 筆</p>
      <ul>{summary.prizes.map(p => <li key={p.id}>{p.name} · 已抽中 {p.drawn} 份 · 剩餘 {p.remaining} 份</li>)}</ul>
    </div>}
    {activity && <QualificationRules key={activity} activity={activity} />}
    {activity && <PrizeRecords key={activity} activity={activity} />}
  </section>;
}

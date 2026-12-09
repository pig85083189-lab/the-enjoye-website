"use client";
import { useState, useEffect } from "react";
import PrizeRecords from "./PrizeRecords";
import QualificationRules from "./QualificationRules";

type Summary = {
  members: number; granted: number; used: number; auditedGrants: number;
  redeemed: number; awaitingRedemption: number;
  prizes: { id: string; name: string; remaining: number; drawn: number }[];
};

export default function ActivityOperations({ activities, mode = "all", onRulesChanged }: { activities: { id: string; title: string }[]; mode?: "all" | "members" | "stats" | "rules"; onRulesChanged?: () => Promise<void> }) {
  const [activity, setActivity] = useState(activities.length === 1 ? activities[0].id : "");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [history,setHistory]=useState<{request_id:string;created_at:string;quantity:number;member_name:string|null;
    member_id:string;transaction_id:string|null;state:string;source:string}[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    setBusy(true);
    setError("");
    setSummary(null);
    setHistory([]);
    try {
      const response = await fetch("/api/staff/special-activities/operations?activity=" + encodeURIComponent(activity), { cache: "no-store" });
      if (!response.ok) throw Error();
      const payload=await response.json();
      setSummary(payload.summary);
      setHistory(payload.history??[]);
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
        onChange={e => { setActivity(e.target.value); setSummary(null); setHistory([]); setError(""); }}>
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
    {(mode==="all"||mode==="stats")&&summary&&<section className="space-y-2 border-t border-[#ebdbb8] pt-3 text-sm">
      <h3 className="font-semibold text-[#81152f]">最近核發紀錄</h3>
      {history.length===0&&<p>尚無核發紀錄。</p>}
      {history.map(row=><dl key={row.request_id} className="grid gap-1 break-words rounded-lg border border-[#ebdbb8] bg-[#faf5ed] p-3 sm:grid-cols-2">
        <div><dt className="font-medium">會員</dt><dd>{row.member_name||row.member_id}</dd></div>
        <div><dt className="font-medium">核發時間</dt><dd>{new Date(row.created_at).toLocaleString("zh-TW",{timeZone:"Asia/Taipei"})}</dd></div>
        <div><dt className="font-medium">來源與次數</dt><dd>{row.source==="checkout"?"消費自動核發":row.source==="all_members"?"有效會員":"員工手動"} · {row.quantity} 次</dd></div>
        <div><dt className="font-medium">狀態</dt><dd>{{granted:"已核發",revoked:"已撤銷",review:"待人工審查",expired:"已到期"}[row.state]||row.state}</dd></div>
        {row.transaction_id&&<div className="sm:col-span-2"><dt className="font-medium">交易編號</dt><dd className="break-all">{row.transaction_id}</dd></div>}
      </dl>)}
    </section>}
    {(mode === "all" || mode === "rules") && activity && <QualificationRules key={activity} activity={activity} onChanged={onRulesChanged}/>}
    {(mode === "all" || mode === "members") && activity && <PrizeRecords key={activity} activity={activity} />}
  </section>;
}

"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type Package = { id: string; sessions: number; remaining: number; amount: number };
type State = { unitPrice: number; limit: number; purchased: number; remainingQuota: number; remainingSessions: number; packages: Package[] };
type Intent = { requestId: string; kind: "buy" | "use"; sessions: number; packageId: string | null };

const endpoint = "/api/staff/special-activities/package-acceptance";
const pendingKey = "course-bag-package-stage2-pending";
const money = (amount: number) => "NT$" + amount.toLocaleString("zh-TW");
const buttonStyle = "rounded-lg border px-3 py-2 disabled:opacity-50";

export default function PackageAcceptance() {
  const [state, setState] = useState<State>();
  const [pending, setPending] = useState<Intent | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  async function load() {
    try {
      const result = await fetch(endpoint, { cache: "no-store" });
      const body = await result.json();
      if (result.ok) setState(body);
      else setNotice(body.error);
    } catch { setNotice("讀取失敗，請重新整理。"); }
  }

  useEffect(() => {
    try {
      const stored = localStorage.getItem(pendingKey);
      if (stored) setPending(JSON.parse(stored));
    } catch {}
    void load();
  }, []);

  async function submit(intent: Intent) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setNotice("");
    try {
      localStorage.setItem(pendingKey, JSON.stringify(intent));
      setPending(intent);
      const result = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(intent),
      });
      const body = await result.json();
      if (result.ok || body.rejected === true) {
        localStorage.removeItem(pendingKey);
        setPending(null);
        await load();
      }
      setNotice(result.ok
        ? body.replayed ? "已找回原測試交易，沒有重複入帳或扣堂。" : "測試交易已完成。"
        : body.error);
    } catch {
      setNotice("暫時無法確認結果；請以原編號重送或重新整理後重試。");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function start(kind: Intent["kind"], sessions: number, packageId: string | null) {
    if (pending || !state) return;
    void submit({ requestId: crypto.randomUUID(), kind, sessions, packageId });
  }

  return (
    <section className="space-y-4 rounded-xl border p-4">
      <Link href="/staff/special-activities">‹ 返回特殊活動</Link>
      <h1 className="text-xl font-semibold">福袋套票第二階段受控驗收</h1>
      <p>指定測試會員：杜宜欣。所有操作均為模擬交易。</p>
      {notice && <p role="status">{notice}</p>}
      {pending && <button className={buttonStyle} disabled={busy} onClick={() => void submit(pending)}>原編號重送 {pending.requestId}</button>}
      {state && <>
        <p>每堂 {money(state.unitPrice)} · 上限 {state.limit} 堂</p>
        <p>已購買 {state.purchased} 堂 · 剩餘購買額度 {state.remainingQuota} 堂 · 測試套票餘 {state.remainingSessions} 堂</p>
        <div className="flex flex-wrap gap-2">
          {[5, 8, 7, 1].map(sessions => <button key={sessions} className={buttonStyle}
            disabled={busy || !!pending} onClick={() => start("buy", sessions, null)}>
            模擬購買 {sessions} 堂 · {money(state.unitPrice * sessions)}
          </button>)}
        </div>
        {state.packages.map((pkg, index) => <div key={pkg.id} className="flex flex-wrap items-center gap-3 border-t pt-3">
          <span>測試套票 {index + 1} · 原 {pkg.sessions} 堂 · 餘 {pkg.remaining} 堂</span>
          <button className={buttonStyle} disabled={busy || !!pending || pkg.remaining === 0}
            onClick={() => start("use", 1, pkg.id)}>模擬扣 1 堂</button>
        </div>)}
      </>}
    </section>
  );
}

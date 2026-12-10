"use client";

import { useEffect, useState } from "react";

type TierStatistics = { paid: number; drawn: number; settled: number; prizes: { remaining: number }[] };
type Review = {
  version: number;
  updated_at: string;
  fingerprint: string;
  rules: string;
  tiers: {
    name: string; poolId?: string; poolActivityId?: string; productName: string; price: number;
    minimum: string; maximum: string | null; perTransaction: number | null; perMember: number | null;
    pool: { name: string; stock: number; weight: number; policy: { amount: number } }[];
  }[];
  statistics?: Record<string, TierStatistics>;
};

const endpoint = "/api/staff/special-activities/enable";
const number = (value: number) => value.toLocaleString("zh-TW");
const card = "min-w-0 rounded-2xl border border-[#e8d8c6] bg-[#fffaf6] p-4";

export default function TopUpReleaseReview({ activity, version, published, approved, selling, remaining, onChanged, onSettings }: {
  activity: string; version: number; published: boolean; approved: boolean; selling: boolean; remaining?: number;
  onChanged: () => Promise<void>; onSettings: () => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!published) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ activity, approval: "topUp" });
    void fetch(endpoint + "?" + params, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok) throw Error(result.error);
        if (result.version !== version) throw Error("雲端版本已變更，請重新載入活動。");
        if (!controller.signal.aborted) setReview(result);
      })
      .catch(error => { if (!controller.signal.aborted) setLoadError(error.message || "無法讀取發布版本"); });
    return () => controller.abort();
  }, [activity, published, version, attempt]);

  async function approve() {
    if (!review || !confirmed || approved || selling || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approveTopUp", id: activity, ruleVersion: review.version, updated_at: review.updated_at, fingerprint: review.fingerprint }),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "核准未完成");
      setNotice("版本已核准，正式販售仍關閉。");
      await onChanged();
    } catch (error) {
      setReview(null);
      setNotice(error instanceof Error ? error.message : "核准未完成");
      setAttempt(value => value + 1);
    } finally {
      setConfirmed(false);
      setBusy(false);
    }
  }

  const statistics = review?.tiers.map(tier => tier.poolId ? review.statistics?.[tier.poolId] : undefined);
  function total(key: "paid" | "drawn" | "settled") {
    if (!statistics?.length || statistics.some(item => !item)) return undefined;
    return statistics.reduce((sum, item) => sum + (item?.[key] ?? 0), 0);
  }

  const metrics = [["已付款", total("paid")], ["已抽獎", total("drawn")], ["已入帳", total("settled")], ["剩餘庫存", remaining]] as const;
  return <section className="space-y-4" aria-label="儲值福袋發布核對">
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {metrics.map(([label, value]) => <div className="rounded-xl border border-[#e8d8c6] bg-white p-3" key={label}>
        <dt className="text-xs">{label}</dt>
        <dd className="mt-1 text-2xl font-semibold tabular-nums text-[#81152f]">{value === undefined ? "—" : number(value)}</dd>
      </div>)}
    </dl>
    {notice && <p role="status">{notice}</p>}
    {!published && <p>請先發布本版活動展示與條款。</p>}
    {published && !review && <div role="status">
      {loadError || "正在讀取雲端發布版本…"}
      {loadError && <div className="mt-2 flex flex-wrap gap-3">
        <button type="button" className="underline" onClick={() => { setLoadError(""); setAttempt(value => value + 1); }}>重新核對</button>
        <button type="button" className="underline" onClick={onSettings}>前往活動設定</button>
      </div>}
    </div>}
    {review && <details id="top-up-release-review" className={card}>
      <summary className="cursor-pointer font-semibold text-[#81152f]">核對發布版本</summary>
      <div className="mt-4 space-y-4">
        <header className="rounded-xl bg-[#f2e6d9] p-3">
          <h3 className="text-lg font-semibold text-[#81152f]">雲端版本 {review.version}</h3>
          <p className="text-sm">已發布 · {approved ? "已核准" : "待核准"} · {selling ? "正式販售中" : "正式販售關閉"}</p>
          <p className="text-sm">{review.tiers.length} 個級距 · {review.tiers.reduce((sum, tier) => sum + tier.pool.length, 0)} 個獎項 · 剩餘 {remaining === undefined ? "—" : number(remaining)} 袋</p>
        </header>
        <details className={card}>
          <summary className="cursor-pointer font-semibold">正式活動條款</summary>
          <p className="mt-3 whitespace-pre-wrap break-words">{review.rules}</p>
        </details>
        {review.tiers.map((tier, index) => {
          const stats = statistics?.[index];
          const stock = tier.pool.reduce((sum, prize) => sum + prize.stock, 0);
          const available = stats?.prizes.reduce((sum, prize) => sum + Math.max(0, prize.remaining), 0);
          return <article className={card + " space-y-3"} key={tier.poolId ?? tier.poolActivityId ?? index}>
            <h4 className="text-lg font-semibold text-[#81152f]">{tier.name}</h4>
            <dl className="grid gap-2 sm:grid-cols-2">
              <div><dt className="text-sm">儲值金額</dt><dd className="text-xl font-semibold">NT$ {number(Number(tier.minimum))}{tier.maximum === tier.minimum ? "" : tier.maximum === null ? " 以上" : " 至 " + number(Number(tier.maximum))}</dd></div>
              <div><dt className="text-sm">福袋售價</dt><dd className="text-xl font-semibold">NT$ {number(tier.price)}</dd></div>
            </dl>
            <p className="text-sm">{tier.productName} · 每筆 {tier.perTransaction ?? "不限"} 袋 · 會員上限 {tier.perMember ?? "不限"}</p>
            {available !== undefined && stock > 0 && <label className="block text-sm">庫存已使用 {number(Math.max(0, stock - available))} ／ {number(stock)}
              <progress className="mt-1 block h-2 w-full accent-[#81152f]" max={stock} value={Math.max(0, stock - available)} />
            </label>}
            <div className="overflow-x-auto rounded-xl border border-[#e8d8c6]">
              <table aria-label={tier.name + "獎項"} className="w-full text-left text-sm">
                <thead className="bg-[#f2e6d9]"><tr>{["獎項", "折數", "剩餘庫存", "權重"].map(label => <th scope="col" className="px-2 py-2" key={label}>{label}</th>)}</tr></thead>
                <tbody>{tier.pool.map((prize, i) => <tr className="border-t border-[#e8d8c6]" key={i}>
                  <th scope="row" className="break-words px-2 py-2 font-medium">{prize.name}</th>
                  <td className="px-2 py-2">{(100 - prize.policy.amount) / 10} 折</td>
                  <td className="px-2 py-2">{stats?.prizes[i] ? number(Math.max(0, stats.prizes[i].remaining)) : "—"} ／ {number(prize.stock)}</td>
                  <td className="px-2 py-2">{number(prize.weight)}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </article>;
        })}
        {!approved && <footer className={card + " space-y-3"}>
          <label className="flex items-start gap-2"><input className="mt-1 accent-[#81152f]" type="checkbox" checked={confirmed} disabled={busy || selling} onChange={event => setConfirmed(event.target.checked)} />我已完整核對正式條款與各級距獎池</label>
          <button type="button" disabled={!confirmed || busy || selling} onClick={() => void approve()}
            className="min-h-11 w-full rounded-xl bg-[#81152f] px-4 font-semibold text-white disabled:opacity-45 sm:w-auto">{busy ? "確認中…" : "確認核准版本"}</button>
          <p className="text-sm">核准完成後，仍須另行開啟正式販售。</p>
        </footer>}
      </div>
    </details>}
  </section>;
}

"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, CreditCard, Gift, Landmark, Minus, Plus, Wallet, Ellipsis } from "lucide-react";
import { formatTwd } from "@/lib/commerce/money";

type Award = {
  purchaseId: string;
  awardPosition: number;
  prizeName: string;
  unitPrice: number;
  paidSessions: number;
  purchaseMode: "once" | "cumulative";
  remainingPurchaseSessions: number;
  courses: { id: string; name: string }[];
};
type Method = "CASH" | "CARD" | "TRANSFER" | "OTHER";
type Purchase = {
  draft: string;
  requestId: string;
  purchaseId: string;
  position: number;
  courseId: string;
  sessions: number;
  amount: number;
  payments: { method: Method; amount: number }[];
};
type Result = { receiptId: string; packageId: string; sessions: number };

const endpoint = "/api/staff/commerce/course-bag-package";
const awardKey = (award: Award) => `${award.purchaseId}:${award.awardPosition}`;
const paymentOptions = [
  { id: "CASH", label: "現金", icon: Wallet },
  { id: "CARD", label: "刷卡", icon: CreditCard },
  { id: "TRANSFER", label: "轉帳", icon: Landmark },
  { id: "OTHER", label: "其他", icon: Ellipsis },
] as const;

async function loadAwards(draftId: string, signal?: AbortSignal) {
  const response = await fetch(endpoint + "?draft=" + encodeURIComponent(draftId), { signal, cache: "no-store" });
  if (!response.ok) return null;
  const data = await response.json() as { awards?: Award[] };
  return data.awards ?? [];
}

const storageKey = (draftId: string) => "course-bag-package:" + draftId;

export default function CourseBagPackagePurchase({ draftId }: { draftId: string }) {
  const formId = useId();
  const [awards, setAwards] = useState<Award[]>([]);
  const [selected, setSelected] = useState("");
  const [courseId, setCourseId] = useState("");
  const [sessions, setSessions] = useState(1);
  const [method, setMethod] = useState<Method>("CASH");
  const [pending, setPending] = useState<Purchase | null>(() => {
    if (typeof window === "undefined") return null;
    try { return JSON.parse(sessionStorage.getItem(storageKey(draftId)) ?? "null"); }
    catch { return null; }
  });
  const [active, setActive] = useState(false);
  const sending = useRef(false);
  const initialAwardsRequest = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<Result | null>(null);

  const award = awards.find(item => awardKey(item) === selected);
  const amount = award ? award.unitPrice * sessions : 0;
  const valid = !!award && !!courseId && Number.isInteger(sessions) && sessions > 0 &&
    sessions <= award.remainingPurchaseSessions;

  useEffect(() => {
    const abort = new AbortController();
    initialAwardsRequest.current = abort;
    void loadAwards(draftId, abort.signal)
      .then(next => {
        if (!next || abort.signal.aborted) return;
        setAwards(next);
        setActive(true);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [draftId]);

  async function submit() {
    if (sending.current || (!pending && (!valid || !award))) return;
    if (!pending && !window.confirm(`確認已收取 ${formatTwd(amount)}，建立福袋套票？`)) return;
    const purchase: Purchase = pending ?? {
      draft: draftId, requestId: crypto.randomUUID(), purchaseId: award!.purchaseId,
      position: award!.awardPosition, courseId, sessions, amount,
      payments: [{ method, amount }],
    };
    // Persist the intent before sending. A lost response must retry this ID.
    try { sessionStorage.setItem(storageKey(draftId), JSON.stringify(purchase)); }
    catch { setMessage("無法儲存交易識別碼，請先確認瀏覽器設定。"); return; }
    sending.current = true;
    setPending(purchase);
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(purchase),
      });
      const data = await response.json();
      if (response.ok && data.purchase) {
        initialAwardsRequest.current?.abort();
        setResult(data.purchase);
        setSelected("");
        setCourseId("");
        setSessions(1);
        setAwards([]);
        const refreshed = await loadAwards(draftId).catch(() => null);
        if (refreshed) setAwards(refreshed);
        else setMessage("套票已入帳。請重新開啟結帳單以查詢最新額度。");
      } else {
        setMessage(data.error ?? "請重送原請求確認付款結果。");
        if (!data.rejected) return;
      }
      sessionStorage.removeItem(storageKey(draftId));
      setPending(null);
    } catch {
      setMessage("無法確認付款結果。請重送原請求，勿再次收款。");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (!active && !pending && !result) return null;
  if (!awards.length && !pending && !result) return null;
  return (
    <section className="mt-3 min-w-0 space-y-4 rounded-2xl border border-[#DCC5A5] bg-[#FAF4EB] p-4 text-sm text-[#514034]">
      <header className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#EFE0C9] text-[#785837]">
          <Gift size={18} aria-hidden />
        </span>
        <div className="min-w-0">
          <h3 className="font-semibold">福袋專屬套票購買</h3>
          <p className="mt-1 text-xs text-[#705B49]">此區只收取福袋套票費用，療程請使用下方的正式結帳按鈕。</p>
        </div>
      </header>
      {result && <p role="status" className="break-words rounded-xl bg-white/75 p-3">已建立 {result.sessions} 堂套票。收據編號 {result.receiptId}</p>}
      {pending ? (
        <p className="break-words rounded-xl border border-[#DCC5A5] bg-white/75 p-3">待確認套票交易 {pending.requestId} · {formatTwd(pending.amount)}</p>
      ) : (
        <>
          {awards.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="mb-2 font-medium">中獎優惠</legend>
              {awards.map(item => {
                const key = awardKey(item);
                return (
                  <label key={key} className="flex min-w-0 cursor-pointer items-start gap-3 rounded-xl border border-[#E2D1BA] bg-[#FFFDF8] p-3 has-[:checked]:border-[#947046] has-[:checked]:bg-[#F4E8D5] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#785837]">
                    <input type="radio" className="peer sr-only" name={`${formId}-award`} checked={selected === key} onChange={() => {
                      setSelected(key); setCourseId(""); setSessions(1); setResult(null);
                    }} />
                    <span className="min-w-0 flex-1 break-words">
                      <span className="block font-semibold">{item.prizeName}</span>
                      <span className="block text-xs text-[#705B49]">每堂 {formatTwd(item.unitPrice)}</span>
                      <span className="mt-1 block text-xs">已購買 {item.paidSessions} 堂 · 剩餘 {item.remainingPurchaseSessions} 堂</span>
                    </span>
                    <Check size={18} aria-hidden className="invisible shrink-0 text-[#785837] peer-checked:visible" />
                  </label>
                );
              })}
            </fieldset>
          )}
          {award && (
            <>
              <label className="block font-medium">適用課程
                <select className="mt-2 min-h-11 w-full rounded-xl border border-[#E2D1BA] bg-[#FFFDF8] px-2" value={courseId} onChange={event => setCourseId(event.target.value)}>
                  <option value="">請選擇課程</option>
                  {award.courses.map(course => <option value={course.id} key={course.id}>{course.name}</option>)}
                </select>
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span id={`${formId}-sessions`} className="font-medium">購買堂數</span>
                <div role="group" aria-labelledby={`${formId}-sessions`} className="inline-flex items-center rounded-xl border border-[#E2D1BA] bg-[#FFFDF8]">
                  <button type="button" aria-label="減少一堂" disabled={sessions <= 1} onClick={() => setSessions(value => Math.max(1, value - 1))}
                    className="grid size-11 place-items-center rounded-l-xl hover:bg-[#EFE0C9] disabled:opacity-45"><Minus size={16} aria-hidden /></button>
                  <output aria-live="polite" className="min-w-10 text-center font-semibold tabular-nums">{sessions}</output>
                  <button type="button" aria-label="增加一堂" disabled={sessions >= award.remainingPurchaseSessions}
                    onClick={() => setSessions(value => Math.min(award.remainingPurchaseSessions, value + 1))}
                    className="grid size-11 place-items-center rounded-r-xl hover:bg-[#EFE0C9] disabled:opacity-45"><Plus size={16} aria-hidden /></button>
                </div>
              </div>
              <fieldset>
                <legend className="mb-2 font-medium">付款方式</legend>
                <div className="grid grid-cols-2 gap-2">
                  {paymentOptions.map(({ id, label, icon: Icon }) => (
                    <label key={id} className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#E2D1BA] bg-[#FFFDF8] px-2 has-[:checked]:border-[#947046] has-[:checked]:bg-[#F4E8D5] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#785837]">
                      <input type="radio" className="sr-only" name={`${formId}-payment`} checked={method === id} onChange={() => setMethod(id)} />
                      <Icon size={16} aria-hidden className="shrink-0" />{label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <dl className="space-y-1 rounded-xl bg-[#EFE0C9] p-3" aria-live="polite">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2"><dt>套票應收</dt><dd className="font-semibold tabular-nums">{formatTwd(amount)}</dd></div>
                <div className="flex flex-wrap justify-between gap-x-2 text-xs text-[#705B49]"><dt>購買後剩餘額度</dt><dd>{award.purchaseMode === "once" ? 0 : award.remainingPurchaseSessions - sessions} 堂</dd></div>
              </dl>
            </>
          )}
        </>
      )}
      {message && <p role="alert">{message}</p>}
      {(pending || award) && <button className="min-h-11 w-full rounded-xl bg-[#79593C] px-3 py-2 font-semibold text-white hover:bg-[#65482E] disabled:opacity-50"
        type="button" disabled={busy || (!pending && !valid)} onClick={() => void submit()}>
        {busy ? "處理中" : pending ? "重送原請求確認結果" : `確認套票收款 ${formatTwd(amount)}`}
      </button>}
    </section>
  );
}

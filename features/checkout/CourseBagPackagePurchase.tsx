"use client";

import { useEffect, useRef, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";

type Award = {
  purchaseId: string;
  awardPosition: number;
  prizeName: string;
  unitPrice: number;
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
const storageKey = (draftId: string) => "course-bag-package:" + draftId;

export default function CourseBagPackagePurchase({ draftId }: { draftId: string }) {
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
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<Result | null>(null);

  const awardIndex = selected === "" ? -1 : Number(selected);
  const award = awards[awardIndex];
  const amount = award ? award.unitPrice * sessions : 0;
  const valid = !!award && !!courseId && Number.isInteger(sessions) && sessions > 0 &&
    sessions <= award.remainingPurchaseSessions;

  useEffect(() => {
    const abort = new AbortController();
    fetch(endpoint + "?draft=" + encodeURIComponent(draftId), { signal: abort.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) return;
        const data = await response.json() as { awards?: Award[] };
        setAwards(data.awards ?? []);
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
        setResult(data.purchase);
        setAwards(previous => previous.map(current =>
          current.purchaseId === purchase.purchaseId && current.awardPosition === purchase.position
            ? { ...current, remainingPurchaseSessions: Math.max(0, current.remainingPurchaseSessions - purchase.sessions) }
            : current));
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

  if (!active && !pending) return null;
  if (!awards.length && !pending && !result) return null;
  return (
    <section className="mt-3 space-y-2 rounded-xl border border-border p-3 text-sm">
      <h3 className="font-medium">福袋專屬套票購買</h3>
      {result && <p role="status">已建立 {result.sessions} 堂套票。收據編號 {result.receiptId}</p>}
      {pending ? (
        <p>待確認交易 {pending.requestId} · {formatTwd(pending.amount)}</p>
      ) : (
        <>
          <label className="block">中獎優惠
            <select className="ml-2" value={selected} onChange={event => {
              setSelected(event.target.value); setCourseId(""); setSessions(1); setResult(null);
            }}>
              <option value="">請選擇</option>
              {awards.map((item, index) => <option key={item.purchaseId + ":" + item.awardPosition}
                value={index} disabled={item.remainingPurchaseSessions < 1}>
                {item.prizeName} · 每堂 {formatTwd(item.unitPrice)} · 剩餘 {item.remainingPurchaseSessions} 堂
              </option>)}
            </select>
          </label>
          {award && <>
            <label className="block">適用課程
              <select className="ml-2" value={courseId} onChange={event => setCourseId(event.target.value)}>
                <option value="">請選擇</option>
                {award.courses.map(course => <option value={course.id} key={course.id}>{course.name}</option>)}
              </select>
            </label>
            <label className="block">購買堂數
              <input className="ml-2 w-20" type="number" min={1} max={award.remainingPurchaseSessions}
                value={sessions || ""} onChange={event => setSessions(Number(event.target.value))} />
            </label>
            <label className="block">付款方式
              <select className="ml-2" value={method} onChange={event => setMethod(event.target.value as Method)}>
                <option value="CASH">現金</option><option value="CARD">刷卡</option>
                <option value="TRANSFER">轉帳</option><option value="OTHER">其他</option>
              </select>
            </label>
          </>}
        </>
      )}
      {message && <p role="alert">{message}</p>}
      {(pending || award) && <button className="rounded-lg border border-border px-3 py-2"
        type="button" disabled={busy || (!pending && !valid)} onClick={() => void submit()}>
        {busy ? "處理中" : pending ? "重送原請求確認結果" : `確認套票收款 ${formatTwd(amount)}`}
      </button>}
    </section>
  );
}

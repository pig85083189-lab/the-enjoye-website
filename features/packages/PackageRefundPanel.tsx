"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { formatTwd } from "@/lib/commerce/money";

type Action = "lookup" | "request" | "record_proof" | "complete" | "cancel_draft";
type Refund = {
  stage: "eligible_to_request" | "reserved" | "review" | "refunded" | "cancelled";
  receipt?: string;
  purchase?: string;
  proofs?: Record<string,string>;
  payments?: { id: string; method: string; amount: number }[];
};

const statusText: Record<Refund["stage"], string> = {
  eligible_to_request: "可提交退款審查",
  reserved: "退款待處理，套票已暫停使用",
  review: "有扣堂紀錄或待確認扣堂，須人工審查",
  refunded: "已完成退款及作廢",
  cancelled: "未收款結帳已取消",
};
const methods: Record<string,string> = { STORED_VALUE:"儲值金", CASH:"現金", TRANSFER:"轉帳", CARD:"刷卡", OTHER:"其他" };

export function PackageRefundPanel({ organizationId, initialReceipt }: { organizationId: string; initialReceipt?: string }) {
  const [target,setTarget] = useState(initialReceipt ?? "");
  const [reason,setReason] = useState("");
  const [record,setRecord] = useState<Refund | null>(null);
  const [evidence,setEvidence] = useState<Record<string,string>>({});
  const [confirmed,setConfirmed] = useState(false);
  const [cancel,setCancel] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");

  async function submit(action: Action, proofs = evidence) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/staff/packages/refund", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({ organizationId, target:record?.receipt ?? target, reason, action, evidence: proofs, confirmed, confirmedUnpaid: cancel && confirmed }),
      });
      const next = await response.json();
      if (!response.ok) throw Error(next.error ?? "無法確認交易結果");
      setRecord(next);
      setEvidence(next.proofs ?? {});
      setConfirmed(false);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "無法確認交易結果，請重新查詢");
    } finally { setBusy(false); }
  }

  const payments = record?.payments ?? [];
  const external = payments.filter(payment => payment.method !== "STORED_VALUE");
  return <details open={initialReceipt ? true : undefined} className="mb-4 rounded-xl border border-border bg-surface p-4">
    <summary className="cursor-pointer font-medium">正式套票退款與作廢</summary>
    <fieldset disabled={busy} className="mt-3 space-y-3 text-sm">
      <label className="flex gap-2"><input type="checkbox" checked={cancel} onChange={e=>{
        setCancel(e.target.checked); setRecord(null); setTarget(""); setReason(""); setConfirmed(false); setEvidence({}); setError("");
      }}/>取消未收款結帳單</label>
      <label className="block">
        {cancel ? "套票結帳識別碼" : "原始收據編號"}
        <input className="mt-1 block w-full rounded-lg border border-border p-2" maxLength={128} value={target} onChange={e=>{
          setTarget(e.target.value); setRecord(null); setEvidence({}); setConfirmed(false); setError("");
        }}/>
      </label>
      {!cancel && <Button disabled={!target.trim()} onClick={()=>void submit("lookup")}>查詢原交易</Button>}
      {(cancel || record?.stage === "eligible_to_request") && <>
        <label className="block">處理原因
          <textarea className="mt-1 block w-full rounded-lg border border-border p-2" maxLength={500}
            value={reason} onChange={e=>setReason(e.target.value)}/>
        </label>
        {cancel && <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
          已核對儲值金、現金、刷卡及轉帳紀錄，確認此單尚未收款。
        </label>}
        <Button disabled={!target.trim() || !reason.trim() || (cancel && !confirmed)} onClick={()=>void submit(cancel ? "cancel_draft" : "request")}>
          {cancel ? "取消結帳單" : "申請退款並暫停使用"}
        </Button>
      </>}
      {record && <p role="status">{record.purchase ? `${record.purchase} · ` : ""}{statusText[record.stage]}</p>}
      {payments.length > 0 && <ul>{payments.map(p=><li key={p.id}>{methods[p.method]} {formatTwd(p.amount)}</li>)}</ul>}
      {record?.stage === "reserved" && <>
        {external.length > 0 && <p>請先循各原付款方式實際退回款項，再填寫對應退款證明。</p>}
        {external.map(p=>record.proofs?.[p.id] ? <p key={p.id}>
          {methods[p.method]}退款證明已登錄：{record.proofs[p.id]}
        </p> : <div key={p.id}>
          <label className="block">
            {methods[p.method]} {formatTwd(p.amount)}退款證明編號
            <input maxLength={200} className="mt-1 block w-full rounded-lg border border-border p-2"
              value={evidence[p.id] ?? ""} onChange={e=>setEvidence({...evidence,[p.id]:e.target.value})}/>
          </label>
          <Button disabled={(evidence[p.id] ?? "").trim().length < 6}
            onClick={()=>void submit("record_proof",{ [p.id]: evidence[p.id]!.trim() })}>登錄此筆實際退款證明</Button>
        </div>)}
        <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
          {external.length ? "已核對收據及所有實際退款證明，確認登錄退款及撤銷權益。" : "確認退回原儲值金帳戶及撤銷套票權益。"}
        </label>
        <Button disabled={!confirmed || external.some(p=>!record.proofs?.[p.id])}
          onClick={()=>void submit("complete",record.proofs ?? {})}>確認退款及作廢</Button>
      </>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </fieldset>
  </details>;
}

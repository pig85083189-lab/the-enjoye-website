"use client";

import { useRef, useState } from "react";
const path = "/api/staff/special-activities/course-bag-test-checkout";
type Award = { id: string; prize: string; price: number; redeemedAt: string | null };
type Course = { id: string; name: string; price_minor: number };
type Options = { awards: Award[]; courses: Course[] };

export default function CourseBagTestCheckout({ member }: { member: { id: string; name: string } }) {
  const [options,setOptions] = useState<Options | null>(null);
  const [awardId,setAward] = useState("");
  const [courseId,setCourse] = useState("");
  const [extra,setExtra] = useState(0);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const pending = useRef<{ payload: string; id: string } | null>(null);
  const locked = useRef(false);
  const award = options?.awards.find(row => row.id === awardId && !row.redeemedAt);
  const course = options?.courses.find(row => row.id === courseId);
  async function run(pay: boolean) {
    if (locked.current) return;
    locked.current=true;
    setBusy(true);
    setMessage("");
    try {
      if (!pay) {
        const response = await fetch(path+"?member="+encodeURIComponent(member.id), {cache:"no-store"});
        const data = await response.json();
        if (!response.ok) throw Error(data.error);
        setOptions(data);
        return;
      }
      if (!award || !course || course.price_minor<award.price || !Number.isInteger(extra) || extra<0) return;
      const body = {member:member.id,award:award.id,course:course.id,extra,simulationConfirmed:true};
      const payload=JSON.stringify(body);
      if (pending.current?.payload!==payload) pending.current={payload,id:crypto.randomUUID()};
      const response=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...body,requestId:pending.current.id})});
      const data=await response.json();
      if(!response.ok) throw Error(data.error);
      pending.current=null;
      setOptions(previous=>previous?{...previous,awards:previous.awards.map(row=>
        row.id===award.id?{...row,redeemedAt:data.receipt.redeemedAt}:row)}:previous);
      setMessage("模擬付款與測試核銷完成，金額 NT$"+data.receipt.total+"，編號 "+data.receipt.receiptId);
    } catch(error) {
      setMessage(error instanceof Error?error.message:"操作暫時無法完成");
    } finally {locked.current=false;setBusy(false);}
  }
  return <details className="space-y-2 rounded-xl border p-3">
    <summary className="cursor-pointer font-semibold">課程自由福袋測試結帳</summary>
    <p>指定會員：{member.name}。模擬付款只寫入測試紀錄。</p>
    <button type="button" className="rounded-lg border px-3 py-2" disabled={busy} onClick={()=>void run(false)}>讀取測試優惠</button>
    {options && <div className="space-y-2">
      <label className="block">測試優惠<select className="block w-full rounded-lg border p-2" value={awardId} disabled={busy} onChange={e=>setAward(e.target.value)}>
        <option value="">選擇優惠</option>
        {options.awards.map(row=><option key={row.id} value={row.id} disabled={Boolean(row.redeemedAt)}>{row.prize}{row.redeemedAt?"（已測試核銷）":""}</option>)}
      </select></label>
      <label className="block">驗收課程<select className="block w-full rounded-lg border p-2" value={courseId} disabled={busy} onChange={e=>setCourse(e.target.value)}>
        <option value="">選擇課程</option>
        {options.courses.map(row=><option key={row.id} value={row.id}>{row.name} · NT${row.price_minor}</option>)}
      </select></label>
      <label className="block">模擬加購金額<input className="block rounded-lg border p-2" type="number" min={0} max={1000000} step={1} value={extra} disabled={busy} onChange={e=>setExtra(Number(e.target.value))}/></label>
      {award&&course&&<p>{course.price_minor>=award.price?
        "主課程原價 NT$"+course.price_minor+"，測試折抵 NT$"+(course.price_minor-award.price)+"，加購 NT$"+extra+"，模擬應付 NT$"+(award.price+extra):
        "課程原價低於測試優惠價，請選擇其他課程。"}</p>}
      <button type="button" className="rounded-lg border px-3 py-2 disabled:opacity-50"
        disabled={busy||!award||!course||course.price_minor<award.price||!Number.isInteger(extra)||extra<0||extra>1000000}
        onClick={()=>{if(window.confirm("確認執行模擬付款及測試核銷？"))void run(true);}}>模擬付款並核銷</button>
    </div>}
    {message&&<p role="status">{message}</p>}
  </details>;
}

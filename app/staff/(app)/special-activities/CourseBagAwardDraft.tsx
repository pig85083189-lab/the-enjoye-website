"use client";

import { useState } from "react";

const url = "/api/staff/special-activities/course-bag-award";
const prices = [1440,1340,1240,1140];
type PurchaseRules = Record<number,{limit:number;mode:"once"|"cumulative"}>;
type Course = { id: string; name: string };

export default function CourseBagAwardDraft() {
  const [choices, setChoices] = useState<Course[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [purchaseRules,setPurchaseRules]=useState<PurchaseRules>(()=>Object.fromEntries(
    prices.map(price=>[price,{limit:20,mode:"cumulative"}]),
  ));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function update(save: boolean, prepare = false) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch(url, save ? {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prepare ? { action: "prepare" } : { courseIds: selected, purchaseRules }),
      } : { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      if (prepare) setMessage("待審版本已鎖定，資格規則 V" + data.candidate.ruleVersion + "，版本編號 " + data.candidate.id + "。");
      else if (save) setMessage("適用課程草稿已儲存。");
      else {
        setChoices(data.choices);
        if(data.purchaseRules) setPurchaseRules(data.purchaseRules);
        setSelected(data.selected.map((course: Course) => course.id));
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "暫時無法完成");
    } finally {
      setBusy(false);
    }
  }

  return <details className="space-y-3 rounded-xl border border-[#dfd1c5] p-4">
    <summary className="cursor-pointer font-semibold">課程自由福袋優惠設定草稿</summary>
    <p>指定課程優惠價 NT$1,440／1,340／1,240／1,140。加購另計，每課程限一份，限本人使用，不得併用，無使用期限。</p>
    <button type="button" disabled={busy} className="rounded-lg border px-3 py-2" onClick={() => void update(false)}>讀取正式課程</button>
    {choices && <fieldset disabled={busy} className="space-y-2">
      <legend>適用課程</legend>
      <div className="max-h-64 space-y-2 overflow-y-auto">
        {choices.map(course => <label key={course.id} className="flex gap-2">
          <input type="checkbox" checked={selected.includes(course.id)} onChange={event => {
            const checked = event.target.checked;
            setSelected(old => checked ? [...old, course.id] : old.filter(id => id !== course.id));
          }}/>
          {course.name}
        </label>)}
      </div>
      {prices.map(price=><div key={price} className="flex flex-wrap items-center gap-2">
        <span>NT$ {price.toLocaleString("zh-TW")}／堂</span>
        <label>購買上限 <input className="w-24 rounded border p-1" type="number" min={1} max={999999999} step={1}
          value={purchaseRules[price]?.limit || ""} onChange={event=>setPurchaseRules(old=>({
            ...old,[price]:{...old[price],limit:Number(event.target.value)},
          }))}/> 堂</label>
        <label>購買方式 <select className="rounded border p-1" value={purchaseRules[price]?.mode}
          onChange={event=>setPurchaseRules(old=>({...old,[price]:{...old[price],
            mode:event.target.value==="once"?"once":"cumulative"}}))}>
          <option value="cumulative">分次累積</option>
          <option value="once">一次購買</option>
        </select></label>
      </div>)}
      <button type="button" disabled={!selected.length} className="rounded-lg bg-[#8d1927] px-3 py-2 text-white disabled:opacity-50"
        onClick={() => void update(true)}>儲存草稿</button>
    </fieldset>}
    <button type="button" disabled={busy} className="rounded-lg border px-3 py-2" onClick={() => void update(true, true)}>鎖定已儲存草稿為待審版本</button>
    <p>待審版本留存課程、獎項及使用規則。正式販售需另行核准條款。</p>
    {message && <p role="status">{message}</p>}
  </details>;
}

"use client";

import AwardItemsPicker from "./AwardItemsPicker";
import { useEffect, useState } from "react";
import { awardTypes, itemKinds, newPolicy, typesWithAmount, type AwardCatalog, type AwardPolicy, type AwardType, type PrizeDraft } from "@/lib/special-activities/award-policy";

const field = "w-full min-w-0 rounded-lg border border-[#c9aa70] bg-white p-2 text-[#472931]";
const action = "rounded-lg border border-[#c9aa70] px-3 py-2 text-[#81152f] disabled:opacity-50";
const imageUrl = (path: string) => "/api/staff/special-activities/media?path=" + encodeURIComponent(path);

export default function AwardPoolEditor({ activity, pool, onChange, locked }: {
  activity: string; pool: PrizeDraft[]; onChange: (items: PrizeDraft[]) => void; locked: boolean;
}) {
  const [catalog, setCatalog] = useState<AwardCatalog>({});
  const [message, setMessage] = useState("");
  const [uploading, setUploading] = useState(false);
  useEffect(() => {
    if (!activity) return;
    const controller = new AbortController();
    fetch("/api/staff/special-activities/rules?activity=" + encodeURIComponent(activity) + "&awardAddons=1", { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw Error();
        const data = await response.json();
        setCatalog(data.options);
      }).catch(() => { if (!controller.signal.aborted) setMessage("正式清單暫時無法讀取"); });
    return () => controller.abort();
  }, [activity]);

  const weight = pool.reduce((total, prize) => total + (prize.stock > 0 ? prize.weight : 0), 0);
  const update = (index: number, prize: PrizeDraft) => onChange(pool.map((row, position) => index === position ? prize : row));
  async function upload(index: number, file?: File) {
    if (!file || uploading) return;
    setUploading(true); setMessage("");
    try {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch("/api/staff/special-activities/media", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw Error(data.error ?? "圖片上傳失敗");
      const prize = pool[index];
      update(index, { ...prize, policy: { ...(prize.policy ?? newPolicy), image: data.path } });
    } catch (error) { setMessage(error instanceof Error ? error.message : "圖片上傳失敗"); }
    finally { setUploading(false); }
  }

  return <div className="space-y-4">
    {locked && <p>正式獎池已鎖定。會員已取得的權益依當時規則使用。</p>}
    <fieldset disabled={locked || uploading} className="grid min-w-0 gap-4 xl:grid-cols-2">
      {pool.map((prize, index) => {
        const policy = prize.policy ?? newPolicy;
        const kinds = policy.topUpOnly ? [] : policy.oilPurchaseLimit!==undefined ? ["product" as const] : itemKinds(policy.type,policy.addons);
        const options = kinds.flatMap(kind => (catalog[kind] ?? []).flatMap(row => {
          const category = kind === "product" && "category" in row ? row.category as string | undefined : undefined;
          return row.active !== false && (policy.oilPurchaseLimit === undefined || category === "精油")
            ? [{ id: row.id, name: row.name, kind, category }] : [];
        }));
        const paidRate = 100 - policy.amount;
        const change = (patch: Partial<AwardPolicy>) => update(index, { ...prize, policy: { ...policy, ...patch } });
        return <section key={index} className="min-w-0 space-y-3 rounded-xl border border-[#ebdbb8] bg-[#faf5ed] p-4">
          <label className="block">獎項名稱<input className={field} maxLength={120} value={prize.name} onChange={e => update(index, { ...prize, name: e.target.value })}/></label>
          <div className="grid grid-cols-2 gap-2">
            <label>庫存<input className={field} type="number" min={0} value={prize.stock} onChange={e => update(index, { ...prize, stock: Number(e.target.value) })}/></label>
            <label>權重<input className={field} type="number" min={1} value={prize.weight} onChange={e => update(index, { ...prize, weight: Number(e.target.value) })}/></label>
          </div>
          <p>有庫存時抽中機率 {prize.stock > 0 && weight > 0 ? (100 * prize.weight / weight).toFixed(2) : "0"}%</p>
          <label className="block">中獎權益類型<select className={field} value={prize.policy?.type ?? ""}
            onChange={e => {
              if (e.target.value === "") return update(index, { name: prize.name, stock: prize.stock, weight: prize.weight });
              const type = e.target.value as AwardType;
              update(index, { ...prize, policy: { ...newPolicy, type, image: policy.image, notes: policy.notes } });
            }}>
            <option value="">原有獎品</option>
            {Object.entries(awardTypes).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
          </select></label>
          {prize.policy && <>
            {policy.image && <img className="h-24 rounded-lg object-cover" src={imageUrl(policy.image)} alt={prize.name}/>}
            <label className="block">獎品圖片<input type="file" className={field} accept="image/png,image/jpeg,image/webp,image/gif" onChange={e => void upload(index, e.target.files?.[0])}/></label>
            {policy.image && <button type="button" className={action} onClick={() => change({ image: "" })}>移除圖片</button>}
            {policy.type === "percent_coupon" ? <div className="space-y-1">
              <label className="block">中獎折數
                <input className={field} type="number" min={0.1} max={9.9} step={0.1}
                  value={policy.amount ? paidRate / 10 : ""}
                  onChange={e => change({ amount: e.target.value ? Math.round(100 - Number(e.target.value) * 10) : 0 })} />
              </label>
              {policy.amount > 0 && <p className="text-sm">實付 {paidRate}% · 折抵 {policy.amount}%<br />
                原價 NT$2,000 · 優惠後 NT${(20 * paidRate).toLocaleString("zh-TW")} · 節省 NT${(20 * policy.amount).toLocaleString("zh-TW")}</p>}
            </div> : typesWithAmount.includes(policy.type) && <label className="block">{policy.type === "points" ? "點數" : "金額（NT$）"}
              <input className={field} type="number" min={1} value={policy.amount || ""} onChange={e => change({ amount: Number(e.target.value) })}/></label>}
            {policy.type === "percent_coupon" && <label className="block">福袋權益用途
              <select className={field} value={policy.topUpOnly?"topup":policy.oilPurchaseLimit!==undefined?"oil":""}
                onChange={e=>{
                  const use=e.target.value;
                  const {topUpOnly: _topUp,oilPurchaseLimit: _oil,...remaining}=policy;
                  const revised = use==="topup"
                    ? {...remaining,topUpOnly:true as const,items:[],uses:1,minimum:0,stackable:false,addons:false,expiry:"never" as const}
                    : use==="oil" ? {...remaining,oilPurchaseLimit:null,uses:1,stackable:false,items:policy.items.filter(item=>item.kind==="product"),addons:false}
                    : remaining;
                  update(index,{...prize,policy:revised});
                }}><option value="">一般優惠</option><option value="topup">儲值福袋折扣</option><option value="oil">精油福袋折扣</option></select>
            </label>}
            {policy.oilPurchaseLimit!==undefined && <label className="block">優惠可購組數（留空不限）
              <input className={field} type="number" min={1} max={999999} value={policy.oilPurchaseLimit??""}
                onChange={e=>change({oilPurchaseLimit:e.target.value?Number(e.target.value):null})}/>
            </label>}
            {policy.type === "fixed_price" && <p>成交價直接改為指定價格。</p>}
            {kinds.length > 0 && <AwardItemsPicker options={options} selected={policy.items} onChange={items => change({ items })} />}
            <details className="space-y-3 rounded-lg border border-[#ebdbb8] bg-white p-3">
              <summary className="cursor-pointer font-semibold">進階使用規則</summary>
            {policy.type !== "points" && !policy.topUpOnly && <div className="grid gap-2 sm:grid-cols-2">
              <label>使用期限<select className={field} value={policy.expiry} onChange={e => change({ expiry: e.target.value as AwardPolicy["expiry"] })}>
                <option value="never">無使用期限</option><option value="days">中獎後指定天數</option>
                <option value="activity_end">活動結束前</option><option value="date">指定期限（台灣時間）</option>
              </select></label>
              {policy.expiry === "days" && <label>天數<input className={field} type="number" min={1} value={policy.expiryDays} onChange={e => change({ expiryDays: Number(e.target.value) })}/></label>}
              {policy.expiry === "date" && <label>期限<input className={field} type="datetime-local" value={policy.expiryDate} onChange={e => change({ expiryDate: e.target.value })}/></label>}
              <label>使用次數<input className={field} type="number" min={1} max={100} value={policy.uses} onChange={e => change({ uses: Number(e.target.value) })}/></label>
              {kinds.length > 0 && <label>最低消費（NT$）<input className={field} type="number" min={0} value={policy.minimum} onChange={e => change({ minimum: Number(e.target.value) })}/></label>}
            </div>}
            <p>限本人使用。轉讓流程未開放。</p>
            {kinds.length > 0 && <div className="flex flex-wrap gap-3">
              <label><input type="checkbox" checked={policy.stackable} onChange={e => change({ stackable: e.target.checked })}/> 可與其他優惠併用</label>
              <label><input type="checkbox" disabled={policy.oilPurchaseLimit!==undefined} checked={policy.addons} onChange={e => change({ addons: e.target.checked, items: policy.items.filter(item=>e.target.checked||item.kind!=="addon") })}/> 加購適用</label>
            </div>}
            <label className="block">使用規則<textarea className={field} maxLength={1500} value={policy.notes} onChange={e => change({ notes: e.target.value })}/></label>
            </details>
            <details className="rounded-lg border border-[#ebdbb8] bg-white p-3">
              <summary>會員中獎權益預覽</summary>
              <h4 className="mt-2 break-words font-semibold text-[#81152f]">{prize.name || "尚未命名"}</h4>
              <p>{awardTypes[policy.type]}{typesWithAmount.includes(policy.type) && " · " + policy.amount}</p>
              <p>{policy.items.map(item => item.name).join("、")}</p>
              <p className="whitespace-pre-wrap break-words">{policy.notes}</p>
            </details>
          </>}
          <button type="button" className={action} onClick={() => onChange(pool.filter((_, position) => position !== index))}>移除獎項</button>
        </section>;
      })}
      <button type="button" className={action} disabled={pool.length >= 50} onClick={() => onChange([...pool, { name: "", weight: 1, stock: 1, policy: newPolicy }])}>＋ 新增獎項</button>
    </fieldset>
    {message && <p role="status">{message}</p>}
  </div>;
}

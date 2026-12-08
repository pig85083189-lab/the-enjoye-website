"use client";

import { useState } from "react";
import { matchingTopUpTier, parseTopUpTiers, type TopUpTierDraft, type TierCatalog } from "@/lib/special-activities/top-up-amount";

const field = "min-h-10 w-full rounded-lg border border-[#c9aa70] bg-white px-2 py-1 text-[#472931]";
const newTier = (): TopUpTierDraft => ({
  name:"",minimum:"",maximum:"",productId:"",price:0,poolActivityId:"",perTransaction:1,perMember:null,
});

export default function TopUpTierDrafts({activity,tiers,products,onChange}: {
  activity: string; tiers: TopUpTierDraft[] | undefined; products: (TierCatalog["products"][number] & {name:string})[];
  onChange: (value: TopUpTierDraft[] | undefined) => void;
}) {
  const [pools,setPools]=useState<TierCatalog["pools"]>([]);
  const [notice,setNotice]=useState("");
  const [sample,setSample]=useState("");
  const [loading,setLoading]=useState(false);
  async function loadPools() {
    setNotice("");
    setLoading(true);
    try {
      const url="/api/staff/special-activities/rules?"+new URLSearchParams({activity,topUpPools:"1"});
      const response=await fetch(url,{cache:"no-store"});
      const result=await response.json();
      if(!response.ok || !Array.isArray(result.pools))throw new Error();
      setPools(result.pools);
      if (!result.pools.length) setNotice("目前沒有可用的獨立獎池草稿。");
    } catch { setNotice("目前無法讀取獎池草稿。"); }
    finally { setLoading(false); }
  }
  const matches=tiers ? matchingTopUpTier(tiers,Number(sample)) : null;
  const validation=tiers ? parseTopUpTiers(tiers,{products,pools}) : null;
  function update(index:number,patch:Partial<TopUpTierDraft>) {
    onChange(tiers?.map((tier,i)=>i===index?{...tier,...patch}:tier));
  }
  return <details className="space-y-3 rounded-xl border border-[#ebdbb8] bg-[#faf5ed] p-4">
    <summary className="cursor-pointer font-semibold text-[#81152f]" onClick={()=>{if(!pools.length&&!loading)void loadPools()}}>儲值福袋級距草稿</summary>
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={Boolean(tiers)} onChange={e=>onChange(e.target.checked?[newTier()]:undefined)}/>設定儲值福袋級距
    </label>
    {tiers&&<>
      <p>級距草稿須綁定正式商品與獨立獎池草稿。交易與核銷串接完成前，此設定禁止正式啟用。</p>
      <button type="button" className="underline" disabled={loading} onClick={()=>void loadPools()}>重新讀取獎池草稿</button>
      {notice&&<p role="status">{notice}</p>}
      {tiers.map((tier,index)=><fieldset key={index} className="grid gap-2 rounded-lg border border-[#ebdbb8] p-3 sm:grid-cols-2">
        <legend className="px-1 font-semibold">級距 {index+1}</legend>
        <label>級距名稱<input className={field} value={tier.name} maxLength={60} onChange={e=>update(index,{name:e.target.value})}/></label>
        <label>最低儲值金額（元）<input className={field} inputMode="numeric" value={tier.minimum} onChange={e=>update(index,{minimum:e.target.value})}/></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={tier.maximum===null}
          onChange={e=>update(index,{maximum:e.target.checked?null:""})}/>最高金額無上限</label>
        {tier.maximum!==null&&<label>最高儲值金額（元）<input className={field} inputMode="numeric"
          value={tier.maximum} onChange={e=>update(index,{maximum:e.target.value})}/></label>}
        <label>對應福袋商品<select className={field} value={tier.productId} onChange={e=>{
          const item=products.find(p=>p.id===e.target.value);
          update(index,{productId:item?.id??"",price:item?.price??0});
        }}><option value="">選擇商品</option>
          {products.filter(item=>item.active!==false&&item.price).map(item=>
            <option value={item.id} key={item.id}>{item.name}（NT$ {item.price}）</option>)}
        </select></label>
        <label>獨立獎池草稿<select className={field} value={tier.poolActivityId}
          onChange={e=>update(index,{poolActivityId:e.target.value})}><option value="">選擇已設定獎項的活動草稿</option>
          {tier.poolActivityId&&!pools.some(pool=>pool.id===tier.poolActivityId)&&<option value={tier.poolActivityId}>未讀取的獎池</option>}
          {pools.map(pool=><option key={pool.id} value={pool.id}>{pool.name}</option>)}
        </select></label>
        <label>每筆儲值加購上限（留空不限）<input className={field} type="number" min={1} max={100}
          value={tier.perTransaction??""} onChange={e=>update(index,{perTransaction:e.target.value?Number(e.target.value):null})}/></label>
        <label>活動期間每位會員上限（留空不限）<input className={field} type="number" min={1} max={100}
          value={tier.perMember??""} onChange={e=>update(index,{perMember:e.target.value?Number(e.target.value):null})}/></label>
        <button type="button" className="justify-self-start underline" disabled={tiers.length===1}
          onClick={()=>onChange(tiers.filter((_,i)=>i!==index))}>刪除此級距</button>
      </fieldset>)}
      <button type="button" className="underline" disabled={tiers.length>=20} onClick={()=>onChange([...tiers,newTier()])}>＋ 新增級距</button>
      {validation&&"error" in validation&&<p role="status">{validation.error}</p>}
      <label className="block">試算單筆儲值本金（元）<input className={field} inputMode="numeric" value={sample}
        onChange={e=>setSample(e.target.value.replace(/[^0-9]/g,""))}/></label>
      {sample&&<p role="status">{validation&&"tiers" in validation
        ? matches ? `符合「${matches.name}」` : "沒有符合的級距。"
        : "請先補齊並修正級距設定。"}</p>}
    </>}
  </details>;
}

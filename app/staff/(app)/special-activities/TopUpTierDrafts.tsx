"use client";

import { useEffect, useState } from "react";
import { matchingTopUpTier, parseTopUpTiers, type TopUpTierDraft, type TopUpTierPrize, type TierCatalog } from "@/lib/special-activities/top-up-amount";

const field = "min-h-10 w-full rounded-lg border border-[#c9aa70] bg-white px-2 py-1 text-[#472931]";
const card = "space-y-3 rounded-xl border border-[#ebdbb8] bg-[#faf5ed] p-4";
const newPrize = (name = "", paidPercent = 100): TopUpTierPrize => ({
  name, stock:0, weight:0, policy:{type:"percent_coupon", topUpOnly:true, amount:100-paidPercent},
});
const newTier = (): TopUpTierDraft => ({
  name:"", minimum:"", maximum:"", productId:"", price:500,
  poolId:crypto.randomUUID(), prizes:[newPrize()], perTransaction:1, perMember:null,
});

export default function TopUpTierDrafts({activity,tiers,products,onChange}: {
  activity: string; tiers: TopUpTierDraft[] | undefined; products: (TierCatalog["products"][number] & {name:string})[];
  onChange: (value: TopUpTierDraft[] | undefined) => void;
}) {
  const [pools,setPools]=useState<TierCatalog["pools"]>([]);
  const [notice,setNotice]=useState("");
  const [sample,setSample]=useState("");
  const legacy = Boolean(tiers?.some(tier=>tier.poolActivityId));
  useEffect(()=>{
    if(!legacy)return;
    const controller=new AbortController();
    void fetch("/api/staff/special-activities/rules?"+new URLSearchParams({activity,topUpPools:"1"}),{
      cache:"no-store",signal:controller.signal,
    }).then(async (response)=>{
      const data=await response.json();
      if(!response.ok||!Array.isArray(data.pools))throw Error();
      setPools(data.pools);
    }).catch(()=>{if (!controller.signal.aborted) setNotice("目前無法讀取先前連結的獎池。");});
    return ()=>controller.abort();
  },[activity,legacy]);
  const matched=tiers ? matchingTopUpTier(tiers,Number(sample)) : null;
  const validation=tiers ? parseTopUpTiers(tiers,{products,pools}) : null;
  function update(index:number,patch:Partial<TopUpTierDraft>) {
    onChange(tiers?.map((tier,i)=>i===index?{...tier,...patch,perTransaction:1}:tier));
  }
  function updatePrize(tierIndex:number, prizeIndex:number, patch:Partial<TopUpTierPrize>) {
    update(tierIndex,{prizes:tiers?.[tierIndex].prizes?.map((prize,i)=>i===prizeIndex?{...prize,...patch}:prize)});
  }
  function preset() {
    onChange([
      {name:"A 級", amount:"6600", rates:[85,82,80]},
      {name:"B 級", amount:"10000", rates:[75,72,70]},
      {name:"C 級", amount:"20000", rates:[75,70,68]},
    ].map(({name,amount,rates})=>({...newTier(),name,minimum:amount,maximum:amount,
      prizes:rates.map((rate,i)=>newPrize(i===0?"保底獎":i===rates.length-1?"最大獎":"中間獎",rate))})));
  }
  return <details className={card}>
    <summary className="cursor-pointer font-semibold text-[#81152f]">儲值福袋級距及獎池</summary>
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={Boolean(tiers)} onChange={e=>onChange(e.target.checked?[newTier()]:undefined)}/>設定儲值福袋
    </label>
    {tiers&&<>
      {tiers.length===1&&!tiers[0].name&&<button type="button" className="underline" onClick={preset}>套用範例級距（金額與折扣都可修改）</button>}
      <p>玩法說明：會員一次付清「儲值金額＋福袋費用」，付款後抽獎。儲值金全額入帳，抽中的折扣只用於日後課程消費，沒有期限，但該筆儲值金用完後折扣就失效。每筆儲值限購一袋，獎項庫存由各級距獨立管理。福袋費用須與所選已上架商品的售價一致；級距金額、折扣、庫存與權重都可依店家需求修改，範例數字不是固定規則。</p>
      {notice&&<p role="status">{notice}</p>}
      {tiers.map((tier,index)=><details key={tier.poolId??tier.poolActivityId??index} className={card}>
        <summary className="cursor-pointer font-semibold text-[#81152f]">{tier.name || `級距 ${index+1}`} · {tier.prizes?.length ?? 0} 個獎項</summary>
        <div className="grid items-end gap-3 sm:grid-cols-2">
          <label>級距名稱<input className={field} value={tier.name} maxLength={60} onChange={e=>update(index,{name:e.target.value})}/></label>
          <label>{tier.minimum!==""&&tier.minimum===tier.maximum?"固定儲值金額":"最低儲值金額"}（元）
            <input className={field} inputMode="numeric" value={tier.minimum} onChange={e=>update(index,{
              minimum:e.target.value,...(tier.minimum===tier.maximum?{maximum:e.target.value}:{}),
            })}/>
          </label>
          <label>金額類型<select className={field} value={tier.maximum===null?"minimum":tier.minimum===tier.maximum?"exact":"range"}
            onChange={e=>update(index,{maximum:e.target.value==="minimum"?null:e.target.value==="exact"?tier.minimum:tier.minimum===""?"1":""})}>
            <option value="exact">固定金額</option><option value="range">金額區間</option><option value="minimum">最低金額（無上限）</option>
          </select></label>
          {tier.maximum!==null&&tier.minimum!==tier.maximum&&<label>最高儲值金額（元）
            <input className={field} inputMode="numeric" value={tier.maximum} onChange={e=>update(index,{maximum:e.target.value})}/>
          </label>}
          <label>對應福袋商品<select className={field} value={tier.productId} onChange={e=>{
            const item=products.find(p=>p.id===e.target.value);
            update(index,{productId:item?.id??"",price:item?.price??500});
          }}><option value="">選擇商品</option>
            {products.filter(item=>item.active===true&&(item.price??0)>0&&item.tracksInventory===false&&
              item.id!=="5f915847-d724-44b9-b07e-06f94b1ef813").map(item=>
              <option value={item.id} key={item.id}>{item.name}（NT$ {item.price}）</option>)}
          </select></label>
          <label>福袋售價（元）<input className={field} type="number" min={1} value={tier.price||""}
            onChange={e=>update(index,{price:Number(e.target.value)})}/></label>
          <label>每位會員上限（留空不限）<input className={field} type="number" min={1} max={100}
            value={tier.perMember??""} onChange={e=>update(index,{perMember:e.target.value?Number(e.target.value):null})}/></label>
        </div>
        {tier.poolActivityId&&<p>沿用舊版獎池 {pools.find(pool=>pool.id===tier.poolActivityId)?.name??tier.poolActivityId}。</p>}
        {tier.prizes&&<>
          <p className="font-semibold text-[#81152f]">本級距獎項</p>
          {tier.prizes.map((prize,i)=><div key={i} className="grid items-end gap-2 rounded-lg border border-[#ebdbb8] p-3 sm:grid-cols-2 xl:grid-cols-5">
            <label>獎項名稱<input className={field} value={prize.name} maxLength={100} onChange={e=>updatePrize(index,i,{name:e.target.value})}/></label>
            <label>課程實付百分比（%）<input className={field} type="number" min={1} max={99} value={prize.policy.amount?100-prize.policy.amount:""}
              onChange={e=>updatePrize(index,i,{policy:{...prize.policy,amount:e.target.value?100-Number(e.target.value):0}})}/></label>
            <label>庫存<input className={field} type="number" min={1} max={999999} value={prize.stock||""}
              onChange={e=>updatePrize(index,i,{stock:Number(e.target.value)})}/></label>
            <label>權重<input className={field} type="number" min={1} max={999999} value={prize.weight||""}
              onChange={e=>updatePrize(index,i,{weight:Number(e.target.value)})}/></label>
            <button type="button" className="underline" disabled={tier.prizes?.length===1}
              onClick={()=>update(index,{prizes:tier.prizes?.filter((_,j)=>i!==j)})}>移除獎項</button>
          </div>)}
          <button type="button" className="underline" disabled={tier.prizes.length>=50}
            onClick={()=>update(index,{prizes:[...(tier.prizes??[]),newPrize()]})}>＋ 新增獎項</button>
        </>}
        <div><button type="button" className="underline" disabled={tiers.length===1}
          onClick={()=>onChange(tiers.filter((_,i)=>i!==index))}>刪除此級距</button></div>
      </details>)}
      <button type="button" className="underline" disabled={tiers.length>=20} onClick={()=>onChange([...tiers,newTier()])}>＋ 新增級距</button>
      {validation&&"error" in validation&&<p role="status">{validation.error}</p>}
      <details><summary className="cursor-pointer">進階 · 試算級距</summary>
      <label className="block">試算預計儲值金額（元）<input className={field} inputMode="numeric" value={sample}
        onChange={e=>setSample(e.target.value.replace(/[^0-9]/g,""))}/></label>
      {sample&&<div role="status">{validation&&"tiers" in validation
        ? matched ? <><p>符合「{matched.name}」・一次應收 NT$ {(Number(sample)+matched.price).toLocaleString("zh-TW")}（儲值 NT$ {Number(sample).toLocaleString("zh-TW")} 全額入帳＋福袋 NT$ {matched.price.toLocaleString("zh-TW")}）</p>
          {matched.prizes?.map((prize,i)=><p key={i}>{prize.name}・抽中後課程 {((100-prize.policy.amount)/10).toLocaleString("zh-TW")} 折（只用於課程，該筆儲值金用完失效）</p>)}</>
          : "沒有符合的級距。"
        : "請先補齊並修正級距設定。"}</div>}
      </details>
    </>}
  </details>;
}

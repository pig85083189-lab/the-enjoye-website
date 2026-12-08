"use client";

import { useEffect, useState, type FormEvent } from "react";
import { formatTwd } from "@/lib/commerce/money";

type Tender = "CASH"|"CARD"|"TRANSFER"|"OTHER"|"STORED_VALUE";
type Choice = {id:string;name:string;saving:number;stackable:boolean;remaining?:number};
type Line = {id:string;name:string;regular:number;awards:Choice[]};
type Payment = {method:Tender;amount:number};
type Attempt = { checkoutId:string;selections:{lineId:string;awardId:string}[];total:number;payments:Payment[];confirmed:true };
const methods={CASH:"現金",CARD:"刷卡",TRANSFER:"轉帳",OTHER:"其他",STORED_VALUE:"儲值金"} as const;
const url="/api/staff/commerce/checkout";

async function post(data:object) {
  const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
  return {response,data:await response.json()};
}
export default function TreatmentActivityAwards({draftId,revision,onActive,onCompleted,kind="award",locked=false}:{
  kind?:"award"|"package";locked?:boolean;draftId:string;revision:string;onActive:(active:boolean)=>void;onCompleted:(id:string)=>void;
}) {
  const packageMode=kind==="package";
  const key=(packageMode?"package-component-checkout:":"activity-treatment-checkout:")+draftId;
  const [lines,setLines]=useState<Line[]>([]);
  const [selections,setSelections]=useState<Record<string,string>>({});
  const [tender,setTender]=useState<Tender>("CASH");
  const [second,setSecond]=useState<Tender|"">("");
  const [first,setFirst]=useState("");
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [attempt,setAttempt]=useState<Attempt|null>(null);

  useEffect(()=>{
    let cancelled=false;
    try{
      const remembered=sessionStorage.getItem(key);
      if(remembered){setAttempt(JSON.parse(remembered));onActive(true);}
    }catch{setNotice("無法讀取原收款狀態，請先查核交易。");onActive(true);}
    void post({action:packageMode?"package_component_quote":"activity_award_quote",draftId}).then(({response,data})=>{
      if(!cancelled&&response.ok&&data.available&&Array.isArray(data.lines))
        setLines(packageMode?data.lines.map((line:{id:string;name:string;regular:number;rights:{
          entitlement_id:string;name:string;package_name:string;remaining:number}[]})=>({...line,
          awards:line.rights.map(right=>({id:right.entitlement_id,name:right.package_name+" · "+right.name,
            saving:line.regular,stackable:true,remaining:right.remaining}))})):data.lines);
    }).catch(()=>{});
    return ()=>{cancelled=true;};
  },[draftId,key,onActive,packageMode,revision]);

  const chosen=lines.flatMap(line=>{
    const award=line.awards.find(item=>item.id===selections[line.id]);
    return award?[{lineId:line.id,awardId:award.id,saving:award.saving,stackable:award.stackable}]:[];
  });
  const subtotal=lines.reduce((sum,line)=>sum+line.regular,0);
  const saving=chosen.reduce((sum,choice)=>sum+choice.saving,0);
  const total=subtotal-saving;
  const split=total>1?second:"";
  const firstAmount=Number(first);
  const validPayment=!split||(split!==tender&&Number.isInteger(firstAmount)&&firstAmount>0&&firstAmount<total);
  const validAwards=chosen.length===1||(chosen.length>1&&chosen.every(award=>award.stackable));

  async function submit(event:FormEvent) {
    event.preventDefault();
    if(locked||busy||(!attempt&&(!confirmed||!validPayment||!validAwards)))return;
    const pending: Attempt=attempt??{
      checkoutId:crypto.randomUUID(),selections:chosen.map(({lineId,awardId})=>({lineId,awardId})),total,confirmed:true,
      payments:total===0?[]:split?[{method:tender,amount:firstAmount},{method:split,amount:total-firstAmount}]:[{method:tender,amount:total}],
    };
    setBusy(true);setNotice("");
    try{
      sessionStorage.setItem(key,JSON.stringify(pending));
      setAttempt(pending);onActive(true);
      const {response,data}=await post({action:"settle",draftId,expectedUpdatedAt:revision,
        ...(packageMode?{packageComponents:{...pending,selections:pending.selections.map(({lineId,awardId})=>({lineId,entitlementId:awardId}))}}
          :{activityAward:pending})});
      if(response.ok&&data.bundle?.transaction?.id){
        sessionStorage.removeItem(key);setAttempt(null);onActive(false);onCompleted(data.bundle.transaction.id);
        return;
      }
      if(data.state==="rejected"){
        sessionStorage.removeItem(key);setAttempt(null);setConfirmed(false);setSelections({});onActive(false);
      }
      setNotice(data.message||"交易待確認，請用原結帳單重試，勿再次收款。");
    }catch{
      setNotice("無法確認交易結果，請用原結帳單查核。");
    }finally{setBusy(false);}
  }

  if((locked&&!attempt)||(!lines.length&&!attempt&&!notice))return null;
  return <form onSubmit={submit} className="space-y-3 rounded-2xl border border-[#ebdbb8] bg-[#faf5ed] p-3 text-sm text-[#472931]">
    <h3 className="font-semibold text-[#81152f]">{packageMode?"會員可用套票及加購":"會員可用中獎權益"}</h3>
    {!attempt&&<fieldset disabled={busy||locked} className="space-y-2">
      {lines.filter(line=>line.awards.length).map(line=><label key={line.id} className="block">
        {line.name} · 原價 {formatTwd(line.regular)}
        <select className="mt-1 block w-full rounded-lg border bg-white p-2" value={selections[line.id]??""} onChange={event=>{
          const next={...selections,[line.id]:event.target.value};
          setSelections(next);setConfirmed(false);onActive(Object.values(next).some(Boolean));
        }}>
          <option value="">{packageMode?"正常收費":"不使用優惠"}</option>
          {line.awards.map(award=><option key={award.id} value={award.id}
            disabled={!packageMode&&Object.entries(selections).some(([id,value])=>id!==line.id&&value===award.id)}>
            {award.name} · {packageMode?`剩餘 ${award.remaining} 次`:`成交價 ${formatTwd(line.regular-award.saving)}`}
          </option>)}
        </select>
      </label>)}
      {chosen.length>0&&<>
        <p>原價 {formatTwd(subtotal)} · 省下 {formatTwd(saving)} · 應收 {formatTwd(total)}</p>
        {!validAwards&&<p>所選優惠無法併用。</p>}
        {total>0&&<label className="block">第一種付款方式<select className="ml-2 rounded-lg border bg-white p-2"
          value={tender} onChange={event=>{setTender(event.target.value as Tender);setConfirmed(false);}}>
          {Object.entries(methods).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>}
        {total>1&&<label className="block">第二種付款方式<select className="ml-2 rounded-lg border bg-white p-2"
          value={split} onChange={event=>{setSecond(event.target.value as Tender|"");setConfirmed(false);}}>
          <option value="">單一付款方式</option>
          {Object.entries(methods).filter(([value])=>value!==tender).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>}
        {split&&<label className="block">第一筆付款金額<input type="number" min={1} max={total-1} value={first}
          className="ml-2 w-24 rounded-lg border bg-white p-2"
          onChange={event=>{setFirst(event.target.value);setConfirmed(false);}}/>
          <span className="block">第二筆 {formatTwd(Math.max(0,total-firstAmount))}</span>
        </label>}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/>
          {total===0?"已確認此筆應收為零":"已確認收款明細及金額"}
        </label>
      </>}
    </fieldset>}
    {notice&&<p role="status">{notice}</p>}
    {(attempt||chosen.length>0)&&<button className="rounded-lg bg-[#81152f] px-4 py-2 font-semibold text-white disabled:opacity-50"
      type="submit" disabled={locked||busy||(!attempt&&(!confirmed||!validPayment||!validAwards))}>
      {attempt?"以原交易核對付款與核銷":packageMode?"確認收款並使用套票":"確認收款並使用中獎權益"}
    </button>}
  </form>;
}

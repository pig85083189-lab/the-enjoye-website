"use client";

import { useState } from "react";
import { formatTwd } from "@/lib/commerce/money";

type Refund = {
 id:string; member_id:string; location_id:string; unit_id?:string; bag_ordinal?:number; request_id:string; member_name:string;
 state:string; target:string; reason:string; explanation:string; requested_by:string; requested_at:string;
 bag_number:string; product_number:string|null; original_number:string; received:number; remaining:number; methods:string;
 amount:number; drawn_at:string|null; redeemed:boolean; prize_name:string|null; discount:string|null;
 items:{name:string;quantity:number}[]; review_note:string|null; completed_at:string|null; method:string|null; evidence:string|null;
};
const path="/api/staff/products/receipts";
const states:Record<string,string>={pending:"待主管審查",approved:"已核准，等待退款",rejected:"不核准",completed:"已完成退款",exception:"退款異常待處理"};
const reasons:Record<string,string>={ordinary:"一般申請",operator_error:"操作錯誤",legal_exception:"依法退款例外"};
const field="w-full min-w-0 rounded-lg border border-[#e7dcd2] bg-white px-2 py-2 text-sm";
const button="min-h-10 rounded-lg border border-[#e7dcd2] px-3 py-2 text-sm disabled:opacity-40";
const date=(value:string)=>new Date(value).toLocaleString("zh-TW",{timeZone:"Asia/Taipei"});

export function OilRefundReview({organizationId,activity}:{organizationId:string;activity:string}) {
 const [rows,setRows]=useState<Refund[]|null>(null);
 const [search,setSearch]=useState("");
 const [day,setDay]=useState("");
 const [state,setState]=useState("");
 const [offset,setOffset]=useState(0);
 const [selected,setSelected]=useState<string|null>(null);
 const [note,setNote]=useState("");
 const [method,setMethod]=useState("CASH");
 const [evidence,setEvidence]=useState("");
 const [confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");

 async function load(next:number) {
   const query=new URLSearchParams({organizationId,oilRefundActivity:activity,search,day,state,offset:String(next)});
   const response=await fetch(path+"?"+query,{cache:"no-store"});
   const result=await response.json();
   if(!response.ok)throw Error(result.error||"退款清單暫時無法查詢");
   setRows(result.refunds);
   setOffset(next);
 }
 async function run(action:()=>Promise<void>) {
   if(busy)return;
   setBusy(true);setMessage("");
   try{await action();}
   catch(error){setMessage(error instanceof Error ? error.message : "操作結果待確認");}
   finally{setBusy(false);}
 }
 async function update(row:Refund,refundAction:string) {
   const response=await fetch(path,{
     method:"POST",headers:{"Content-Type":"application/json"},
     body:JSON.stringify({organizationId,locationId:row.location_id,customerId:row.member_id,
       action:"oilRefund",refundAction,bagRequestId:row.request_id,unitId:row.unit_id,refundId:row.id,
       note,amountMinor:row.amount,method,evidence}),
   });
   const result=await response.json();
   if(!response.ok)throw Error(result.error||"請查詢原退款紀錄確認結果");
   setSelected(null);setNote("");setEvidence("");setConfirmed(false);
   await load(offset);
   setMessage(states[result.state]||"退款紀錄已更新");
 }

 return <details className="space-y-3 rounded-xl border border-[#e7dcd2] bg-[#fbf5ee] p-4">
   <summary className="cursor-pointer font-semibold text-[#81152f]">精油自由福袋退款審查</summary>
   <form onSubmit={e=>{e.preventDefault();void run(()=>load(0));}} className="grid gap-2 sm:grid-cols-2">
     <label>會員姓名／交易編號<input className={field} maxLength={100} value={search} onChange={e=>setSearch(e.target.value)}/></label>
     <label>申請日期（台灣時間）<input className={field} type="date" value={day} onChange={e=>setDay(e.target.value)}/></label>
     <label>退款狀態<select className={field} value={state} onChange={e=>setState(e.target.value)}>
       <option value="">全部</option>{Object.entries(states).map(([id,label])=><option key={id} value={id}>{label}</option>)}
     </select></label>
     <button className={button} disabled={busy}>查詢退款紀錄</button>
   </form>
   {rows?.length===0 && <p>沒有符合條件的精油福袋退款。</p>}
   {rows?.map(row=><article key={row.id} className="space-y-2 break-words rounded-lg border border-[#e7dcd2] bg-white p-3 text-sm">
     <h3 className="font-semibold text-[#81152f]">{row.member_name} · {states[row.state]}</h3>
     <p>{row.target==="bag"?"福袋":"商品"}退款申請 {formatTwd(row.amount)} · {reasons[row.reason]}</p>
     <p>福袋收據 {row.bag_number}{row.bag_ordinal && " · 第 "+row.bag_ordinal+" 袋"} {row.product_number && "· 商品收據 "+row.product_number}</p>
     <p>原收據 {row.original_number} · {row.methods} {formatTwd(row.received)} · 尚可退款 {formatTwd(row.remaining)}</p>
     <p>{row.drawn_at ? "已抽獎" : "尚未抽獎"}{row.prize_name && " · "+row.prize_name}
       {row.discount && " · "+(100-Number(row.discount))/10+" 折"} · {row.redeemed?"已核銷":"尚未核銷"}</p>
     {row.items.map((item,index)=><p key={index}>{item.name} × {item.quantity}</p>)}
     <p>申請人 {row.requested_by} · {date(row.requested_at)}</p>
     <p>{row.explanation}</p>
     {row.review_note && <p>主管審查說明 {row.review_note}</p>}
     {row.completed_at && <p>{row.method} · {date(row.completed_at)} · 退款編號 {row.id} · 付款證據 {row.evidence}</p>}
     {["pending","approved","exception"].includes(row.state) && <button type="button" className={button} disabled={busy} onClick={()=>{
       setSelected(row.id);setNote("");setEvidence("");setConfirmed(false);
     }}>處理退款</button>}
     {selected===row.id && <div className="space-y-2 border-t pt-2">
       <label className="block">主管說明<textarea className={field} maxLength={500} value={note} onChange={e=>setNote(e.target.value)}/></label>
       {row.state==="pending" ? <>
         <button type="button" className={button} disabled={busy||!note.trim()} onClick={()=>void run(()=>update(row,"approve"))}>核准，等待退款</button>
         <button type="button" className={button} disabled={busy||!note.trim()} onClick={()=>void run(()=>update(row,"reject"))}>拒絕退款</button>
       </> : <>
         <label className="block">實際退款方式<select className={field} value={method} onChange={e=>setMethod(e.target.value)}>
           <option value="CASH">現金</option><option value="CARD">刷卡</option><option value="TRANSFER">轉帳</option><option value="OTHER">其他</option>
         </select></label>
         <label className="block">退款證據或參考編號<input className={field} maxLength={200} value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
         <label className="block"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> 已實際退還 {formatTwd(row.amount)}</label>
         <button type="button" className={button} disabled={busy||!confirmed||!note.trim()||!evidence.trim()}
           onClick={()=>void run(()=>update(row,"complete"))}>登錄實際退款完成</button>
         {row.state==="approved" && <button type="button" className={button} disabled={busy||!note.trim()}
           onClick={()=>void run(()=>update(row,"exception"))}>標記退款異常</button>}
       </>}
     </div>}
   </article>)}
   {rows && <div className="flex gap-2">
     <button type="button" className={button} disabled={busy||offset===0} onClick={()=>void run(()=>load(offset-25))}>上一頁</button>
     <button type="button" className={button} disabled={busy||rows.length<25||offset>=10000} onClick={()=>void run(()=>load(offset+25))}>下一頁</button>
   </div>}
   {message && <p role="status">{message}</p>}
 </details>;
}

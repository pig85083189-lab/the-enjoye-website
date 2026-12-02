import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { readConsultationCustomer } from "@/lib/live-consultation/member-profile";
export const dynamic = "force-dynamic";
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(req:Request){
 const auth=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(auth.status!=="ok"||!auth.membership.isActive||!["OWNER","MANAGER"].includes(auth.membership.role))return reply({error:"無查詢權限"},403);
 if(req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"來源驗證失敗"},403);
 const raw=await req.text();
 if(raw.length>12000)return reply({error:"條件過長"},400);
 let input:any;
 try{input=JSON.parse(raw)}catch{return reply({error:"格式錯誤"},400)}
 if(!input||typeof input!=="object")return reply({error:"格式錯誤"},400);
 const quick=input.mode==="快速選擇";
 if(quick&&input.aud!=="全部會員")return reply({error:"此快速條件尚未串接正式資料"},422);
 if(!quick&&input.mode!=="進階篩選")return reply({error:"無效模式"},400);
 const rules=quick?[]:input.rules;
 if(!Array.isArray(rules)||rules.length>10||(!quick&&rules.length===0)||(!quick&&!["符合全部條件","符合任一條件"].includes(input.logic)))return reply({error:"無效條件"},400);
 for(const r of rules){
 if(!r||!["生日月份","未回訪天數"].includes(r.kind))return reply({error:"此條件尚未完成正式資料驗證"},422);
 if(r.kind==="生日月份"&&!["當月生日","下個月生日"].includes(r.value))return reply({error:"生日條件無效"},400);
 if(r.kind==="未回訪天數"&&(typeof r.value!=="string"||!/^\d{1,5}$/.test(r.value)||!["大於或等於","小於或等於","等於"].includes(r.op)))return reply({error:"天數條件無效"},400);
 }
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫暫時無法使用"},503);
 try{
 const links=await db.from("member_line_customer_links").select("line_subject_hash").eq("organization_id",org).not("verified_at","is",null).limit(501);
 if(links.error||links.data.length>500)throw Error("lookup unavailable");
 const ids=new Set<string>();let count=0;
 const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
 const month=Number(today.slice(5,7));
 for(const link of links.data){
 const identity=await readConsultationCustomer(db,org,link.line_subject_hash,true);
 if(identity.status!=="verified"||ids.has(identity.customer.id))continue;
 ids.add(identity.customer.id);
 const customer=await db.from("customers").select("birthday,last_visit_date").eq("organization_id",org).eq("id",identity.customer.id).eq("status","ACTIVE").single();
 if(customer.error)throw Error("customer unavailable");
 const results=rules.map(r=>{
 if(r.kind==="生日月份")return !!customer.data.birthday&&Number(String(customer.data.birthday).slice(5,7))===(r.value==="當月生日"?month:month%12+1);
 if(!customer.data.last_visit_date)return false;
 const days=Math.floor((Date.parse(today)-Date.parse(String(customer.data.last_visit_date).slice(0,10)))/86400000);
 if(!Number.isFinite(days)||days<0)return false;
 const n=Number(r.value);return r.op==="等於"?days===n:r.op==="小於或等於"?days<=n:days>=n;
 });
 if(quick||(input.logic==="符合全部條件"?results.every(Boolean):results.some(Boolean)))count++;
 }
 return reply({count,scope:"已驗證且有效的綁定會員",pushReady:false});
 }catch{return reply({error:"會員查詢暫時無法完成，請稍後再試"},503)}
}

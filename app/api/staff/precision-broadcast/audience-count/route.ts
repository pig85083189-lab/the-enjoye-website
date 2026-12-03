import { memberBroadcastAudience } from "@/lib/member-broadcast/campaigns";
import { courseBookingCatalog, COURSE_BOOKING_ORG } from "@/lib/course-cms/access";
import { readCareEvents } from "@/lib/precision-broadcast/care-source";
import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { readConsultationCustomer } from "@/lib/live-consultation/member-profile";
export const dynamic = "force-dynamic";
const packageKinds=["套票剩餘堂數","套票到期天數","套票狀況"];
const financial=["累積消費金額","指定期間消費金額","單筆消費金額","累積消費次數","會員點數"];
const periods=["本月","最近 30 天","最近 90 天","最近半年","最近一年"];
const compare=(v:number,r:{op:string;value:string})=>r.op==="等於"?v===Number(r.value):r.op==="小於或等於"?v<=Number(r.value):v>=Number(r.value);
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function GET(){
 const auth=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(auth.status!=="ok"||!auth.membership.isActive||!["OWNER","MANAGER"].includes(auth.membership.role))return reply({error:"無查詢權限"},403);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const booking=courseBookingCatalog();if(!booking)return reply({error:"正式課程連線尚未設定"},503);
 const s=await booking.from("services").select("id,name").eq("organization_id",COURSE_BOOKING_ORG).neq("id","bd4c1822-5375-48b6-a4f4-dd231da10ef2").order("name").limit(501);
 if(s.error||s.data.length>500)return reply({error:"課程清單無法讀取"},503);
 const links=await db.from("member_line_customer_links").select("line_subject_hash").eq("organization_id",org).not("verified_at","is",null).limit(501);
 if(links.error||links.data.length>500)return reply({error:"會員清單無法讀取"},503);
 const members=new Map<string,{id:string;name:string}>();
 try{
 for(const link of links.data){
 const identity=await readConsultationCustomer(db,org,link.line_subject_hash,true);
 if(identity.status==="verified")members.set(identity.customer.id,{id:identity.customer.id,name:identity.customer.full_name||identity.customer.preferred_name||"會員"});
 }
 }catch{return reply({error:"會員清單無法讀取"},503)}
 return reply({services:s.data,members:Array.from(members.values())});
}
export async function POST(req:Request){
 const auth=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(auth.status!=="ok"||!auth.membership.isActive||!["OWNER","MANAGER"].includes(auth.membership.role))return reply({error:"無查詢權限"},403);
 if(req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"來源驗證失敗"},403);
 const raw=await req.text();
 if(raw.length>12000)return reply({error:"條件過長"},400);
 let input:any;
 try{input=JSON.parse(raw)}catch{return reply({error:"格式錯誤"},400)}
 if(!input||typeof input!=="object")return reply({error:"格式錯誤"},400);
 const broadcastCommand: unknown = input.broadcast;
 const quickRules:Record<string,{kind:string;op:string;value:string;period:string}>={"諮詢未預約顧客":{kind:"預約狀況",op:"等於",value:"諮詢後未預約",period:"本月"},"久未回訪顧客":{kind:"未回訪天數",op:"大於或等於",value:"30",period:"本月"},"持有套票顧客":{kind:"套票狀況",op:"等於",value:"持有套票",period:"本月"},"當月生日會員":{kind:"生日月份",op:"等於",value:"當月生日",period:"本月"}};
 const care=input.mode==="快速選擇"&&input.aud==="今日待關懷顧客";
 const selected=input.mode==="快速選擇"&&input.aud==="指定會員";
 if(selected&&(!Array.isArray(input.memberIds)||input.memberIds.length<1||input.memberIds.length>500||input.memberIds.some((id:unknown)=>typeof id!=="string"||!/^[0-9a-f-]{36}$/i.test(id))))return reply({error:"請選擇有效會員"},400);
 const selectedIds=new Set<string>(selected?input.memberIds:[]);
 if(input.mode==="快速選擇"&&input.aud!=="全部會員"&&!selected&&!care){
 if(typeof input.aud!=="string"||!Object.prototype.hasOwnProperty.call(quickRules,input.aud))return reply({error:"此快速條件尚未串接正式資料"},422);
 input={mode:"進階篩選",logic:"符合全部條件",rules:[quickRules[input.aud]]};
 }
 const quick=input.mode==="快速選擇";
 if(!quick&&input.mode!=="進階篩選")return reply({error:"無效模式"},400);
 const rules=quick?[]:input.rules;
 if(!Array.isArray(rules)||rules.length>10||(!quick&&rules.length===0)||(!quick&&!["符合全部條件","符合任一條件"].includes(input.logic)))return reply({error:"無效條件"},400);
 for(const r of rules){
 if(!r||!["生日月份","未回訪天數",...financial,...packageKinds,"儲值金餘額","曾做過指定療程","從未做過指定療程","加入會員天數","指定期間到店次數","預約狀況"].includes(r.kind))return reply({error:"此條件尚未完成正式資料驗證"},422);
 if(r.kind==="預約狀況"&&!["尚未預約","已有預約","諮詢後未預約"].includes(r.value))return reply({error:"預約條件無效"},422);
 if(r.kind.includes("指定療程")&&(typeof r.value!=="string"||!/^[0-9a-f-]{36}$/i.test(r.value)))return reply({error:"請選擇正式課程"},400);
 if(["加入會員天數","指定期間到店次數"].includes(r.kind)&&(typeof r.value!=="string"||!/^\d{1,5}$/.test(r.value)||!["大於或等於","小於或等於","等於"].includes(r.op)||(r.kind==="指定期間到店次數"&&!periods.includes(r.period))))return reply({error:"日期條件無效"},400);
 if(r.kind==="生日月份"&&!["當月生日","下個月生日"].includes(r.value))return reply({error:"生日條件無效"},400);
 if(r.kind==="套票狀況"&&!["持有套票","已使用完畢","即將到期"].includes(r.value))return reply({error:"套票條件無效"},400);
 if(["套票剩餘堂數","套票到期天數","儲值金餘額"].includes(r.kind)&&(typeof r.value!=="string"||!/^\d{1,9}(\.\d{1,2})?$/.test(r.value)||!["大於或等於","小於或等於","等於"].includes(r.op)||(r.kind!=="儲值金餘額"&&!Number.isInteger(Number(r.value)))))return reply({error:"餘額條件無效"},400);
 if(financial.includes(r.kind)&&(typeof r.value!=="string"||!/^\d{1,9}(\.\d{1,2})?$/.test(r.value)||!["大於或等於","小於或等於","等於"].includes(r.op)||(!r.kind.includes("金額")&&!Number.isInteger(Number(r.value)))||(r.kind==="指定期間消費金額"&&!periods.includes(r.period))))return reply({error:"財務條件無效"},400);
 if(r.kind==="未回訪天數"&&(typeof r.value!=="string"||!/^\d{1,5}$/.test(r.value)||!["大於或等於","小於或等於","等於"].includes(r.op)))return reply({error:"天數條件無效"},400);
 }
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫暫時無法使用"},503);
 try{
 if(quick&&input.aud==="全部會員"){
 const profiles=await db.from("line_member_profiles").select("id,line_subject_hash,display_name").order("id").limit(501);
 if(profiles.error||profiles.data.length>500)throw Error("member profiles unavailable");
 const matches:{id:string;name:string;binding:string;hash:string}[]=[];
 const seen=new Set<string>();
 for(const profile of profiles.data){
 if(!profile.line_subject_hash||seen.has(profile.line_subject_hash))continue;
 seen.add(profile.line_subject_hash);
 const identity=await readConsultationCustomer(db,org,profile.line_subject_hash,true);
 matches.push({id:profile.id,hash:profile.line_subject_hash,name:identity.status==="verified"?(identity.customer.full_name||identity.customer.preferred_name||profile.display_name||"會員"):(profile.display_name||"會員"),binding:identity.status==="verified"?"已驗證綁定":"尚未通過顧客綁定驗證"});
 }
 return await memberBroadcastAudience(db,auth.membership.id,matches,"會員網站 LINE 帳號",broadcastCommand);
 }
 const courseRules=rules.filter(r=>r.kind.includes("指定療程"));
 if(courseRules.length){
 const booking=courseBookingCatalog();if(!booking)return reply({error:"正式課程連線尚未設定"},503);
 for(const r of courseRules){
 const s=await booking.from("services").select("id,name,app_id").eq("organization_id",COURSE_BOOKING_ORG).eq("id",r.value).neq("id","bd4c1822-5375-48b6-a4f4-dd231da10ef2").maybeSingle();
 if(s.error||!s.data)return reply({error:"找不到正式課程"},422);
 const local=await db.from("services").select("id,name,app_id").eq("organization_id",org).eq("id",r.value).maybeSingle();
 if(local.error)throw Error("service mapping unavailable");
 if(local.data&&(local.data.name!==s.data.name||local.data.app_id!==s.data.app_id))return reply({error:"此課程的歷史療程對應尚待確認，暫不提供篩選結果"},409);
 }
 }
 const links=await db.from("member_line_customer_links").select("line_subject_hash,created_at").eq("organization_id",org).not("verified_at","is",null).limit(501);
 if(links.error||links.data.length>500)throw Error("lookup unavailable");
 const ids=new Set<string>();const matches:{id:string;name:string;binding:string;hash:string}[]=[];
 const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
 const month=Number(today.slice(5,7));
 for(const link of links.data){
 const identity=await readConsultationCustomer(db,org,link.line_subject_hash,true);
 if(identity.status!=="verified"||ids.has(identity.customer.id))continue;
 ids.add(identity.customer.id);
 if(selected&&!selectedIds.has(identity.customer.id))continue;
 const customer=await db.from("customers").select("birthday,last_visit_date").eq("organization_id",org).eq("id",identity.customer.id).eq("status","ACTIVE").single();
 if(customer.error)throw Error("customer unavailable");
 if(care){
 const events=await readCareEvents(db,org,identity.customer.id,customer.data.last_visit_date,new Date().toISOString(),link.line_subject_hash);
 if(events.length)matches.push({id:identity.customer.id,hash:link.line_subject_hash,name:identity.customer.full_name||identity.customer.preferred_name||"會員",binding:"已驗證綁定"});
 continue;
 }
 const spendNeeded=rules.some(r=>financial.includes(r.kind)&&r.kind!=="會員點數");
 const pointsNeeded=rules.some(r=>r.kind==="會員點數");
 let spending:{amount:number;date:string}[]=[];
 let points=0;
 if(spendNeeded){
 const tx=await db.from("transactions").select("id,total_minor,completed_at,transaction_items(type)").eq("organization_id",org).eq("customer_id",identity.customer.id).eq("status","COMPLETED").eq("currency","TWD").is("voided_at",null).limit(1001);
 if(tx.error||tx.data.length>1000)throw Error("transactions unavailable");
 for(const t of tx.data){
 const items=t.transaction_items as unknown as {type:string}[];
 if(!Array.isArray(items)||!items.length)continue;
 if(items.some(i=>!["SERVICE","CUSTOM","PRODUCT","PACKAGE_PURCHASE"].includes(i.type)))throw Error("unverified transaction type");
 const amount=Number(t.total_minor);
 if(!Number.isSafeInteger(amount)||amount<0||!t.completed_at)throw Error("invalid transaction");
 if(amount>0)spending.push({amount,date:t.completed_at});
 }
 }
 if(pointsNeeded){
 const p=await db.from("member_points_accounts").select("balance").eq("organization_id",org).eq("customer_id",identity.customer.id).maybeSingle();
 if(p.error)throw Error("points unavailable");
 points=Number(p.data?.balance??0);if(!Number.isSafeInteger(points))throw Error("invalid points");
 }
 let packages:{balance:number;days:number|null;active:boolean}[]=[];
 let wallet=0;
 if(rules.some(r=>packageKinds.includes(r.kind))){
 const p=await db.from("customer_packages").select("id,status,expires_at").eq("organization_id",org).eq("customer_id",identity.customer.id).limit(501);
 if(p.error||p.data.length>500)throw Error("packages unavailable");
 for(const row of p.data){
 if(row.status!=="ACTIVE"&&!rules.some(r=>r.kind==="套票狀況"&&r.value==="已使用完畢"))continue;
 const b=await db.from("package_ledger_balances").select("ledger_balance").eq("organization_id",org).eq("customer_package_id",row.id).maybeSingle();
 if(b.error||!b.data)throw Error("package ledger unavailable");
 const balance=Number(b.data.ledger_balance);
 if(!Number.isSafeInteger(balance)||balance<0)throw Error("invalid package balance");
 const days=row.expires_at?Math.ceil((Date.parse(row.expires_at)-Date.now())/86400000):null;
 if(days!==null&&!Number.isFinite(days))throw Error("invalid expiry");
 packages.push({balance,days,active:row.status==="ACTIVE"&&(days===null||Date.parse(row.expires_at)>Date.now())});
 }
 }
 if(rules.some(r=>r.kind==="儲值金餘額")){
 const a=await db.from("stored_value_accounts").select("id").eq("organization_id",org).eq("customer_id",identity.customer.id).eq("status","ACTIVE").limit(2);
 if(a.error||a.data.length>1)throw Error("wallet identity unavailable");
 if(a.data.length){
 const b=await db.from("stored_value_ledger_balances").select("ledger_balance_minor").eq("organization_id",org).eq("account_id",a.data[0].id).eq("customer_id",identity.customer.id).maybeSingle();
 if(b.error||!b.data)throw Error("wallet ledger unavailable");
 wallet=Number(b.data.ledger_balance_minor);if(!Number.isSafeInteger(wallet)||wallet<0)throw Error("invalid wallet");
 }
 }
 let visits:{service_id:string;completed_at:string;appointment_id:string|null;id:string}[]=[];
 if(rules.some(r=>r.kind.includes("指定療程")||r.kind==="指定期間到店次數")){

 const t=await db.from("treatments").select("id,service_id,completed_at,appointment_id").eq("organization_id",org).eq("customer_id",identity.customer.id).eq("status","COMPLETED").not("completed_at","is",null).limit(1001);
 if(t.error||t.data.length>1000)throw Error("visits unavailable");
 visits=t.data;
 }
 let hasBooking=false;
 let bookingIdentity:Awaited<ReturnType<typeof readConsultationCustomer>>|null=null;
 const bookingDb=rules.some(r=>r.kind==="預約狀況")?courseBookingCatalog():null;
 if(rules.some(r=>r.kind==="預約狀況")){
 const a=await db.from("appointments").select("id").eq("organization_id",org).eq("customer_id",identity.customer.id).eq("status","BOOKED").gte("starts_at",new Date().toISOString()).limit(1);
 if(a.error)throw Error("appointments unavailable");
 hasBooking=a.data.length>0;
 if(!bookingDb)throw Error("official booking unavailable");
 bookingIdentity=await readConsultationCustomer(bookingDb,COURSE_BOOKING_ORG,link.line_subject_hash,false);
 if(bookingIdentity.status==="invalid")throw Error("booking identity unavailable");
 if(bookingIdentity.status==="verified"){
 const official=await bookingDb.from("appointments").select("id").eq("organization_id",COURSE_BOOKING_ORG).eq("customer_id",bookingIdentity.customer.id).eq("status","BOOKED").gte("starts_at",new Date().toISOString()).limit(1);
 if(official.error)throw Error("official appointments unavailable");
 hasBooking=hasBooking||official.data.length>0;
 }
 }
 let consultationUnbooked=false;
 if(rules.some(r=>r.kind==="預約狀況"&&r.value==="諮詢後未預約")){
 const conversation=await db.from("live_consultation_conversations").select("completed_at").eq("organization_id",org).eq("line_subject_hash",link.line_subject_hash).eq("status","completed").not("completed_at","is",null).order("completed_at",{ascending:false}).limit(1).maybeSingle();
 if(conversation.error)throw Error("consultation unavailable");
 if(conversation.data?.completed_at){
 const booking=await db.from("appointments").select("id").eq("organization_id",org).eq("customer_id",identity.customer.id).neq("status","CANCELLED").gte("created_at",conversation.data.completed_at).limit(1);
 if(booking.error)throw Error("booking unavailable");
 consultationUnbooked=booking.data.length===0;
 if(consultationUnbooked&&bookingDb&&bookingIdentity?.status==="verified"){
 const official=await bookingDb.from("appointments").select("id").eq("organization_id",COURSE_BOOKING_ORG).eq("customer_id",bookingIdentity.customer.id).neq("status","CANCELLED").gte("created_at",conversation.data.completed_at).limit(1);
 if(official.error)throw Error("official booking history unavailable");
 consultationUnbooked=official.data.length===0;
 }
 }
 }
 const results=rules.map(r=>{
 if(r.kind==="預約狀況")return r.value==="諮詢後未預約"?consultationUnbooked:r.value==="已有預約"?hasBooking:!hasBooking;

 if(r.kind==="曾做過指定療程")return visits.some(t=>t.service_id===r.value);
 if(r.kind==="從未做過指定療程")return !visits.some(t=>t.service_id===r.value);
 if(r.kind==="加入會員天數"){const days=Math.floor((Date.now()-Date.parse(link.created_at))/86400000);return Number.isFinite(days)&&days>=0&&compare(days,r);}
 if(r.kind==="指定期間到店次數"){
 const start=Date.parse(today+"T00:00:00+08:00");
 const cutoff=r.period==="本月"?Date.parse(today.slice(0,7)+"-01T00:00:00+08:00"):start-({"最近 30 天":29,"最近 90 天":89,"最近半年":182,"最近一年":364}[r.period as string]??0)*86400000;
 return compare(new Set(visits.filter(t=>Date.parse(t.completed_at)>=cutoff).map(t=>t.appointment_id??t.id)).size,r);
 }

 if(r.kind==="儲值金餘額")return compare(wallet/100,r);
 if(r.kind==="套票剩餘堂數")return packages.some(p=>p.active&&p.balance>0&&compare(p.balance,r));
 if(r.kind==="套票到期天數")return packages.some(p=>p.active&&p.balance>0&&p.days!==null&&compare(p.days,r));
 if(r.kind==="套票狀況")return packages.some(p=>r.value==="持有套票"?p.active&&p.balance>0:r.value==="已使用完畢"?p.balance===0:p.active&&p.balance>0&&p.days!==null&&p.days<=14);

 if(r.kind==="會員點數")return compare(points,r);
 if(r.kind==="累積消費次數")return compare(spending.length,r);
 if(r.kind==="單筆消費金額")return spending.some(t=>compare(t.amount/100,r));
 if(r.kind==="累積消費金額")return compare(spending.reduce((s,t)=>s+t.amount,0)/100,r);
 if(r.kind==="指定期間消費金額"){
 const start=new Date(today+"T00:00:00+08:00");
 if(r.period==="本月")start.setTime(Date.parse(today.slice(0,7)+"-01T00:00:00+08:00"));
 else start.setTime(start.getTime()-({"最近 30 天":29,"最近 90 天":89,"最近半年":182,"最近一年":364}[r.period as string]??0)*86400000);
 return compare(spending.filter(t=>Date.parse(t.date)>=start.getTime()).reduce((s,t)=>s+t.amount,0)/100,r);
 }

 if(r.kind==="生日月份")return !!customer.data.birthday&&Number(String(customer.data.birthday).slice(5,7))===(r.value==="當月生日"?month:month%12+1);
 if(!customer.data.last_visit_date)return false;
 const days=Math.floor((Date.parse(today)-Date.parse(String(customer.data.last_visit_date).slice(0,10)))/86400000);
 if(!Number.isFinite(days)||days<0)return false;
 const n=Number(r.value);return r.op==="等於"?days===n:r.op==="小於或等於"?days<=n:days>=n;
 });
 if(quick||(input.logic==="符合全部條件"?results.every(Boolean):results.some(Boolean)))matches.push({id:identity.customer.id,hash:link.line_subject_hash,name:identity.customer.full_name||identity.customer.preferred_name||"會員",binding:"已驗證綁定"});
 }
 return await memberBroadcastAudience(db,auth.membership.id,matches,"已驗證且有效的綁定會員",broadcastCommand);
 }catch{return reply({error:"會員查詢暫時無法完成，請稍後再試"},503)}
}

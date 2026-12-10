// @vitest-environment node
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { GET } from "./route";
import { newPolicy, parseAwardPolicy } from "@/lib/special-activities/award-policy";
import { GET as readRules, POST as saveRules } from "../../staff/special-activities/rules/route";
import { POST as confirm } from "../../staff/special-activities/enable/route";
import { POST as createPackage } from "../../staff/packages/definitions/route";
import { POST as packageCheckout } from "../../staff/packages/checkout-transaction/route";
import { POST as retail } from "../../staff/products/receipts/route";
import { POST as redeem } from "../../staff/special-activities/prize-records/route";

const clients=vi.hoisted(()=>({ booking:null as any,finance:null as any, role:"OWNER", actor:"", bookingUnavailable:false }));
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const bookingOrg="f59c48df-68d1-4718-822c-f03e21aa5d9d";
const courseBag="1f394965-143c-4c0d-a24c-74ba09ecd90b";
const requireMemberFixture=()=>createRequire(import.meta.url)("../../../../scripts/free-bag-member-http-fixture.cjs");
function adapter(db: any) {
 return { async rpc(name: string, body: Record<string,unknown>) {
  try {
   if(name==="special_activity_booking_receipts"&&clients.bookingUnavailable) throw Error("isolated Booking outage");
   const params=Object.values(body).map((value,i)=>["p_receipts","p_items","p_payments"].includes(Object.keys(body)[i])?JSON.stringify(value):value);
   const named=Object.keys(body).map((key,i)=>key+"=>$"+(i+1)).join(",");
   if(name==="special_activity_package_award_quote"){
    return {data:(await db.query("select * from public."+name+"("+named+")",params)).rows};
   }
   return {data:(await db.query("select public."+name+"("+named+") as value",params)).rows[0].value};
  } catch (error) { return {error}; }
 }, from(table: string) {
   if (!["organizations","locations","staff_auth_memberships","staff_auth_membership_locations","customers",
       "transactions","package_definitions","member_line_customer_links","line_customer_bindings","services"].includes(table)) throw Error("Unexpected fixture table "+table);
   const filters: [string,unknown,string][] = [];
   let columns="";
   let insertRow: Record<string,unknown> | undefined;
   let limit=1000;
   function identifier(value:string) {
     if(!/^[a-z_][a-z_0-9]*$/.test(value))throw Error("Unexpected fixture identifier");
     return value;
   }
   async function query(){
     const clauses=filters.map(([key,_,op],i)=>identifier(key)+(op==="in"?"=any($":"=$")+(i+1)+(op==="in"?")":""));
     if(insertRow) {
       const keys=Object.keys(insertRow).map(identifier);
       const params=Object.values(insertRow).map(value=>Array.isArray(value)?JSON.stringify(value):value);
       return (await db.query("insert into "+table+" ("+keys.join(",")+") values ("+
         keys.map((_,i)=>"$"+(i+1)).join(",")+") returning "+columns,params)).rows;
     }
     const rows=(await db.query("select "+columns+" from "+table+(clauses.length?" where "+clauses.join(" and "):"")+" limit "+limit,filters.map(([,value])=>value))).rows;
     return rows.map((row:Record<string,unknown>)=>["package_definitions","services"].includes(table)&&row.price_minor!==undefined
       ? {...row,price_minor:Number(row.price_minor)} : row);
   }
   const builder = {
     select(names:string) { columns=names.split(",").map(identifier).join(","); return builder; },
     eq(column:string,value:unknown) { filters.push([column,value,"eq"]); return builder; },
     in(column:string,values:unknown[]) { filters.push([column,values,"in"]); return builder; },
     limit(value:number) { limit=value; return builder; },
     order() { return builder; },
     insert(value:Record<string,unknown>) { insertRow=value; return builder; },
     async single() { const rows=await query(); return {data:rows[0]??null}; },
     async maybeSingle() { return {data:(await query())[0]??null}; },
     then(resolve:(result:{data?: unknown;error?:unknown})=>void) { return query().then(data=>resolve({data}),error=>resolve({error})); },
   };
   return builder;
 }};
}
vi.mock("@/lib/staff-auth/server",()=>({getServerStaffAuthUser:async()=>({id:clients.actor}),getAuthenticatedStaffMembership:async()=>({status:"ok",membership:{role:clients.role,isActive:true,id:"owner",userId:clients.actor?"staff-fixture":"owner",authUserId:clients.actor, locationIds:["test-branch"]}})}));
vi.mock("@/lib/supabase/server",()=>({createClient:async()=>adapter(clients.booking)}));
vi.mock("@/lib/course-cms/access",()=>({COURSE_BOOKING_ORG:"f59c48df-68d1-4718-822c-f03e21aa5d9d",courseBookingCatalog:()=>adapter(clients.booking)}));
vi.mock("@/lib/special-activities/qualification-catalog",()=>({
 readQualificationCatalog:async()=>({
   product:(await clients.finance.query("select id,name,app_id reference,is_active active,price_minor::int price,category,tracks_inventory as \"tracksInventory\" from products")).rows,
   service:(await clients.booking.query("select id,app_id name,app_id reference,true active from services")).rows,
 }),
 readTopUpPoolDrafts:async()=> (await clients.finance.query("select id,title name from special_activity_designs where status='draft' and jsonb_array_length(coalesce(draft->'prizePool','[]'))>0")).rows,
 readAwardAddons:async()=>[],
}));
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>adapter(clients.finance)}));

it.skipIf(!process.env.TEST_PG_DRIVER)("runs staffed and automatic participation, authentic HTTP reconciliation and atomic activity draws on isolated databases",async()=>{
 const server=createServer(async(req,res)=>{
  try{
   const chunks: Buffer[]=[];
   for await (const chunk of req) chunks.push(chunk);
   const request=new Request("http://"+req.headers.host+req.url,{
    headers:req.headers as Record<string,string>,method:req.method,body:req.method==="POST"?Buffer.concat(chunks).toString():undefined,
   });
   const handler=req.url?.startsWith("/rules")?(req.method==="GET"?readRules:saveRules):req.url?.startsWith("/enable")?confirm:req.url?.startsWith("/redeem")?redeem:req.url?.startsWith("/retail")?retail:req.url?.startsWith("/checkout-transaction")?packageCheckout:req.url?.startsWith("/package-definition")?createPackage:GET;
   const result=await handler(request);
   res.writeHead(result.status,{"content-type":"application/json"});res.end(await result.text());
  }catch(error){res.writeHead(500);res.end(String(error));}
 });
 try{
  const {verifyCourseBagLaunch}=await import("../../../../scripts/course-bag-launch.integration.mjs");
  await verifyCourseBagLaunch(undefined,async(fixture:any)=>{
   const {finance, second, booking, member, course1, status}=fixture;
   clients.finance=finance;clients.booking=booking;
   const q=async(db:any,sql:string,args:unknown[]=[]) => (await db.query(sql,args)).rows[0]?.value;
   await finance.query(await readFile("supabase/migrations/20261204220000_special_activity_redemption.sql","utf8"));
   await finance.query(await readFile("supabase/migrations/20261207150000_course_bag_custom_awards.sql","utf8"));
   const saleState=await status();
   await finance.query("alter table member_booking_finance_identity_links add column verified_at timestamptz default now()");
   await finance.query(await readFile("supabase/migrations/20261207190000_special_activity_participation.sql","utf8"));
   const pointsSql = (await readFile("supabase/member_points_phase1.review.sql","utf8")).split("-- No browser grants")[0];
   await finance.query(pointsSql);
   await finance.query(`alter table member_points_entries drop constraint member_points_entries_kind_check,
     add check(kind in ('earn','reverse','task_reward'));
     alter table member_points_entries drop constraint member_points_entries_check,
     add check((kind in ('earn','task_reward') and delta>0) or (kind='reverse' and delta<0));`);
   await finance.query(await readFile("supabase/migrations/20261207200000_special_activity_award_rights.sql","utf8"));
   await finance.query(await readFile("supabase/migrations/20261207213000_special_activity_retail_awards.sql","utf8"));
   await finance.query(await readFile("supabase/migrations/20261207214000_special_activity_package_awards.sql","utf8"));
   expect(await status()).toEqual(saleState);
   await booking.query(`
     create table transactions(id uuid primary key,organization_id uuid,customer_id uuid,treatment_id uuid,
         status text,completed_at timestamptz,voided_at timestamptz,currency text,total_minor bigint);
     create table transaction_items(organization_id uuid,transaction_id uuid,type text,reference_id text);
     create table treatments(id uuid,organization_id uuid,customer_id uuid,status text,completed_at timestamptz);
     alter table line_customer_bindings add column customer_uuid uuid,add column unbound_at timestamptz,
         add column blocked_at timestamptz,add column status text;
   `);
   await booking.query(await readFile("supabase/booking/20261207190000_special_activity_booking_receipts.sql","utf8"));
   server.listen(0,"127.0.0.1");await once(server,"listening");
   const address=server.address();if(!address||typeof address==="string")throw Error("No server");
   const url="http://127.0.0.1:"+address.port+"/api/cron/special-activity-qualifications";
   vi.stubEnv("CRON_SECRET","test-only");
   const sweep=async()=>{
    const r=await fetch(url,{headers:{authorization:"Bearer test-only"}});
    expect(r.status,await r.clone().text()).toBe(200);
    return r.json();
   };
   expect((await fetch(url)).status).toBe(401);
   const product=randomUUID(),packageId=randomUUID();
   const create=async(mode:string,condition: { kind: string; value: string; reference?: string } = {kind:"product",value:product},quantity=1,cap=2,pool:object[]=[{name:"第一獎",stock:1,weight:2},{name:"第二獎",stock:1,weight:1}])=>{
    const id=randomUUID();
    await finance.query(`insert into special_activity_designs(id,organization_id,title,status,published_design)
       values($1,$2,'QA activity','published',$3)`,[id,org,{
      title:"QA activity",eligibility:"manual",maxEntries:1,drawEnabled:false,
      prizePool:pool,
    }]);
    const config={runtimeVersion:2,mode,logic:"AND",perGrant:quantity,dailyCap:cap,monthlyCap:cap,activityCap:cap,validDays:30,
      checkoutActive:["automatic","mixed"].includes(mode),conditions:[condition]};
    expect(await q(finance,"select special_activity_qualification_save($1,$2,0,'owner',$3) value",[org,id,config])).toBe(1);
    const activate=async()=>q(finance,`select special_activity_enable_qualification($1,$2,
       (select updated_at from special_activity_designs where id=$2)) value`,[org,id]);
    return {id,activate};
   };
   const manual=await create("manual",{kind:"manual",value:""});
   const all=await create("all_members",{kind:"line_member",value:""},2);
   const productMode=await create("automatic");
   const mixed=await create("mixed",{kind:"package",value:packageId});
   const spend=await create("automatic",{kind:"single_spend",value:"1000"});
   const service=await create("automatic",{kind:"service",value:course1,reference:"course-a"});
   const remaining=(db:any,act:string,who=member,claim=true)=>q(db,"select special_activity_member_remaining($1,$2,$3,$4) value",[org,act,who,claim]);
   const grant=(db:any,act:string,key:string,who=member)=>q(db,"select (special_activity_staff_grant($1,$2,$3,$4,1,'owner','isolated')).granted value",[org,act,who,key]);
   const draw=(db:any,act:string,key:string)=>q(db,"select special_activity_draw_qualified($1,$2,$3,$4) value",[org,act,member,key]);
   expect(await remaining(finance,all.id)).toBe(0);
   await expect(grant(finance,manual.id,randomUUID())).rejects.toThrow("manual_grant_not_allowed");
   await expect(q(finance,`select special_activity_enable_qualification($1,$2,clock_timestamp()) value`,[org,courseBag])).rejects.toThrow("protected_course_bag");
   const location=await q(finance,"select id value from locations where app_id='test-branch'");
   await finance.query(`insert into products(id,organization_id,name,price_minor,currency,is_active,tracks_inventory)
     values($1,$2,'測試正式商品',500,'TWD',true,false)`,[product,org]);
   async function receipt(type:string,key:string,total:number){
    const id=randomUUID();
    if(type==="PRODUCT")return q(finance,`select settle_standalone_product_checkout(
      $1,$2,$3,'staff-fixture',$4,$5,'CASH',$6) value`,[org,location,member,id,JSON.stringify([{productId:key,quantity:1}]),total]);
    await finance.query(`insert into transactions(id,organization_id,location_id,customer_id,app_id,transaction_number,
       status,subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at)
       values($1,$2,$3,$4,$1::uuid::text,$1::uuid::text,'COMPLETED',$5,0,$5,'TWD','staff-fixture',clock_timestamp())`,[id,org,location,member,total]);
    await finance.query(`insert into transaction_items(organization_id,transaction_id,type,reference_id,name_snapshot,
       quantity,unit_price_minor,line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order)
       values($1,$2,$3,$4,'fixture',1,$5,$5,0,$5,0)`,[org,id,type,key,total]);
    return id;
   }
   const early=await receipt("PRODUCT",product,500);
   await sweep();
   expect(await remaining(finance,productMode.id)).toBe(0);
   for(const act of [manual,all,productMode,mixed,spend,service])expect(await act.activate()).toBe(2);
   expect(await Promise.all([remaining(finance,all.id),remaining(second,all.id)])).toEqual([2,2]);
   expect(await remaining(finance,all.id,randomUUID())).toBe(0);
   expect(await remaining(finance,manual.id)).toBe(0);
   const manualRequest=randomUUID();
   expect(await Promise.all([grant(finance,manual.id,manualRequest),grant(second,manual.id,manualRequest)])).toEqual([1,1]);
   await grant(finance,manual.id,randomUUID());
   await expect(grant(finance,manual.id,randomUUID())).rejects.toThrow("entry_limit");
   await expect(grant(finance,productMode.id,randomUUID())).rejects.toThrow("manual_grant_not_allowed");
   await grant(finance,mixed.id,randomUUID());

   const productReceipt=await receipt("PRODUCT",product,500);
   const packageReceipt=await receipt("PACKAGE_PURCHASE",packageId,1200);
   const bookingMember=await q(booking,"select id value from customers");
   const bookingTx=randomUUID(),treatment=randomUUID();
   await booking.query("insert into treatments values($1,$2,$3,'COMPLETED',clock_timestamp())",[treatment,bookingOrg,bookingMember]);
   await booking.query("insert into transactions values($1,$2,$3,$4,'COMPLETED',clock_timestamp(),null,'TWD',900)",[bookingTx,bookingOrg,bookingMember,treatment]);
   await booking.query("insert into transaction_items values($1,$2,'SERVICE','course-a')",[bookingOrg,bookingTx]);
   expect((await sweep()).bookingSynced).toBe(true);
   expect(await remaining(finance,productMode.id)).toBe(1);
   expect(await remaining(finance,mixed.id)).toBe(2);
   expect(await remaining(finance,spend.id)).toBe(1);
   expect(await remaining(finance,service.id)).toBe(1);
   expect(await q(finance,"select count(*)::int value from special_activity_checkout_events where transaction_id=$1 and state='granted'",[early])).toBe(0);
   const repeated=randomUUID();
   const draws=await Promise.all([draw(finance,productMode.id,repeated),draw(second,productMode.id,repeated)]);
   expect(draws[0]).toEqual(draws[1]);
   expect(draws[0].remaining).toBe(0);
   const allDraw=await Promise.all([draw(finance,all.id,randomUUID()),draw(second,all.id,randomUUID())]);
   expect(new Set(allDraw.map(d=>d.prize_id)).size).toBe(2);
   const overflow=await create("all_members",{kind:"line_member",value:""},3,3);
   await overflow.activate();
   await draw(finance,overflow.id,randomUUID());await draw(second,overflow.id,randomUUID());
   await expect(draw(finance,overflow.id,randomUUID())).rejects.toThrow("sold_out");
   expect(await remaining(finance,overflow.id)).toBe(1);
   expect(await q(finance,`select min(remaining) value from special_activity_prize_inventory where activity_id=$1`,[overflow.id])).toBe(0);

   await finance.query("select void_standalone_product_checkout($1,$2,'manager','isolated refund',500)",[org,productReceipt]);
   await finance.query("update transactions set status='VOIDED',voided_at=now() where id=$1",[packageReceipt]);
   await booking.query("update transactions set status='VOIDED',voided_at=now() where id=$1",[bookingTx]);
   await sweep();
   expect(await remaining(finance,mixed.id)).toBe(1);
   expect(await remaining(finance,service.id)).toBe(0);
   expect(await q(finance,"select state value from special_activity_checkout_events where activity_id=$1 and transaction_id=$2",[productMode.id,productReceipt])).toBe("review");
   expect(await q(finance,"select review_required value from special_activity_draw_records where id=$1",[draws[0].id])).toBe(true);
   expect(await q(finance,"select state value from special_activity_checkout_events where activity_id=$1 and transaction_id=$2",[service.id,bookingTx])).toBe("revoked");
   expect(await q(finance,"select has_function_privilege('anon','public.special_activity_draw_qualified(uuid,uuid,uuid,uuid)','execute') value")).toBe(false);
   const policy={type:"pickup",amount:0,uses:2,expiry:"days",expiryDays:7,notes:"舊規則",transferable:false,stackable:false,minimum:0,addons:false,items:[]};
   const single=(policy:object)=>[{name:"權益測試",weight:1,stock:1,policy}];
   const pickup=await create("all_members",{kind:"line_member",value:""},1,1,single(policy));
   const stamp=(await q(finance,"select updated_at::text value from special_activity_designs where id=$1",[pickup.id]));
   const origin=new URL(url).origin;
   const post=(path:string,payload:object)=> fetch(origin+path,{
     method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(payload),
   });
   clients.role="STAFF";
   expect((await post("/enable",{id:pickup.id,updated_at:stamp,ruleVersion:1})).status).toBe(403);
   clients.role="OWNER";
   expect((await post("/enable",{id:pickup.id,updated_at:stamp,ruleVersion:2})).status).toBe(409);
   const confirmed=await post("/enable",{id:pickup.id,updated_at:stamp,ruleVersion:1});
   expect(confirmed.status,await confirmed.clone().text()).toBe(200);
   await expect(pickup.activate()).rejects.toThrow("draw_already_enabled");
   const pickupAward=await draw(finance,pickup.id,randomUUID());
   expect(pickupAward.award_snapshot.notes).toBe("舊規則");
   await expect(q(finance,"select special_activity_redeem_manual_review($1,$2,'staff','bypass') as value",[org,pickupAward.id])).resolves.toBe(false);
   const claim=(db:any,key:string,used:number)=>q(db,"select special_activity_claim_pickup($1,$2,$3,$4,'owner','領取') as value",[org,pickupAward.id,key,used]);
   const key=randomUUID();
   const pickupRequest={id:pickupAward.id,requestId:key,expectedUses:0,reason:"領取"};
   expect((await post("/redeem",pickupRequest)).status).toBe(200);
   expect((await post("/redeem",pickupRequest)).status).toBe(200);
   const race=await Promise.all([claim(finance,randomUUID(),1),claim(second,randomUUID(),1)]);
   expect(race.sort()).toEqual([false,true]);
   expect(await q(finance,"select uses_used as value from special_activity_award_details($1,$2,$3)",[org,pickup.id,member])).toBe(2);
   expect(await q(finance,"select uses_used as value from special_activity_award_details($1,$2,$3)",[org,pickup.id,randomUUID()])).toBeUndefined();
   const points=await create("all_members",{kind:"line_member",value:""},1,1,single({...policy,type:"points",uses:1,expiry:"never",amount:25}));
   await points.activate();
   const pointsKey=randomUUID();
   const wins=await Promise.all([draw(finance,points.id,pointsKey),draw(second,points.id,pointsKey)]);
   expect(wins[0].id).toBe(wins[1].id);
   expect(await q(finance,"select balance::int value from member_points_accounts where customer_id=$1",[member])).toBe(25);
   for (const type of ["fixed_price","cash_coupon","percent_coupon","free_service","free_product","package_price"]) {
    const pending=await create("all_members",{kind:"line_member",value:""},1,1,single({...policy,type}));
    await expect(pending.activate()).rejects.toThrow("award_policy_not_ready");
    expect(await q(finance,"select count(*)::int value from special_activity_prize_inventory where activity_id=$1",[pending.id])).toBe(0);
   }
   // Keep the real activation gate intact. Seed retail policies only inside this isolated fixture.
   const retailAward=async(type:string,amount:number,extra:object={})=>{
    const act=await create("all_members",{kind:"line_member",value:""},1,1,single(policy));
    await act.activate();
    await finance.query("update special_activity_prize_inventory set award_snapshot=$2 where activity_id=$1",[act.id,{
      ...policy,type,amount,uses:1,items:[{kind:"product",id:product,name:"測試正式商品"}],...extra,
    }]);
    return {act,award:await draw(finance,act.id,randomUUID())};
   };
   const retailRequest=(awardId:string,amount:number,requestId=randomUUID())=>({
    organizationId:"org-the-enjoye",action:"settle",locationId:"test-branch",customerId:member,requestId,
    method:"CASH",amountMinor:amount,paymentConfirmed:true,items:[{productId:product,quantity:1,awardId}],
   });
   const fixed=await retailAward("fixed_price",340);
   const quote=await post("/retail",{organizationId:"org-the-enjoye",action:"quoteAwards",customerId:member,items:[{productId:product,quantity:1}]});
   expect(quote.status,await quote.clone().text()).toBe(200);
   expect((await quote.json()).choices).toContainEqual(expect.objectContaining({awardId:fixed.award.id,saving:160}));
   const fixedRequest={...retailRequest(fixed.award.id,340),payments:[{method:"CASH",amount:140},{method:"CARD",amount:200}]};
   const rejected=await post("/retail",{...fixedRequest,amountMinor:380,payments:[{method:"CASH",amount:380}]});
   expect(rejected.status).toBe(409);
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1",[fixed.award.id])).toBe(0);
   const paid=await post("/retail",fixedRequest);
   expect(paid.status,await paid.clone().text()).toBe(200);
   const tx=(await paid.json()).transactionId;
   expect((await (await post("/retail",fixedRequest)).json()).transactionId).toBe(tx);
   expect(await q(finance,"select total_minor::int value from transactions where id=$1",[tx])).toBe(340);
   expect(await q(finance,"select count(*)::int value from transaction_payments where transaction_id=$1",[tx])).toBe(2);
   expect(await q(finance,"select number value from special_activity_award_receipt_history($1,$2,$3)",[org,fixed.act.id,member])).toBeTruthy();
   expect(await q(finance,"select number value from special_activity_award_receipt_history($1,$2,$3)",[org,fixed.act.id,randomUUID()])).toBeUndefined();
   const refund=await post("/retail",{organizationId:"org-the-enjoye",action:"void",transactionId:tx,amountMinor:340,refundConfirmed:true,reason:"fixture"});
   expect(refund.status,await refund.clone().text()).toBe(200);
   expect(await q(finance,"select status value from special_activity_award_receipt_history($1,$2,$3)",[org,fixed.act.id,member])).toBe("VOIDED");
   expect(await q(finance,"select review_required value from special_activity_draw_records where id=$1",[fixed.award.id])).toBe(true);
   for (const [type,value,amount] of [["cash_coupon",100,400],["percent_coupon",10,450],["free_product",0,0]] as const) {
    const result=await retailAward(type,value);
    const response=await post("/retail",retailRequest(result.award.id,amount));
    expect(response.status,await response.clone().text()).toBe(200);
    const id=(await response.json()).transactionId;
    expect(await q(finance,"select total_minor::int value from transactions where id=$1",[id])).toBe(amount);
   }
   const limited=await retailAward("cash_coupon",100);
   const settle=(db:any)=>q(db,`select settle_standalone_product_award_checkout($1,$2,$3,'owner',$4,$5,400,
     '[{"method":"CASH","amount":400}]') value`,[org,location,member,randomUUID(),JSON.stringify([{productId:product,quantity:1,awardId:limited.award.id}])]);
   const results=await Promise.allSettled([settle(finance),settle(second)]);
   expect(results.filter(x=>x.status==="fulfilled")).toHaveLength(1);
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1",[limited.award.id])).toBe(1);
   const noStock=await retailAward("free_product",0);
   await finance.query("update products set tracks_inventory=true where id=$1",[product]);
   const stockRequest=retailRequest(noStock.award.id,0);
   expect((await post("/retail",stockRequest)).status).toBe(409);
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1",[noStock.award.id])).toBe(0);
   expect(await q(finance,"select count(*)::int value from product_checkout_requests where request_id=$1",[stockRequest.requestId])).toBe(0);
   await finance.query("update products set tracks_inventory=false where id=$1",[product]);
   const wrong=await retailAward("cash_coupon",100,{items:[{kind:"product",id:randomUUID()}]});
   expect((await post("/retail",retailRequest(wrong.award.id,400))).status).toBe(409);
   const expired=await retailAward("cash_coupon",100);
   await finance.query("update special_activity_draw_records set expires_at=clock_timestamp()-interval '1 second' where id=$1",[expired.award.id]);
   expect((await post("/retail",retailRequest(expired.award.id,400))).status).toBe(409);
   expect(await q(finance,"select has_function_privilege('authenticated','public.settle_standalone_product_award_checkout(uuid,uuid,uuid,text,uuid,jsonb,bigint,jsonb)','execute') value")).toBe(false);
   const plan=await q(finance,`insert into package_definitions(organization_id,app_id,name,included_services,session_count,price_minor,validity_days)
      values($1,'fixture-award-plan','隔離套票','[{"serviceId":"course-a","sessionsPerRedemption":1}]',4,2400,30) returning id value`,[org]);
   const offer=await retailAward("package_price",1800,{items:[{kind:"package",id:plan}]});
   expect(await q(finance,"select amount::int value from special_activity_package_award_quote($1,$2,$3)",[org,member,plan])).toBe(1800);
   const actor=await q(finance,"select id value from auth.users");
   const packageKey=randomUUID();
   const purchase=(db:any,key:string,total:number,staff=actor)=>q(db,`select special_activity_settle_package_award($1,$2,$3,$4,$5,$6,
       'test-branch',$7,$8) value`,[org,member,plan,offer.award.id,key,staff,total,JSON.stringify([{id:"demo-tender",method:"CARD",amount:total}])]);
   await expect(purchase(finance,packageKey,1600)).rejects.toThrow("award_package_amount_changed");
   await expect(purchase(finance,packageKey,1800,randomUUID())).rejects.toThrow();
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1",[offer.award.id])).toBe(0);
   const packages=await Promise.all([purchase(finance,packageKey,1800),purchase(second,packageKey,1800)]);
   expect(packages[0]).toEqual(packages[1]);
   await expect(purchase(finance,randomUUID(),1800)).rejects.toThrow("award_package_amount_changed");
   expect(await q(finance,"select session_count_snapshot value from customer_packages where id=$1",[packages[0].customerPackageDbId])).toBe(4);
   expect(await q(finance,"select price_minor::int value from package_definitions where id=$1",[plan])).toBe(2400);
   expect(await q(finance,"select number value from special_activity_award_receipt_history($1,$2,$3)",[org,offer.act.id,member])).toBeTruthy();
   await expect(finance.query("update transactions set status='VOIDED' where id=$1",[packages[0].receiptId]))
     .rejects.toThrow("award_package_refund_requires_audited_reversal");
   expect(await q(finance,"select special_activity_request_package_refund_review($1,$2,'manager','fixture') value",[org,packages[0].receiptId])).toBe(true);
   expect(await q(finance,"select review_required value from special_activity_draw_records where id=$1",[offer.award.id])).toBe(true);
   expect(await q(finance,"select status::text value from transactions where id=$1",[packages[0].receiptId])).toBe("COMPLETED");
   const httpAward=await retailAward("package_price",1700,{items:[{kind:"package",id:plan}]});
   vi.stubEnv("BEAUTY_OS_PACKAGE_FINANCE_BRIDGE_ENABLED","1");
   clients.actor=actor;clients.role="MANAGER";
   const packageScope={organizationId:"org-the-enjoye",locationId:"test-branch",customerId:"fixture-member",packageDefinitionId:"fixture-award-plan"};
   const httpQuote=await post("/checkout-transaction",{...packageScope,action:"AWARD_QUOTE"});
   expect(httpQuote.status,await httpQuote.clone().text()).toBe(200);
   expect((await httpQuote.json()).choices).toContainEqual(expect.objectContaining({award_id:httpAward.award.id,amount:1700}));
   const httpSale={...packageScope,action:"AWARD_SETTLE",requestId:randomUUID(),awardId:httpAward.award.id,
     amountMinor:1700,paymentConfirmed:true,payments:[{method:"CASH",amount:700},{method:"CARD",amount:1000}]};
   const httpPaid=await post("/checkout-transaction",httpSale);
   expect(httpPaid.status,await httpPaid.clone().text()).toBe(200);
   const paidPackage=(await httpPaid.json()).bundle;
   expect((await (await post("/checkout-transaction",httpSale)).json()).bundle).toEqual(paidPackage);
   const reviewPayload={action:"AWARD_REFUND_REVIEW",organizationId:"org-the-enjoye",receiptId:paidPackage.receiptId,reason:"測試審查"};
   clients.role="STAFF";
   expect((await post("/checkout-transaction",reviewPayload)).status).toBe(403);
   clients.role="MANAGER";
   const reviewed=await post("/checkout-transaction",reviewPayload);
   expect(reviewed.status,await reviewed.clone().text()).toBe(200);
   expect((await reviewed.json()).stage).toBe("review");
   expect(await q(finance,"select refund_reason value from special_activity_package_review_receipts($1,$2,array['test-branch'],0) where id=$3",[org,member,paidPackage.receiptId])).toBe("測試審查");
   for(const file of ["20261208140000_special_activity_oil_bag_settlement.sql","20261208143000_special_activity_course_bag_prerequisite.sql",
     "20261208153000_special_activity_oil_bag_retail_rights.sql","20261208154000_special_activity_course_bag_package_rights.sql",
     "20261208155000_special_activity_free_bag_member_operations.sql"])
     await finance.query(await readFile("supabase/migrations/"+file,"utf8"));
   const [oilEvent,oilProduct,oilBag,oilOrder]=Array.from({length:4},randomUUID);
   for(const [sku,price] of [[oilProduct,1000],[oilBag,500]])
     await finance.query("insert into products(id,organization_id,name,price_minor,currency,is_active,tracks_inventory,category) values($1,$2,'oil fixture',$3,'TWD',true,false,$4)",[sku,org,price,price===500?"福袋":"精油"]);
   const oilPolicy={type:"percent_coupon",amount:20,uses:2,oilPurchaseLimit:3,items:[{kind:"product",id:oilProduct}]};
   await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft) values($1,$2,'oil fixture','draft',$3)",
     [oilEvent,org,{prizePool:[{...single(oilPolicy)[0],stock:2}]}]);
   await finance.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,1,'manager',$2)",
     [oilEvent,{runtimeVersion:2,validDays:30,checkoutActive:false,oilBag:{productId:oilBag,eligibleProducts:[oilProduct]}}]);
   if (process.env.TEST_MEMBER_APP_ROOT) {
     await finance.query("update special_activity_designs set status='published',published_design='{}'::jsonb where id=$1",[oilEvent]);
     await finance.query("insert into special_activity_free_bag_releases values($1,1,$2,'oil',true)",[oilEvent,org]);
   }
   const oilItems=[{productId:oilProduct,quantity:1},{productId:oilBag,quantity:2}];
   const sourceOil=await q(finance,"select special_activity_stage_oil_bag_checkout($1,$2,1,$3,$4,'staff-fixture',$5,$6,'CASH',2000) value",
     [org,oilEvent,location,member,oilOrder,JSON.stringify(oilItems)]);
   const oilRights=(await finance.query("select id from special_activity_oil_bag_units where request_id=$1 order by ordinal",[oilOrder])).rows.map((r:any)=>r.id);
   expect(oilRights).toHaveLength(2);
   for(const id of oilRights) await q(finance,"select special_activity_stage_draw_oil_bag($1,$2,$3) value",[org,member,id]);
   const oilCart=(quantity:number,awardId?:string)=>[{productId:oilProduct,quantity,...(awardId?{awardId}:{})}];
   const oilQuote=await post("/retail",{action:"quoteAwards",organizationId:"org-the-enjoye",customerId:member,items:oilCart(2)});
   expect(oilQuote.status,await oilQuote.clone().text()).toBe(200);
   expect((await oilQuote.json()).choices).toEqual(expect.arrayContaining(
     oilRights.map((awardId:string)=>expect.objectContaining({awardId,saving:400}))));
   const firstOil={action:"settle",organizationId:"org-the-enjoye",locationId:"test-branch",customerId:member,
     method:"CASH",requestId:randomUUID(),paymentConfirmed:true,amountMinor:1600,items:oilCart(2,oilRights[0])};
   const firstOilSale=await post("/retail",firstOil);
   expect(firstOilSale.status,await firstOilSale.clone().text()).toBe(200);
   expect((await post("/retail",firstOil)).status).toBe(200);
   const checkOil=async(id:string)=>(await finance.query(`select units_used,
      (select count(*)::int from special_activity_award_uses where draw_id=a.draw_id) uses
      from special_activity_oil_bag_awards a where draw_id=$1`,[id])).rows[0];
   expect(await checkOil(oilRights[0])).toEqual({units_used:2,uses:1});
   expect(await checkOil(oilRights[1])).toEqual({units_used:0,uses:0});
   await finance.query(await readFile("supabase/migrations/20261208110000_special_activity_top_up_amount.sql","utf8"));
   await finance.query(await readFile("supabase/migrations/20261208160000_special_activity_paid_bag_setup_guard.sql","utf8"));
   const [newOil,newCourse,newTopup,poolId]=Array.from({length:4},randomUUID);
   for(const id of [newOil,newCourse,newTopup,poolId]) {
     await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft) values($1,$2,'setup fixture','draft',$3)",[id,org,{prizePool:[{name:"折扣",stock:2,weight:1}]}]);
   }
   const common={mode:"automatic",logic:"AND",perGrant:1,dailyCap:2,monthlyCap:2,activityCap:2,validDays:30};
   const topUpRule={...common,conditions:[{kind:"top_up",value:"500",amountMode:"minimum",maximum:null}],
     topUpTiers:[{name:"基本",minimum:"500",maximum:null,price:500,productId:oilBag,poolActivityId:poolId,perTransaction:1,perMember:1}]};
   const paidDrafts=[
     [newOil,{...common,conditions:[{kind:"product",value:oilProduct}],oilBag:{productId:oilBag}}],
     [newCourse,{...common,conditions:[{kind:"service",value:course1}],courseBag:{productId:oilBag}}],
     [newTopup,topUpRule],
   ] as const;
   clients.role="STAFF";
   expect((await post("/rules",{action:"save",id:newOil,version:0,configuration:paidDrafts[0][1]})).status).toBe(403);
   clients.role="MANAGER";
   expect((await post("/rules",{action:"save",id:newTopup,version:0,configuration:{
     ...topUpRule,topUpTiers:[{...topUpRule.topUpTiers[0],perTransaction:2}],
   }})).status).toBe(400);
   expect((await post("/rules",{action:"save",id:newOil,version:0,configuration:{
     ...paidDrafts[0][1],oilBag:{productId:oilProduct},
   }})).status).toBe(400);
   for(const [id,configuration] of paidDrafts) {
     const saved=await post("/rules",{action:"save",id,version:0,configuration});
     expect(saved.status,await saved.clone().text()).toBe(200);
     const loaded=await fetch(origin+"/rules?activity="+id);
     expect(loaded.status,await loaded.clone().text()).toBe(200);
     expect((await loaded.json()).configuration).toMatchObject({checkoutActive:false,runtimeVersion:2});
     expect((await post("/rules",{action:"save",id,version:0,configuration})).status).toBe(409);
     const stamp=await q(finance,"select updated_at::text value from special_activity_designs where id=$1",[id]);
     expect((await post("/enable",{id,updated_at:stamp,ruleVersion:1})).status).toBe(409);
     await expect(finance.query("update special_activity_designs set qualification_activated_at=now() where id=$1",[id]))
       .rejects.toThrow("paid_bag_checkout_not_ready");
   }
   expect(await q(finance,"select configuration->'oilBag' value from special_activity_qualification_versions where activity_id=$1",[newOil]))
     .toMatchObject({productId:oilBag,eligibleProducts:[oilProduct]});
   expect(await q(finance,"select configuration->'conditions'->0->>'reference' value from special_activity_qualification_versions where activity_id=$1",[newCourse]))
     .toBe("course-a");
   const topUpPolicy={...newPolicy,type:"percent_coupon",topUpOnly:true,amount:20};
   expect(parseAwardPolicy(topUpPolicy,{},"")).toMatchObject({topUpOnly:true,amount:20,items:[]});
   expect(parseAwardPolicy({...topUpPolicy,amount:100},{},"")).toBeNull();
   const parsedOil=parseAwardPolicy({...newPolicy,...oilPolicy},{product:[{id:oilProduct,name:"隔離精油",active:true}]},"");
   expect(parsedOil).toMatchObject({oilPurchaseLimit:3,uses:2});

   expect((await post("/retail",{...firstOil,requestId:randomUUID()})).status).toBe(409);
   const concurrentOil=await Promise.allSettled([finance,second].map(db=>q(db,
     "select settle_standalone_product_award_checkout($1,$2,$3,'staff-fixture',$4,$5,800,$6) value",
     [org,location,member,randomUUID(),JSON.stringify(oilCart(1,oilRights[0])),JSON.stringify([{method:"CASH",amount:800}])])));
   expect(concurrentOil.filter(r=>r.status==="fulfilled")).toHaveLength(1);
   expect(await checkOil(oilRights[0])).toEqual({units_used:3,uses:2});
   await finance.query("update transactions set status='VOIDED',voided_at=clock_timestamp(),voided_by='staff-fixture',void_reason='isolated oil refund' where id=$1",[sourceOil]);
   expect((await post("/retail",{...firstOil,requestId:randomUUID(),items:oilCart(2,oilRights[1])})).status).toBe(409);
   expect(await checkOil(oilRights[1])).toEqual({units_used:0,uses:0});

   const coursePromotion=randomUUID(), newBagSku=randomUUID(), sourceReceipt=randomUUID(), sourceTreatment=randomUUID();
   const coursePolicy={type:"fixed_price",amount:1299,items:[{kind:"service",id:course1}]};
   await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft) values($1,$2,'separate course promotion','draft',$3)",
     [coursePromotion,org,{prizePool:[{...single(coursePolicy)[0],stock:4}]}]);
   await finance.query("insert into products(id,organization_id,name,price_minor,currency,is_active,tracks_inventory) values($1,$2,'separate course bag',500,'TWD',true,false)",[newBagSku,org]);
   await finance.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,1,'manager',$2)",
     [coursePromotion,{runtimeVersion:2,mode:"automatic",logic:"AND",validDays:30,checkoutActive:false,
       courseBag:{productId:newBagSku},conditions:[{kind:"service",value:course1,reference:"course-a"}]}]);
   await booking.query("insert into treatments values($1,$2,$3,'COMPLETED',clock_timestamp())",[sourceTreatment,bookingOrg,bookingMember]);
   await booking.query("insert into transactions values($1,$2,$3,$4,'COMPLETED',clock_timestamp(),null,'TWD',1800)",
     [sourceReceipt,bookingOrg,bookingMember,sourceTreatment]);
   await booking.query("insert into transaction_items values($1,$2,'SERVICE','course-a')",[bookingOrg,sourceReceipt]);
   expect(await q(finance,"select special_activity_free_bag_member_rights($1,$2,$3) value",[org,coursePromotion,member])).toBeNull();
   expect(await q(finance,"select special_activity_free_bag_member_draw($1,$2,$3,$4) value",[org,coursePromotion,member,randomUUID()])).toBeNull();
   if (process.env.TEST_MEMBER_APP_ROOT) {
     await finance.query("update special_activity_designs set status='published',published_design='{}'::jsonb where id=$1",[coursePromotion]);
     await finance.query("insert into special_activity_free_bag_releases values($1,1,$2,'course',true)",[coursePromotion,org]);
   }
   const orderRequest=randomUUID();
   const qualify=(db:any,request=orderRequest,source=sourceReceipt,who=member,received=1000)=>q(db,
     "select special_activity_stage_course_bag_checkout($1,$2,1,$3,$4,'staff-fixture',$5,$6,2,'CASH',$7) value",
     [org,coursePromotion,location,who,request,source,received]);
   const observeSource=async()=>{
     const facts=await q(booking,"select special_activity_booking_receipts(null,array[$1::uuid]) value",[sourceReceipt]);
     expect(await q(finance,"select special_activity_record_booking_evidence($1,$2,clock_timestamp()) value",
       [org,JSON.stringify(facts)])).toBe(1);
   };
   const evidence=()=>q(finance,"select special_activity_stage_course_bag_evidence_status($1,$2) value",[org,orderRequest]);
   await expect(qualify(finance)).rejects.toThrow("course_bag_treatment_payment_required");
   await observeSource();
   await expect(qualify(finance,orderRequest,bookingTx)).rejects.toThrow("course_bag_treatment_payment_required");
   await expect(qualify(finance,orderRequest,sourceReceipt,randomUUID())).rejects.toThrow("course_bag_member_required");
   await expect(qualify(finance,orderRequest,sourceReceipt,member,499)).rejects.toThrow("course_bag_checkout_invalid");
   const paidReceipts=await Promise.all([finance,second].map(conn=>qualify(conn)));
   expect(paidReceipts[0]).toBe(paidReceipts[1]);
   await expect(qualify(finance,randomUUID())).rejects.toThrow("course_bag_treatment_already_linked");
   expect(await evidence()).toBe("verified");
   expect(await q(finance,"select total_minor::int value from transactions where id=$1",[paidReceipts[0]])).toBe(1000);
   const courseRights=(await finance.query("select id from special_activity_qualified_course_bag_units where request_id=$1 order by ordinal",[orderRequest])).rows.map((r:any)=>r.id);
   expect(courseRights).toHaveLength(2);
   const drawCourse=(db:any,unit:string,who=member)=>q(db,
     "select special_activity_stage_draw_qualified_course_bag($1,$2,$3) value",[org,who,unit]);
   await expect(drawCourse(finance,courseRights[0],randomUUID())).rejects.toThrow("course_bag_draw_unavailable");
   const courseDraws=await Promise.all([finance,second].map(db=>drawCourse(db,courseRights[0])));
   expect(courseDraws[0]).toEqual(courseDraws[1]);
   if (process.env.TEST_MEMBER_APP_ROOT) {
     const fixture=requireMemberFixture();
     const subject="U"+"c".repeat(32);
     await fixture.seedMember(finance,booking,org,member,subject);
     expect(await q(finance,"select special_activity_free_bag_member_rights($1,$2,$3) value",[org,coursePromotion,member]))
       .toMatchObject({remaining:1,nextUnitId:courseRights[1]});
     const memberHttp=await fixture.serve(finance,booking);
     try {
       const payload={activityId:coursePromotion,requestId:randomUUID(),freeBagUnitId:courseRights[1]};
       expect((await memberHttp.draw(payload,memberHttp.session(subject))).status).toBe(404);
       vi.stubEnv("SPECIAL_ACTIVITY_FREE_BAG_OPERATIONS_ENABLED","1");
       expect((await memberHttp.draw(payload)).status).toBe(401);
       expect((await memberHttp.draw({...payload,activityId:oilEvent},memberHttp.session(subject))).status).toBe(404);
       await finance.query("update special_activity_booking_evidence set observed_at=now()-interval '4 minutes' where transaction_id=$1",[sourceReceipt]);
       const result=await memberHttp.draw(payload,memberHttp.session(subject));
       expect(result.status,await result.clone().text()).toBe(200);
       expect(await (await memberHttp.draw(payload,memberHttp.session(subject))).json()).toEqual(await result.json());
       expect(await q(finance,"select special_activity_free_bag_member_rights($1,$2,$3) value",[org,coursePromotion,member]))
         .toMatchObject({remaining:0,nextUnitId:null,records:expect.arrayContaining([expect.objectContaining({id:courseRights[1]})])});
       const oilResult=await memberHttp.draw({activityId:oilEvent,requestId:randomUUID(),freeBagUnitId:oilRights[0]},memberHttp.session(subject));
       expect(oilResult.status,await oilResult.clone().text()).toBe(200);
       expect(await (await oilResult.json()).prize).toBeTruthy();
     } finally {memberHttp.close();}
   } else {
     await drawCourse(finance,courseRights[1]);
   }
   for(const [app,service] of [["fixture-course-plan","course-a"],["fixture-other-course-plan","course-b"]])
     await finance.query("insert into package_definitions(organization_id,app_id,name,included_services,session_count,price_minor,currency,is_active) values($1,$2,'course fixture',$3,2,3600,'TWD',true)",
       [org,app,JSON.stringify([{serviceId:service,sessionsPerRedemption:1}])]);
   const newCourseScope={...packageScope,packageDefinitionId:"fixture-course-plan"};
   vi.stubEnv("SPECIAL_ACTIVITY_FREE_BAG_OPERATIONS_ENABLED","1");
   await finance.query("update special_activity_booking_evidence set observed_at=now()-interval '4 minutes' where transaction_id=$1",[sourceReceipt]);
   expect(await evidence()).toBe("pending");
   const courseQuote=await post("/checkout-transaction",{...newCourseScope,action:"AWARD_QUOTE"});
   expect(courseQuote.status,await courseQuote.clone().text()).toBe(200);
   expect((await courseQuote.json()).choices).toContainEqual(expect.objectContaining({award_id:courseRights[0],amount:2598,original_amount:3600}));
   const wrongCourseQuote=await post("/checkout-transaction",{...newCourseScope,packageDefinitionId:"fixture-other-course-plan",action:"AWARD_QUOTE"});
   expect(wrongCourseQuote.status,await wrongCourseQuote.clone().text()).toBe(200);
   expect((await wrongCourseQuote.json()).choices).toEqual([]);
   const courseSale={...newCourseScope,action:"AWARD_SETTLE",requestId:randomUUID(),awardId:courseRights[0],
     amountMinor:2598,paymentConfirmed:true,payments:[{method:"CASH",amount:600},{method:"CARD",amount:1998}]};
   clients.bookingUnavailable=true;
   expect((await post("/checkout-transaction",courseSale)).status).toBe(503);
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1",[courseRights[0]])).toBe(0);
   clients.bookingUnavailable=false;
   const coursePaid=await post("/checkout-transaction",courseSale);
   expect(coursePaid.status,await coursePaid.clone().text()).toBe(200);
   const coursePackage=(await coursePaid.json()).bundle;
   clients.bookingUnavailable=true;
   expect((await (await post("/checkout-transaction",courseSale)).json()).bundle).toEqual(coursePackage);
   clients.bookingUnavailable=false;
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1 and transaction_id=$2",[courseRights[0],coursePackage.receiptId])).toBe(1);
   expect(await q(finance,"select session_count_snapshot value from customer_packages where id=$1",[coursePackage.customerPackageDbId])).toBe(2);
   expect((await post("/checkout-transaction",{...courseSale,requestId:randomUUID()})).status).toBe(409);
   expect((await post("/checkout-transaction",{...reviewPayload,receiptId:coursePackage.receiptId})).status).toBe(200);
   expect(await q(finance,"select review_required value from special_activity_draw_records where id=$1",[courseRights[0]])).toBe(true);
   expect(await q(finance,"select (pool_snapshot->0->'policy'->>'amount')::int value from special_activity_qualified_course_bag_orders where request_id=$1",[orderRequest])).toBe(1299);
   await finance.query("update special_activity_booking_evidence set observed_at=now()-interval '4 minutes' where transaction_id=$1",[sourceReceipt]);
   expect(await evidence()).toBe("pending");
   expect(await qualify(finance)).toBe(paidReceipts[0]);
   await booking.query("update transactions set status='VOIDED',voided_at=now() where id=$1",[sourceReceipt]);
   await observeSource();
   expect(await evidence()).toBe("review");
   expect((await post("/checkout-transaction",{...courseSale,requestId:randomUUID(),awardId:courseRights[1]})).status).toBe(409);
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1",[courseRights[1]])).toBe(0);
   for(const path of ["20261208133000_special_activity_current_top_up_checkout.sql","20261208150000_special_activity_top_up_operations.sql"]) await finance.query(await readFile("supabase/migrations/"+path,"utf8"));
   await finance.query(await readFile("supabase/migrations/20261208163000_special_activity_top_up_release_approval.sql","utf8"));
   const approvePayload={action:"approveTopUp",id:newTopup,ruleVersion:1,fingerprint:"0".repeat(64),
     updated_at:await q(finance,"select updated_at::text value from special_activity_designs where id=$1",[newTopup])};
   expect((await post("/enable",approvePayload)).status).toBe(409);
   await finance.query("update special_activity_designs set status='published',published_design=$2 where id=$1",[
     newTopup,{title:"儲值隔離活動",rules:"隔離條款"},
   ]);
   await finance.query("update special_activity_designs set draft=$2 where id=$1",[
     poolId,{prizePool:[{name:"8折",stock:3,weight:1,policy:topUpPolicy}]},
   ]);
   clients.role="STAFF";
   expect((await post("/enable",approvePayload)).status).toBe(403);
   clients.role="MANAGER";
   const previewApproval=await q(finance,"select special_activity_top_up_review_release($1,$2,1,$3) value",[org,newTopup,approvePayload.updated_at]);
   expect(previewApproval.tiers[0].pool[0]).toMatchObject({stock:3,name:"8折"});
   await finance.query("update special_activity_designs set draft=jsonb_set(draft,'{prizePool,0,stock}','4') where id=$1",[poolId]);
   expect((await post("/enable",{...approvePayload,fingerprint:previewApproval.fingerprint})).status).toBe(409);
   await finance.query("update special_activity_designs set draft=jsonb_set(draft,'{prizePool,0,stock}','3') where id=$1",[poolId]);
   const approved=await post("/enable",{...approvePayload,fingerprint:previewApproval.fingerprint});
   expect(approved.status,await approved.clone().text()).toBe(200);
   expect(await approved.json()).toEqual({version:1,salesEnabled:false});
   expect(await q(finance,"select enabled value from special_activity_current_top_up_releases where activity_id=$1",[newTopup])).toBe(false);
   await finance.query("update special_activity_designs set draft=jsonb_set(draft,'{prizePool,0,stock}','5') where id=$1",[poolId]);
   await expect(finance.query("update special_activity_current_top_up_releases set enabled=true where activity_id=$1",[newTopup]))
     .rejects.toThrow("top_up_release_approval_stale");

   await finance.query(await readFile("supabase/migrations/20261208164000_special_activity_paid_bag_staff_checkout.sql","utf8"));
   const dedicated=await q(finance,"select id value from products where app_id='special-activity-new-course-bag' and not is_active and not tracks_inventory and price_minor=500");
   expect(dedicated).toBeTruthy();
   const dedicatedDraft=await post("/rules",{action:"save",id:newCourse,version:1,configuration:{
     ...paidDrafts[1][1],courseBag:{productId:dedicated},
   }});
   expect(dedicatedDraft.status,await dedicatedDraft.clone().text()).toBe(200);
   const paidOilEvent=randomUUID(), staffBag=randomUUID();
   await finance.query("insert into products(id,organization_id,name,price_minor,currency,is_active,tracks_inventory) values($1,$2,'隔離福袋',500,'TWD',true,false)",[staffBag,org]);
   await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft,published_design) values($1,$2,'隔離新精油活動','published',$3,'{}')",
     [paidOilEvent,org,{prizePool:[{...single(oilPolicy)[0],stock:2}]}]);
   await finance.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,1,'manager',$2)",
     [paidOilEvent,{runtimeVersion:2,validDays:30,checkoutActive:false,oilBag:{productId:staffBag,eligibleProducts:[oilProduct]}}]);
   const paidBagPayload={action:"settle",organizationId:"org-the-enjoye",locationId:"test-branch",customerId:member,method:"CASH",
     requestId:randomUUID(),paymentConfirmed:true,amountMinor:1500,items:[{productId:oilProduct,quantity:1},{productId:staffBag,quantity:1}],
     paidBag:{activityId:paidOilEvent}};
   await finance.query("insert into special_activity_free_bag_releases values($1,1,$2,'oil',false)",[paidOilEvent,org]);
   expect((await post("/retail",paidBagPayload)).status).toBe(409);
   expect((await post("/retail",{...paidBagPayload,paidBag:undefined})).status).toBe(409);
   await finance.query("update special_activity_free_bag_releases set enabled=true where activity_id=$1",[paidOilEvent]);
   const paidStaff=await post("/retail",paidBagPayload);
   expect(paidStaff.status,await paidStaff.clone().text()).toBe(200);
   const originalPaid=await paidStaff.json();
   expect(await (await post("/retail",paidBagPayload)).json()).toEqual(originalPaid);
   expect(await q(finance,`select count(*)::int value from special_activity_oil_bag_units u
     join special_activity_oil_bag_sales s using(organization_id,request_id) where s.receipt_id=$1`,[originalPaid.transactionId])).toBe(1);
   for (const path of ["20261210153000_oil_bag_cart_discount.sql", "20261210154000_oil_bag_payment_phases.sql"]) {
     await finance.query(await readFile("supabase/migrations/" + path, "utf8"));
   }
   const [cartEvent, cartBag, otherOil, otherProduct, bagRequest, cartRequest] = Array.from({length:6}, randomUUID);
   for (const [id, price, category] of [[cartBag,500,"福袋"],[otherOil,400,"精油"],[otherProduct,300,"保養"]]) {
     await finance.query("insert into products(id,organization_id,name,price_minor,currency,is_active,tracks_inventory,category) values($1,$2,$3,$4,'TWD',true,false,$3)",[id,org,category,price]);
   }
   const cartPool = [["幸福獎",20],["暖心獎",25],["豐盛獎",30],["金喜大獎",40]].map(([name,amount]) => ({
     name,stock:1,weight:1,policy:{...oilPolicy,amount},
   }));
   const published = { rules:"隔離活動條款", prizePool:cartPool };
   await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft,published_design) values($1,$2,'隔離整筆精油折扣','published',$3,$3)",[cartEvent,org,published]);
   await finance.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,1,'manager',$2)",[cartEvent,{
     runtimeVersion:2,validDays:30,checkoutActive:false,oilBag:{productId:cartBag,eligibleProducts:[oilProduct,otherOil]},
   }]);
   expect(await q(finance,`select special_activity_approve_oil_cart($1,$2,1,(select updated_at from special_activity_designs where id=$2),'staff-fixture') value`,[org,cartEvent])).toBe(true);
   await finance.query("insert into special_activity_free_bag_releases values($1,1,$2,'oil',true)",[cartEvent,org]);
   const cartItems = JSON.stringify([{productId:oilProduct,quantity:2},{productId:otherOil,quantity:3},{productId:otherProduct,quantity:2}]);
   const checkoutBody = {organizationId:"org-the-enjoye",locationId:"test-branch",customerId:member,
     activityId:cartEvent,requestId:bagRequest,method:"CASH",items:JSON.parse(cartItems)};
   const confirmBody = {...checkoutBody,action:"confirmOilBag",paymentConfirmed:true,amountMinor:500};
   expect((await post("/retail",confirmBody)).status).toBe(409);
   const pending = await post("/retail",{...checkoutBody,action:"prepareOilBag"});
   expect(pending.status,await pending.clone().text()).toBe(200);
   expect(await pending.json()).toMatchObject({state:"pending",due:500});
   expect(await q(finance,"select count(*)::int value from special_activity_oil_bag_units where request_id=$1",[bagRequest])).toBe(0);
   await finance.query("update special_activity_free_bag_releases set enabled=false where activity_id=$1",[cartEvent]);
   expect((await post("/retail",{...checkoutBody,requestId:randomUUID(),action:"prepareOilBag"})).status).toBe(409);
   const confirmedBag = await post("/retail",confirmBody);
   expect(confirmedBag.status,await confirmedBag.clone().text()).toBe(200);
   const bagPaid = await confirmedBag.json();
   expect(bagPaid).toMatchObject({state:"paid",bagPaid:500});
   expect(await (await post("/retail",confirmBody)).json()).toEqual(bagPaid);
   const readRights = () => q(finance,"select special_activity_free_bag_member_rights($1,$2,$3) value",[org,cartEvent,member]);
   expect(await readRights()).toMatchObject({remaining:1,nextUnitId:bagPaid.unitId});
   const drawBag = (conn:unknown) => q(conn,"select special_activity_free_bag_member_draw($1,$2,$3,$4) value",[org,cartEvent,member,bagPaid.unitId]);
   const [drawn,replayedDraw] = await Promise.all([drawBag(finance),drawBag(second)]);
   expect(replayedDraw).toEqual(drawn);
   const cartBody = {...checkoutBody,requestId:cartRequest,awardId:bagPaid.unitId};
   const quoted = await post("/retail",{...cartBody,action:"quoteOilCart"});
   expect(quoted.status,await quoted.clone().text()).toBe(200);
   const oilCartQuote = await quoted.json();
   const awardRate = 100-Number(cartPool.find(p => p.name===drawn.prize)?.policy.amount);
   expect(oilCartQuote).toMatchObject({rate:awardRate,eligibleSubtotal:3200,otherSubtotal:600,bagPaid:500,due:32*awardRate+600});
   const closeCart = (amountMinor:number) => post("/retail",{...cartBody,action:"settleOilCart",paymentConfirmed:true,amountMinor});
   expect((await closeCart(oilCartQuote.due+1)).status).toBe(409);
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1",[bagPaid.unitId])).toBe(0);
   const closed = await closeCart(oilCartQuote.due);
   expect(closed.status,await closed.clone().text()).toBe(200);
   expect(await (await closeCart(oilCartQuote.due)).json()).toEqual(await closed.json());
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1",[bagPaid.unitId])).toBe(1);
   expect(await readRights()).toMatchObject({remaining:0,records:[{id:bagPaid.unitId,used:1}]});
   const [staffCourseEvent,staffCourseSku,staffCourseReceipt]=Array.from({length:3},randomUUID);
   await finance.query("insert into products(id,organization_id,name,price_minor,currency,is_active,tracks_inventory) values($1,$2,'隔離課程福袋',500,'TWD',true,false)",[staffCourseSku,org]);
   await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft,published_design) values($1,$2,'隔離新課程活動','published',$3,'{}')",
     [staffCourseEvent,org,{prizePool:[{...single(coursePolicy)[0],stock:2}]}]);
   await finance.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,1,'manager',$2)",
     [staffCourseEvent,{...common,runtimeVersion:2,checkoutActive:false,courseBag:{productId:staffCourseSku},
       conditions:[{kind:"service",value:course1,reference:"course-a"}]}]);
   await finance.query("insert into special_activity_free_bag_releases values($1,1,$2,'course',true)",[staffCourseEvent,org]);
   await booking.query("alter table services add column name text, add column is_active boolean default true, add column price_minor integer default 1800, add column currency text default 'TWD'");
   await booking.query("update services set name='正式更名後的課程',price_minor=2070 where app_id='course-a'");
   await booking.query("insert into transactions values($1,$2,$3,$4,'COMPLETED',clock_timestamp(),null,'TWD',1800)",[staffCourseReceipt,bookingOrg,bookingMember,sourceTreatment]);
   await booking.query("insert into transaction_items values($1,$2,'SERVICE','course-a')",[bookingOrg,staffCourseReceipt]);
   const staffCoursePayload={...paidBagPayload,requestId:randomUUID(),amountMinor:500,items:[{productId:staffCourseSku,quantity:1}],
     paidBag:{activityId:staffCourseEvent,bookingReceiptId:staffCourseReceipt}};
   expect((await post("/retail",staffCoursePayload)).status).toBe(409);
   expect(await q(finance,"select count(*)::int value from special_activity_qualified_course_bag_orders where request_id=$1",[staffCoursePayload.requestId])).toBe(0);
   await booking.query("update services set price_minor=1800 where app_id='course-a'");
   await finance.query("update services set is_active=false where app_id='course-a'");
   expect((await post("/retail",staffCoursePayload)).status).toBe(409);
   await finance.query("update services set is_active=true where app_id='course-a'");
   await booking.query("update services set app_id='svc-muw54el4-7omtyn' where id=$1",[course1]);
   expect((await post("/retail",staffCoursePayload)).status).toBe(409);
   await booking.query("update services set app_id='course-a' where id=$1",[course1]);
   clients.bookingUnavailable=true;
   expect((await post("/retail",staffCoursePayload)).status).toBe(503);
   clients.bookingUnavailable=false;
   const staffCoursePaid=await post("/retail",staffCoursePayload);
   expect(staffCoursePaid.status,await staffCoursePaid.clone().text()).toBe(200);
   const courseRetailReceipt=await staffCoursePaid.json();
   clients.bookingUnavailable=true;
   expect(await (await post("/retail",staffCoursePayload)).json()).toEqual(courseRetailReceipt);
   clients.bookingUnavailable=false;
   const courseUnit=await q(finance,"select id value from special_activity_qualified_course_bag_units where request_id=$1",[staffCoursePayload.requestId]);
   await drawCourse(finance,courseUnit);
   const financeCourseId=await q(finance,"select id value from services where app_id='course-a'");
   await finance.query("update package_definitions set included_services=$2 where app_id=$1",[
     newCourseScope.packageDefinitionId,JSON.stringify([{serviceId:financeCourseId,sessionsPerRedemption:1}]),
   ]);
   const uuidQuoted=await post("/checkout-transaction",{...newCourseScope,action:"AWARD_QUOTE"});
   expect(uuidQuoted.status,await uuidQuoted.clone().text()).toBe(200);
   expect((await uuidQuoted.json()).choices).toContainEqual(expect.objectContaining({award_id:courseUnit,amount:2598}));
   const renamedCourseSale={...courseSale,requestId:randomUUID(),awardId:courseUnit};
   const renamedCoursePaid=await post("/checkout-transaction",renamedCourseSale);
   expect(renamedCoursePaid.status,await renamedCoursePaid.clone().text()).toBe(200);
   const renamedCoursePackage=(await renamedCoursePaid.json()).bundle;
   expect((await (await post("/checkout-transaction",renamedCourseSale)).json()).bundle).toEqual(renamedCoursePackage);
   expect(await q(finance,"select count(*)::int value from special_activity_award_uses where draw_id=$1 and transaction_id=$2",
     [courseUnit,renamedCoursePackage.receiptId])).toBe(1);
   await booking.query("create table organizations(id uuid,app_id text)");
   await booking.query("insert into organizations values($1,'org-the-enjoye')",[bookingOrg]);
   await booking.query("alter table services add column service_type text default 'FACIAL', add column duration_minutes integer default 60, add column price integer default 1800, add column category text");
   const newDefinition={organizationId:"org-the-enjoye",name:"正式更名課程的新套票",
     serviceIds:[course1],sessionCount:2,priceMinor:3600};
   clients.role="STAFF";
   expect((await post("/package-definition",newDefinition)).status).toBe(403);
   clients.role="MANAGER";
   const createdDefinition=await post("/package-definition",newDefinition);
   expect(createdDefinition.status,await createdDefinition.clone().text()).toBe(201);
   const newDefinitionId=(await createdDefinition.json()).id;
   expect(await q(finance,"select included_services value from package_definitions where id=$1",[newDefinitionId]))
     .toEqual([{serviceId:course1,sessionsPerRedemption:1}]);
   await booking.query("update services set price_minor=2070 where id=$1",[course1]);
   expect((await post("/package-definition",newDefinition)).status).toBe(409);
   await booking.query("update services set price_minor=1800 where id=$1",[course1]);
   const refundPaid={action:"requestPaidBagRefundReview",organizationId:"org-the-enjoye",
     transactionId:originalPaid.transactionId,amountMinor:1500,reason:"隔離退款待審"};
   clients.role="STAFF";
   expect((await post("/retail",refundPaid)).status).toBe(403);
   clients.role="MANAGER";
   expect(await (await post("/retail",refundPaid)).json()).toEqual({stage:"review"});
   expect(await (await post("/retail",refundPaid)).json()).toEqual({stage:"review"});
   expect(await q(finance,"select stage value from special_activity_paid_bag_refund_status($1,array[$2::uuid])",[org,originalPaid.transactionId])).toBe("review");
   expect((await post("/retail",{...refundPaid,action:"void",refundConfirmed:true})).status).toBe(409);
   expect(await q(finance,"select status::text value from transactions where id=$1",[originalPaid.transactionId])).toBe("COMPLETED");
   expect(await status()).toEqual(saleState);
  });
 }finally{vi.unstubAllEnvs();server.close();}
},30_000);

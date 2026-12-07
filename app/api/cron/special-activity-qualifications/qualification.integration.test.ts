// @vitest-environment node
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { GET } from "./route";

const clients=vi.hoisted(()=>({ booking:null as any,finance:null as any }));
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const bookingOrg="f59c48df-68d1-4718-822c-f03e21aa5d9d";
const courseBag="1f394965-143c-4c0d-a24c-74ba09ecd90b";
function adapter(db: any) {
 return { async rpc(name: string, body: Record<string,unknown>) {
  try {
   const params=Object.values(body).map((value,i)=>Object.keys(body)[i]==="p_receipts"?JSON.stringify(value):value);
   const named=Object.keys(body).map((key,i)=>key+"=>$"+(i+1)).join(",");
   return {data:(await db.query("select public."+name+"("+named+") as value",params)).rows[0].value};
  } catch (error) { return {error}; }
 }};
}
vi.mock("@/lib/course-cms/access",()=>({courseBookingCatalog:()=>adapter(clients.booking)}));
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>adapter(clients.finance)}));

it.skipIf(!process.env.TEST_PG_DRIVER)("runs staffed and automatic participation, authentic HTTP reconciliation and atomic activity draws on isolated databases",async()=>{
 const server=createServer(async(req,res)=>{
  try{
   const result=await GET(new Request("http://"+req.headers.host+req.url,{headers:req.headers as Record<string,string>}));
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
   const create=async(mode:string,condition: { kind: string; value: string; reference?: string } = {kind:"product",value:product},quantity=1,cap=2)=>{
    const id=randomUUID();
    await finance.query(`insert into special_activity_designs(id,organization_id,title,status,published_design)
       values($1,$2,'QA activity','published',$3)`,[id,org,{
      title:"QA activity",eligibility:"manual",maxEntries:1,drawEnabled:false,
      prizePool:[{name:"第一獎",stock:1,weight:2},{name:"第二獎",stock:1,weight:1}],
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
   expect(await status()).toEqual(saleState);
  });
 }finally{vi.unstubAllEnvs();server.close();}
},30_000);

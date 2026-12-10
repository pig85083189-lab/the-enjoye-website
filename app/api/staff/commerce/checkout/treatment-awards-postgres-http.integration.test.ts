// @vitest-environment node
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect,it,vi } from "vitest";
import { POST } from "./route";
import { GET as readTopUpBag, POST as updateTopUpBag } from "../../stored-value/top-up-bag/route";

import { GET as readTopUpSale, POST as updateTopUpSale } from "../../special-activities/top-up-sale/route";
const ctx=vi.hoisted(()=>({current:null as any, failFinalize:false, role:"MANAGER", concurrentOrder:null as string|null, concurrentDb:null as any}));
function scalar(db:any,name:string,args:Record<string,unknown>){
  if(!/^[a-z_0-9]+$/.test(name)||Object.keys(args).some(key=>!/^[a-z_0-9]+$/.test(key))) throw Error("Unknown test RPC");
  const params=Object.entries(args);
  const values=params.map(([,value])=>value&&typeof value==="object"?JSON.stringify(value):value);
  const names=params.map(([key],index)=>key+"=>$"+(index+1)).join(",");
  const table = ["special_activity_treatment_award_options","package_component_options"].includes(name);
  return db.query((table?"select * from public.":"select public.")+name+"("+names+")"+(table?"":" value"),values)
    .then((result:any)=>({data:table?result.rows:result.rows[0]?.value,error:null}),(error:unknown)=>({data:null,error}));
}
vi.mock("@/lib/commerce/booking-source-checkout-server",()=>({readBookingCheckoutSource:async()=>({
  organizationAppId:"org-the-enjoye",checkoutAppId:"course-draft",sourceCustomerKey:"fixture-booking-source",locationAppId:"test-branch",
}),callBookingSourceCheckout:vi.fn()}));
vi.mock("@/lib/commerce/line-verified-booking-source-server",()=>({linkVerifiedLineBookingSource:async()=>({outcome:"already_linked"})}));
vi.mock("@/lib/commerce/commerce-remote-write-flag",()=>({isCommerceRemoteWritePilotEnabled:()=>true}));
vi.mock("@/lib/staff-auth/server",()=>({
  getAuthenticatedStaffMembership:async()=>({status:"ok",membership:{isActive:true,role:ctx.role,authUserId:ctx.current.actor,userId:"staff-fixture",locationIds:["test-branch"]}}),
  getServerStaffAuthUser:async()=>({id:ctx.current.actor}),
}));
vi.mock("@/lib/supabase/admin",()=>({createServiceRoleClient:()=>({
  rpc:(name:string,args:Record<string,unknown>)=>scalar(ctx.current.booking,name,args),
  from:(table:string)=>{
    if(table!=="special_activity_treatment_booking")throw Error(table);
    const chain={select:()=>chain,eq:()=>chain,neq:()=>chain,
      maybeSingle:async()=>({data:(await ctx.current.booking.query("select id,actor,state,request from special_activity_treatment_booking where draft_id=$1 and state<>'rejected'",[ctx.current.draft])).rows[0]??null})};
    return chain;
  },
})}));
vi.mock("@/lib/supabase/server",()=>({createClient:async()=>({
  rpc:(name:string,args:Record<string,unknown>)=>scalar(ctx.current.booking,name,args),
  from:(table:string)=>{
    let reference:string;
    const chain={select:()=>chain,limit:async()=>({data:(await ctx.current.booking.query(table==="checkout_payments"
        ?"select method from checkout_payments where checkout_draft_id=$1 limit 2"
        :"select id,app_id,name_snapshot from checkout_items where checkout_draft_id=$1",[ctx.current.draft])).rows,error:null}),eq:(key:string,value:string)=>{if(key==="app_id")reference=value;
      if(table==="checkout_payments"&&key==="checkout_draft_id"&&!ctx.current.activityWallet)return Promise.resolve({data:[{method:"CASH"}],error:null});
      return chain;},
      maybeSingle:async()=>({data:table==="services"?{id:ctx.current.courses[reference]}:{id:ctx.current.draft},error:null})};
    return chain;
  },
})}));
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>({
  from:(table:string)=>{
    if(table==="special_activity_current_top_up_releases"){
      return {select:()=>({eq:async (_column:string,value:string)=>({
        data:(await ctx.current.finance.query("select activity_id,version from special_activity_current_top_up_releases where organization_id=$1",[value])).rows,
        error:null,
      })})};
    }
    if(table==="special_activity_qualification_versions"){
      return {select:()=>({eq:(_activity:string,activity:string)=>({eq:(_version:string,version:number)=>({
        maybeSingle:async()=>({
          data:(await ctx.current.finance.query("select configuration from special_activity_qualification_versions where activity_id=$1 and version=$2",[activity,version])).rows[0]??null,
          error:null,
        }),
      })})})};
    }
    if(!["organizations","locations","customers"].includes(table))throw Error("Unexpected table");
    const filters:Record<string,unknown>={};
    const chain={select:()=>chain,eq:(key:string,value:unknown)=>{filters[key]=value;return chain;},
      maybeSingle:async()=>{
        const pairs=Object.entries(filters);
        if(pairs.some(([key])=>!["app_id","organization_id","is_active","status"].includes(key)))throw Error("Unexpected filter");
        const query="select id from public."+table+" where "+pairs.map(([key],i)=>key+"=$"+(i+1)).join(" and ");
        return {data:(await ctx.current.finance.query(query,pairs.map(([,value])=>value))).rows[0]??null,error:null};
      }};
    return chain;
  },
  rpc:(name:string,args:Record<string,unknown>)=>{
    if(["special_activity_finalize_treatment_awards","package_component_finalize"].includes(name)&&ctx.failFinalize)return Promise.resolve({data:null,error:{code:"TEST_OUTAGE"}});
    const db=name==="special_activity_top_up_staff_action" && args.p_order===ctx.concurrentOrder
      ? ctx.concurrentDb : ctx.current.finance;
    return scalar(db,name,args);
  },
})}));
vi.mock("@/lib/commerce/course-bag-checkout-quote",async original=>{
  const next=await original<typeof import("@/lib/commerce/course-bag-checkout-quote")>();
  const clients=await import("@/lib/supabase/server");
  const finance=await import("@/lib/supabase/beauty-os-finance");
  return {...next,readCourseBagCheckoutScope:async()=>({
    booking:await clients.createClient(),finance:finance.createBeautyOsFinanceClient(),
    row:{id:ctx.current.draft,customer_id:ctx.current.customer,updated_at:ctx.current.revision},
    customer:ctx.current.member,items:(await ctx.current.booking.query("select id,app_id,type,reference_id,name_snapshot,quantity,unit_price_minor::int,line_total_minor::int,discount_amount_minor::int from checkout_items where checkout_draft_id=$1",[ctx.current.draft])).rows,
  })};
});

it.skipIf(!process.env.TEST_PG_DRIVER).each(["award","package","package-wallet","activity-wallet"])("recovers a mixed-tender Booking receipt against the real %s ledger",async(mode)=>{
  const server=createServer(async(req,res)=>{
    try{
      const body:Buffer[]=[];for await(const chunk of req)body.push(chunk);
      const route=req.url?.startsWith("/top-up-sale") ? (req.method==="GET"?readTopUpSale:updateTopUpSale) : req.url?.startsWith("/top-up-bag") ? (req.method==="GET" ? readTopUpBag : updateTopUpBag) : POST;
      const response=await route(new Request("http://"+req.headers.host+req.url,{
        method:req.method,headers:{origin:req.headers.origin??"","content-type":"application/json"},
        body:req.method==="GET" ? undefined : Buffer.concat(body).toString(),
      }));
      res.writeHead(response.status,{"content-type":"application/json"});res.end(await response.text());
    }catch(error){res.writeHead(500);res.end(String(error));}
  });
  try {
    vi.stubEnv("SPECIAL_ACTIVITY_TREATMENT_CHECKOUT_ENABLED","true");
    server.listen(0,"127.0.0.1");await once(server,"listening");
    const address=server.address();if(!address||typeof address==="string")throw Error("Test HTTP unavailable");
    const origin="http://127.0.0.1:"+address.port;
    const {verifyCourseBagLaunch}=await import("../../../../../scripts/course-bag-launch.integration.mjs");
    const {runFirstSettlement}=await import("../../../../../scripts/course-bag-first-settlement.integration.mjs");
    const migration=async(path:string)=>readFile("supabase/"+path,"utf8");
    await verifyCourseBagLaunch(undefined,async({finance,second,member,status}:any)=>{

      await finance.query(await migration("migrations/20261204220000_special_activity_redemption.sql"));
      await finance.query(await migration("migrations/20261207150000_course_bag_custom_awards.sql"));
      await finance.query(await migration("migrations/20261207190000_special_activity_participation.sql"));
      await finance.query(await migration("migrations/20261207200000_special_activity_award_rights.sql"));
      await finance.query(await migration("migrations/20261207213000_special_activity_retail_awards.sql"));
      await finance.query(await migration("migrations/20261115140000_customer_wallet_identity.sql"));
      const sourceSql=await migration("migrations/20261115170000_booking_source_customer_links.sql");
      const walletSql=await migration("migrations/20261116143000_stored_value_line_checkout_gate.sql");
      for(const [sql,name] of [[sourceSql,"assert_booking_source_actor"],[sourceSql,"resolve_booking_source_customer"],
        [sourceSql,"open_booking_source_checkout"],[sourceSql,"save_booking_source_checkout"],[walletSql,"settle_booking_source_checkout"]]){
        const start=sql.indexOf("create or replace function public."+name+"(");
        if(start<0)throw Error("Missing production SQL "+name);
        await finance.query(sql.slice(start,sql.indexOf("$$;",start)+3));
      }
      const sale=await status();
      await finance.query(await migration("migrations/20261207223000_special_activity_treatment_awards.sql"));
      await finance.query(await migration("migrations/20261208110000_special_activity_top_up_amount.sql"));
      await runFirstSettlement({isolatedCheckout:async(bookingFixture:any)=>{
        const {booking,retry,actor,draft,customer,revision,lineA,lineB,org}=bookingFixture;
        await booking.query("alter table customers add column if not exists app_id text");
        await booking.query("insert into customers(id,organization_id,status,app_id) values($1,$2,'ACTIVE','fixture-booking-source')",[customer,org]);
        await booking.query(await migration("booking/20261207223000_special_activity_treatment_booking.sql"));
        const [courseA,courseB,addon,activity]=Array.from({length:4},randomUUID);
        await booking.query("update checkout_items set reference_id=$1 where app_id='addon'",["booking-addon:"+addon]);
        const fOrg="62bd49b6-a4c3-4da1-b53e-4746923685f1";
        const bookingTwin=(await finance.query("insert into customers(organization_id,full_name,app_id) values($1,'fixture POS customer','fixture-wallet-twin') returning id",[fOrg])).rows[0].id;
        await finance.query("insert into customer_wallet_identities(organization_id,booking_customer_id,wallet_customer_id,reason,confirmed_by_staff_id) values($1,$2,$3,'isolated verified member','staff-fixture')",[fOrg,bookingTwin,member]);
        await finance.query("insert into booking_source_customer_links(organization_id,source_customer_key,finance_booking_customer_id,status,evidence_kind) values($1,'fixture-booking-source',$2,'ACTIVE','CUSTOMER_PRESENT')",[fOrg,bookingTwin]);
        const wallet=(await finance.query("insert into stored_value_accounts(organization_id,customer_id) values($1,$2) returning id",[fOrg,member])).rows[0].id;
        await finance.query("insert into stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,effect_key,created_by_staff_id) values($1,$2,$3,'TOP_UP',$4,'fixture-wallet-credit','staff-fixture')",[fOrg,wallet,member,mode!=="award"?500:2500]);
        await finance.query("select set_config('request.jwt.claim.role','service_role',false)");
        await finance.query("insert into member_booking_finance_identity_links(organization_id,booking_organization_id,booking_customer_id,finance_customer_id) values($1,$2,$3,$4)",[fOrg,org,customer,member]);
        await finance.query("insert into special_activity_designs(id,organization_id,title,status,published_design,qualification_activated_at) values($1,$2,'fixture','published','{\"drawEnabled\":true}',now())",[activity,fOrg]);
        const grant=(await finance.query("insert into special_activity_entitlements(activity_id,member_id,grant_key,granted) values($1,$2,$3,10) returning id",[activity,member,randomUUID()])).rows[0].id;
        async function award(type:string,scope:string,amount:number){
          const prize=(await finance.query("insert into special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining) values($1,'fixture',1,1,0) returning id",[activity])).rows[0].id;
          const id=randomUUID();
          await finance.query("insert into special_activity_draw_records(id,activity_id,member_id,entitlement_id,prize_id,request_id,prize_name,award_snapshot) values($1,$2,$3,$4,$5,$6,'fixture',$7)",
            [id,activity,member,grant,prize,randomUUID(),{type,uses:1,amount,minimum:0,stackable:true,addons:scope===addon,items:[{kind:scope===addon?"addon":"service",id:scope}]}]);
          return id;
        }
        const [fixed,free,percent,wrong]=[
          await award("fixed_price",courseA,1000),await award("free_service",courseB,0),await award("percent_coupon",addon,10),await award("cash_coupon",courseA,50),
        ];
        ctx.current={...bookingFixture,finance,member,courses:{"course-a":courseA,"course-b":courseB}};
        const addonLine=(await booking.query("select id from checkout_items where app_id='addon'")).rows[0].id;
        if(mode==="activity-wallet"){
          ctx.current.activityWallet=true;
          for(const file of [
            "20261208133000_special_activity_current_top_up_checkout.sql","20261208150000_special_activity_top_up_operations.sql",
            "20261208163000_special_activity_top_up_release_approval.sql","20261209150000_special_activity_inline_top_up_pools.sql",
            "20261209153000_special_activity_top_up_publication.sql","20261209154000_special_activity_top_up_sales.sql",
            "20261209155000_special_activity_top_up_old_payment_fence.sql","20261209156000_special_activity_course_wallet.sql",
            "20261209161000_activity_course_wallet_verified_line_source.sql",
          ])await finance.query(await migration("migrations/"+file));
          // Match production: this member pays from their own verified LINE wallet.
          // No legacy wallet link or in-store confirmation record exists.
          const lineSql=await migration("migrations/20261116120000_line_verified_booking_source_link.sql");
          for(const name of ["line_binding_resolved_customer_id","line_binding_customer_in_org","current_line_subject_customers"]){
            const start=lineSql.indexOf("create or replace function public."+name+"(");
            if(start<0)throw Error("Missing LINE fixture SQL: "+name);
            await finance.query(lineSql.slice(start,lineSql.indexOf("$$;",start)+3));
          }
          await finance.query(await migration("migrations/20261117210000_accept_verified_line_source_for_checkout.sql"));
          await finance.query(await migration("beauty-os/verified_line_own_wallet_settlement.review.sql"));
          await finance.query("delete from customer_wallet_identities where wallet_customer_id=$1",[member]);
          await finance.query("delete from member_booking_finance_identity_links where finance_customer_id=$1",[member]);
          await finance.query("delete from booking_source_customer_links where finance_booking_customer_id=$1 or source_customer_key='fixture-booking-source'",[member]);
          await finance.query(`insert into booking_source_customer_links(organization_id,source_customer_key,finance_booking_customer_id,status,evidence_kind)
            values($1,'fixture-booking-source',$2,'ACTIVE','LINE_VERIFIED_SESSION')`,[fOrg,member]);
          const promotion="d2d3351d-116b-4e9c-983e-6d6a9b1684be";
          const lot="37efcf25-231e-4816-aeb4-2bdf29d99064";
          const bag="00e0ebdf-2b4e-4967-ae11-97690437e421";
          const location=(await finance.query("select id from locations where app_id='test-branch'")).rows[0].id;
          await finance.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$2,'isolated activity','published','{}')",[promotion,fOrg]);
          await finance.query("insert into special_activity_qualification_versions(activity_id,version,configuration,created_by) values($1,4,'{}','staff-fixture')",[promotion]);
          await finance.query(`insert into transactions(id,organization_id,location_id,customer_id,app_id,transaction_number,status,
              subtotal_minor,discount_total_minor,total_minor,currency,created_by_staff_id,completed_at)
            values($1,$2,$3,$4,'fixture-legacy-bag','fixture-legacy-bag','COMPLETED',500,0,500,'TWD','staff-fixture',now())`,[bag,fOrg,location,member]);
          await finance.query(`insert into special_activity_current_top_up_orders(id,organization_id,activity_id,version,pool_id,location_id,
               customer_id,opened_by,planned,tier,pool,expires_at,state,bag_receipt,prize_slot,percent_paid,principal_due,drawn_at)
            values($1,$2,$3,4,$3,$4,$5,'staff-fixture',6600,'{"name":"A","price":500}', 
               '[{"name":"85%"},{"name":"82%"}]',now()+interval '1 day','drawn',$6,2,82,5412,now())`,[lot,fOrg,promotion,location,member,bag]);
          await expect(finance.query("select special_activity_current_top_up_settle($1,$2,'staff-fixture','CASH',5412)",[lot,fOrg])).rejects.toThrow("top_up_principal_rule_review");
          const converted=(await finance.query("select public.activity_course_wallet_convert_legacy($1,$2,'staff-fixture') value",[fOrg,lot])).rows[0].value;
          expect(converted).toMatchObject({principal:6600,bagReceipt:bag,rate:82,needsRuleConfirmation:false,state:"drawn",principalReceipt:null});
          const funded=await Promise.all([finance,second].map(c=>c.query(
            "select special_activity_current_top_up_settle($1,$2,'staff-fixture','CASH',6600) value",[lot,fOrg])));
          expect(funded[0].rows[0].value).toBe(funded[1].rows[0].value);
          const summary=()=>finance.query("select activity_course_wallet_summary($1,$2) value",[fOrg,member]).then((r:{rows:{value:unknown}[]})=>r.rows[0].value);
          expect(await summary()).toMatchObject({total:7100,general:500,lots:[{remaining:6600,rate:82}]});
          await expect(finance.query(`insert into stored_value_ledger_entries(organization_id,account_id,customer_id,type,
            amount_delta_minor,effect_key,created_by_staff_id) values($1,$2,$3,'PAYMENT',-501,'general-cannot-take-lot','staff-fixture')`,
            [fOrg,wallet,member])).rejects.toThrow("儲值金餘額不足");
          const send=(action:string,activityWallet?:object,extra={})=>fetch(origin+"/api/staff/commerce/checkout",{
            method:"POST",headers:{origin,"content-type":"application/json"},
            body:JSON.stringify({action,draftId:"course-draft",expectedUpdatedAt:revision,activityWallet,...extra}),
          });
          const blocked=await (await send("activity_wallet_quote")).json();
          expect(blocked).toMatchObject({available:true,blocked:true});
          const checkoutId=randomUUID();
          expect((await send("settle",{checkoutId,lotId:lot,total:2952})).status).toBe(409);
          await booking.query("delete from checkout_items where app_id='addon'");
          await booking.query(`insert into checkout_payments(organization_id,checkout_draft_id,method,amount_minor)
            values($1,$2,'CARD',10)`,[org,draft]);
          expect(await (await send("activity_wallet_quote")).json()).toMatchObject({available:true,blocked:true});
          expect((await send("settle",{checkoutId,lotId:lot,total:2952})).status).toBe(409);
          await booking.query("delete from checkout_payments where method='CARD'");
          const quote=await (await send("activity_wallet_quote")).json();
          expect(quote).toMatchObject({available:true,blocked:false,regular:3600,lots:[{id:lot,payable:2952}]});
          expect((await send("settle",{checkoutId,lotId:lot,total:2952},{courseBag:{}})).status).toBe(400);
          const input={checkoutId,lotId:lot,total:2952};
          await booking.query("create function fixture_block_lot_post() returns trigger language plpgsql as $$begin raise exception 'fixture_booking_offline';end;$$; create trigger fixture_block_lot_post before insert on transactions for each row execute function fixture_block_lot_post()");
          const pending=await send("settle",input);
          expect(pending.status,await pending.clone().text()).toBe(503);
          expect(await summary()).toMatchObject({total:4148,general:500,lots:[{remaining:3648}]});
          await booking.query("drop trigger fixture_block_lot_post on transactions");
          const resumed=await send("settle",input);
          expect(resumed.status,await resumed.clone().text()).toBe(200);
          expect((await send("settle",input)).status).toBe(200);
          expect((await booking.query("select total_minor::int total from transactions")).rows).toEqual([{total:2952}]);
          const primary=(await finance.query("select id,transaction_id from stored_value_ledger_entries where effect_key='booking-checkout:course-draft' and type='PAYMENT'")).rows;
          expect(primary).toHaveLength(1);
          await booking.query("update transactions set status='VOIDED',voided_at=now() where status='COMPLETED'");
          expect((await send("settle",input)).status).toBe(409);
          expect((await send("settle",input)).status).toBe(409);
          expect(await summary()).toMatchObject({total:7100,general:500,lots:[{remaining:6600,history:[{state:"reversed",original:3600,amount:2952}]}]});
          expect((await finance.query("select count(*)::int n from stored_value_ledger_entries where reverses_entry_id=$1",[primary[0].id])).rows[0].n).toBe(1);
          const oneCourse={id:lineA,app:"race-line",kind:"SERVICE",reference:"course-a",quantity:1,unit:5000,regular:5000};
          const args=(app:string)=>({
            p_org:fOrg,p_checkout:randomUUID(),p_lot:lot,p_customer:member,p_draft:randomUUID(),p_booking_customer:customer,
            p_lines:[oneCourse],p_total:4100,p_app:app,p_source:"fixture-booking-source",p_location:"test-branch",p_staff:"staff-fixture",
          });
          await second.query("select set_config('request.jwt.claim.role','service_role',false)");
          const raced=await Promise.all([scalar(finance,"activity_course_wallet_debit",args("activity-race-one")),
                                        scalar(second,"activity_course_wallet_debit",args("activity-race-two"))]);
          expect(raced.map(r=>r.data?.state).sort()).toEqual(["debited","rejected"]);
          expect(await summary()).toMatchObject({total:3000,general:500,lots:[{remaining:2500}]});
          return;
        }
        if(mode!=="award"){
          vi.stubEnv("BEAUTY_OS_PACKAGE_COMPONENTS_ENABLED","1");
          await finance.query(await migration("migrations/20261208213000_package_component_entitlements.sql"));
          await finance.query(await migration("migrations/20261208214000_package_component_wallet.sql"));
          await booking.query(await migration("booking/20261208213000_package_component_checkout_evidence.sql"));
          await finance.query("select set_config('request.jwt.claim.sub',(select auth_user_id::text from staff_auth_memberships limit 1),false)");
          const existingCourse=(await finance.query("select id from services where app_id='course-a'")).rows[0].id;
          const plan=randomUUID();
          const anotherAddon=randomUUID();
          await booking.query(`insert into checkout_items(organization_id,checkout_draft_id,app_id,type,reference_id,name_snapshot,unit_price_minor,quantity,line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order)
            select organization_id,checkout_draft_id,'another-addon','CUSTOM',$2,'Additional fixture addon',250,1,250,0,250,90
            from checkout_items where checkout_draft_id=$1 and app_id='addon'`,[draft,"booking-addon:"+anotherAddon]);
          const items=[
            {kind:"SERVICE",id:existingCourse,reference:"course-a",name:"Main package",units:2},
            {kind:"CUSTOM",id:addon,reference:"booking-addon:"+addon,name:"Addon package",units:2},
            {kind:"CUSTOM",id:anotherAddon,reference:"booking-addon:"+anotherAddon,name:"Second addon package",units:3},
          ];
          await finance.query("insert into package_definitions(id,organization_id,app_id,name,included_services,session_count,price_minor,component_plan) values($1,$2,'fixture-components','Component plan',$3,2,3600,$4)",
            [plan,fOrg,JSON.stringify([{serviceId:existingCourse,sessionsPerRedemption:1}]),JSON.stringify(items)]);
          await finance.query("select open_package_purchase_checkout('package-component-test','fixture-member','test-branch','fixture-components')");
          if (mode === "package-wallet") {
            await finance.query(await migration("beauty-os/stored_value_checkout_atomic.sql"));
            await finance.query(await migration("migrations/20261208215000_package_wallet_purchase.sql"));
            await finance.query(`insert into stored_value_ledger_entries
              (organization_id,account_id,customer_id,type,amount_delta_minor,effect_key,created_by_staff_id)
              values($1,$2,$3,'TOP_UP',3600,'fixture-wallet-package-credit','staff-fixture')`,[fOrg,wallet,member]);
            const purchase=(await finance.query(`select finance_package_wallet_purchase_bridge(
              'WALLET_SETTLE',(select auth_user_id from staff_auth_memberships limit 1),'package-component-test',
              null,null,null,(select updated_at from checkout_drafts where app_id='package-component-test'),$1,$2) as receipt`,
              [JSON.stringify([{method:"STORED_VALUE",amount:3600}]),plan])).rows[0].receipt;
            expect(purchase.customerPackageDbId).toBeTruthy();
            expect((await finance.query(`select count(*)::int n from stored_value_ledger_entries
              where account_id=$1 and type='PAYMENT' and amount_delta_minor=-3600`,[wallet])).rows[0].n).toBe(1);
          } else {
            await finance.query("insert into checkout_payments(organization_id,checkout_draft_id,app_id,method,amount_minor) select organization_id,id,'fixture-package-cash','CASH',3600 from checkout_drafts where app_id='package-component-test'");
            await finance.query("select settle_checkout_with_package_purchase('package-component-test',(select updated_at from checkout_drafts where app_id='package-component-test'),$1)",[plan]);
          }
          ctx.current.courses["course-a"]=existingCourse;
          const send=(action:string,packageComponents?:object)=>fetch(origin+"/api/staff/commerce/checkout",{
            method:"POST",headers:{origin,"content-type":"application/json"},
            body:JSON.stringify({action,draftId:"course-draft",expectedUpdatedAt:revision,packageComponents}),
          });
          const quote=await send("package_component_quote");
          expect(quote.status).toBe(200);
          const data=await quote.json();
          const selected=data.lines.filter((line:any)=>line.rights.length);
          expect(selected.length).toBe(3);
          const total=data.lines.reduce((sum:number,line:any)=>sum+(line.rights.length?0:line.regular),0);
          const checkoutId=randomUUID();
          const input={checkoutId,confirmed:true,total,selections:selected.map((line:any)=>({lineId:line.id,entitlementId:line.rights[0].entitlement_id})),
            payments:mode==="package-wallet"?[{method:"STORED_VALUE",amount:total}]
              :[{method:"STORED_VALUE",amount:1000},{method:"CASH",amount:total-1000}]};
          expect(total).toBeGreaterThan(1000);
          const declinedId=randomUUID();
          const declined=await send("settle",{...input,checkoutId:declinedId});
          expect(declined.status,await declined.clone().text()).toBe(409);
          expect((await declined.json()).state).toBe("rejected");
          expect((await finance.query("select state from package_component_checkouts where id=$1",[declinedId])).rows[0].state).toBe("rejected");
          expect((await finance.query("select count(*)::int n from stored_value_ledger_entries where effect_key='booking-checkout:course-draft' and type='PAYMENT'")).rows[0].n).toBe(0);
          expect((await booking.query("select count(*)::int n from transactions")).rows[0].n).toBe(0);
          await finance.query("insert into stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,effect_key,created_by_staff_id) values($1,$2,$3,'TOP_UP',2000,'fixture-wallet-reload','staff-fixture')",[fOrg,wallet,member]);
          await booking.query("create function fixture_block_package_payment() returns trigger language plpgsql as $$begin raise exception 'fixture_payment_failed';end;$$; create trigger fixture_block_package_payment before insert on transactions for each row execute function fixture_block_package_payment()");
          expect((await send("settle",input)).status).toBe(503);
          expect((await booking.query("select count(*)::int n from transactions")).rows[0].n).toBe(0);
          expect((await finance.query("select state from package_component_checkouts where id=$1",[checkoutId])).rows[0].state).toBe("held");
          await booking.query("drop trigger fixture_block_package_payment on transactions");
          ctx.failFinalize=true;
          expect((await send("settle",input)).status).toBe(503);
          expect((await booking.query("select count(*)::int n from transactions")).rows[0].n).toBe(1);
          expect((await finance.query("select state from package_component_checkouts where id=$1",[checkoutId])).rows[0].state).toBe("held");
          ctx.failFinalize=false;
          const recovered=await send("settle",input);
          expect(recovered.status,await recovered.clone().text()).toBe(200);
          expect((await send("settle",input)).status).toBe(200);
          expect((await send("settle",{...input,payments:[{method:"CASH",amount:total}]})).status).toBe(409);
          expect((await finance.query("select count(*)::int n from stored_value_ledger_entries where effect_key='booking-checkout:course-draft' and type='PAYMENT'")).rows[0].n).toBe(1);
          const history=(await finance.query("select * from package_component_history($1,$2)",[fOrg,member])).rows;
          expect(history.length).toBe(3);
          expect(history.map((row:any)=>[row.name,Number(row.remaining),row.uses.length])).toEqual([
            ["Addon package",1,1],["Second addon package",2,1],["Main package",1,1],
          ]);
          expect(new Set(history.map((row:any)=>row.uses[0].receipt)).size).toBe(1);
          const tenders=(await booking.query("select method::text,amount_minor::int amount from transaction_payments order by app_id")).rows;
          expect(tenders).toEqual(mode==="package-wallet"?[{method:"STORED_VALUE",amount:total}]
            :[{method:"CASH",amount:total-1000},{method:"STORED_VALUE",amount:1000}]);
          await booking.query("update transactions set status='VOIDED',voided_at=now() where status='COMPLETED'");
          expect((await send("settle",input)).status).toBe(409);
          expect((await finance.query("select state from package_component_checkouts where id=$1",[checkoutId])).rows[0].state).toBe("review");
          return;
        }
        const selections=[{lineId:lineA,awardId:fixed},{lineId:lineB,awardId:free},{lineId:addonLine,awardId:percent}];
        const request=(action:string,activityAward?:object)=>fetch(origin+"/api/staff/commerce/checkout",{
          method:"POST",headers:{origin,"content-type":"application/json"},
          body:JSON.stringify({action,draftId:"course-draft",expectedUpdatedAt:revision,activityAward}),
        });
        expect((await request("activity_award_quote")).status).toBe(200);
        expect((await request("settle",{checkoutId:randomUUID(),selections:[{lineId:lineB,awardId:wrong}],confirmed:true,total:4849,payments:[{method:"CASH",amount:4849}]})).status).toBe(409);
        expect((await booking.query("select count(*)::int n from transactions")).rows[0].n).toBe(0);
        const checkoutId=randomUUID();
        const total=2170;
        const selection={checkoutId,selections,confirmed:true,total,payments:[{method:"STORED_VALUE",amount:1000},{method:"CARD",amount:1170}]};
        const invalid=await request("settle",{...selection,payments:[{method:"PACKAGE",amount:1000},{method:"CARD",amount:1170}]});
        expect(invalid.status).toBe(400);
        await booking.query("create function fixture_block_payment() returns trigger language plpgsql as $$begin raise exception 'fixture_payment_failed';end;$$; create trigger fixture_block_payment before insert on transactions for each row execute function fixture_block_payment()");
        const paymentFailed=await request("settle",selection);
        expect(paymentFailed.status).toBe(503);
        expect((await retry.query("select count(*)::int n from transactions")).rows[0].n).toBe(0);
        expect((await finance.query("select count(*)::int n from special_activity_award_uses where request_id=$1",[checkoutId])).rows[0].n).toBe(0);
        expect((await finance.query("select state from special_activity_treatment_checkout where id=$1",[checkoutId])).rows[0].state).toBe("held");
        await booking.query("drop trigger fixture_block_payment on transactions");
        ctx.failFinalize=true;
        const interrupted=await request("settle",selection);
        expect(interrupted.status,await interrupted.clone().text()).toBe(503);
        expect((await booking.query("select count(*)::int n from transactions")).rows[0].n).toBe(1);
        expect((await finance.query("select count(*)::int n from special_activity_award_uses where request_id=$1",[checkoutId])).rows[0].n).toBe(0);
        const evidence=(await retry.query("select special_activity_read_treatment_evidence($1) value",[checkoutId])).rows[0].value;
        expect(evidence.total).toBe(total);
        expect(evidence.tenders.map((row:any)=>row.amount)).toEqual([1170,1000]);
        expect((await finance.query("select count(*)::int n from stored_value_ledger_entries where effect_key='booking-checkout:course-draft' and type='PAYMENT'")).rows[0].n).toBe(1);
        expect(evidence.lines.reduce((sum:number,line:any)=>sum+line.regular,0)).toBe(4899);
        const held=(await second.query("select special_activity_treatment_uses_available($1,1) available",[fixed])).rows[0].available;
        expect(held).toBe(false);
        await expect(retry.query("update checkout_drafts set updated_at=now() where id=$1",[draft])).rejects.toThrow("activity_award_checkout_locked");
        const cash=(await finance.query("select special_activity_award_saving('cash_coupon',50,1800,'service') value")).rows[0].value;
        expect(Number(cash)).toBe(50);
        const secondDraft=randomUUID();
        const compete=await scalar(second,"special_activity_hold_treatment_awards",{
          p_org:fOrg,p_checkout:randomUUID(),p_member:member,p_draft:secondDraft,p_booking_customer:customer,
          p_lines:[{id:lineA,app:"a",scope:courseA,kind:"SERVICE",reference:"course-a",quantity:1,unit:1800,regular:1800}],
          p_selections:[{line_id:lineA,award_id:fixed}],p_total:1000,p_tenders:[{id:"second",method:"CASH",amount:1000}],
        });
        expect(compete.data?.state).toBe("rejected");
        ctx.failFinalize=false;
        expect((await request("settle")).status).toBe(200);
        expect((await request("settle",selection)).status).toBe(200);
        const concurrent=await Promise.all([finance,second].map(connection=>connection.query("select special_activity_finalize_treatment_awards($1,$2) value",[checkoutId,evidence])));
        expect(concurrent.map(r=>r.rows[0].value)).toEqual(["completed","completed"]);
        expect((await finance.query("select count(*)::int n from special_activity_award_uses where request_id=$1",[checkoutId])).rows[0].n).toBe(3);
        await booking.query("update transactions set status='VOIDED',voided_at=now() where id=$1",[evidence.receipt]);
        expect((await request("settle")).status).toBe(409);
        expect((await finance.query("select count(*)::int n from special_activity_treatment_receipts($1,$2,$3) where status='VOIDED'",[fOrg,activity,member])).rows[0].n).toBe(3);
        expect((await finance.query("select count(*)::int n from special_activity_treatment_receipts($1,$2,$3)",[fOrg,activity,randomUUID()])).rows[0].n).toBe(0);
        const enabled=randomUUID();
        const settings={runtimeVersion:2,mode:"manual"};
        const pool=[
          ["fixed_price",1000,"service"],["cash_coupon",50,"service"],["percent_coupon",10,"addon"],
          ["free_service",0,"service"],["free_product",0,"product"],["package_price",1000,"package"],
          ["pickup",0,""],["points",20,""],
        ].map(([type,amount,kind])=>({name:String(type),stock:1,weight:1,policy:{
          type,amount,items:kind?[{id:kind==="addon"?addon:courseA,kind}]:[],expiry:"never",uses:1,
          minimum:0,stackable:false,addons:kind==="addon",transferable:false,
        }}));
        await finance.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$2,'all types','published',$3)",[enabled,fOrg,{prizePool:pool}]);
        await finance.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,1,'manager',$2)",[enabled,settings]);
        const activate=(name:string)=>finance.query("select "+name+"($1,$2,(select updated_at from special_activity_designs where id=$2),1) value",[fOrg,enabled]);
        await expect(activate("special_activity_confirm_activation")).rejects.toThrow("award_policy_not_ready");
        expect((await activate("special_activity_confirm_transaction_award_activation")).rows[0].value).toBe(8);
        await expect(activate("special_activity_confirm_transaction_award_activation")).rejects.toThrow("version_conflict");
        expect((await finance.query("select sum(amount_delta_minor)::int balance from stored_value_ledger_entries where account_id=$1",[wallet])).rows[0].balance).toBe(1500);
        // The production top-up RPC is the source of paid principal. Replay
        // the same receipt and reconcile with a second connection.
        await finance.query(await migration("beauty-os/stored_value_top_up_line_gate_v2.sql"));
        const eligible = randomUUID(), draftOnly = randomUUID();
        const sku = randomUUID(), poolA = randomUUID(), poolB = randomUUID();
        const topUpConfig={runtimeVersion:2,mode:"automatic",logic:"AND",checkoutActive:true,
          conditions:[{kind:"top_up",amountMode:"range",value:"12000",maximum:"19999"}],
          perGrant:1,dailyCap:5,monthlyCap:5,activityCap:5,validDays:30};
        const onePrize={prizePool:[{name:"fixture prize",weight:1,stock:5}]};
        for(const id of [eligible,draftOnly]){
          await finance.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$2,'test','published',$3)",
            [id,fOrg,onePrize]);
        }
        for(const id of [poolA,poolB]){
          await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft) values($1,$2,'pool','draft',$3)",
            [id,fOrg,onePrize]);
        }
        await finance.query("insert into products(id,organization_id,name,price_minor,currency,is_active) values($1,$2,'test',500,'TWD',true)",[sku,fOrg]);
        const save=(id:string,data:object)=>finance.query("select special_activity_qualification_save($1,$2,0,'manager',$3) value",[fOrg,id,data]);
        const tier=(name:string,minimum:string,maximum:string|null,poolActivityId:string)=>({name,minimum,maximum,poolActivityId,productId:sku,price:500,perTransaction:1,perMember:null});
        const tierDraft=(a:unknown,b:unknown)=>({...topUpConfig,checkoutActive:false,topUpTiers:[a,b]});
        expect((await save(draftOnly,tierDraft(tier("A","6600","12000",poolA),tier("B","12000",null,poolB)))).rows[0].value).toBeNull();
        expect((await save(draftOnly,tierDraft(tier("A","6600","11999",poolA),tier("B","12000",null,poolB)))).rows[0].value).toBe(1);
        await expect(finance.query("select special_activity_enable_qualification($1,$2,(select updated_at from special_activity_designs where id=$2))",[fOrg,draftOnly])).rejects.toThrow("paid_bag_checkout_not_ready");
        await expect(finance.query("select special_activity_confirm_transaction_award_activation($1,$2,(select updated_at from special_activity_designs where id=$2),1)",[fOrg,draftOnly])).rejects.toThrow("paid_bag_checkout_not_ready");
        expect((await save(eligible,topUpConfig)).rows[0].value).toBe(1);
        await finance.query("select special_activity_enable_qualification($1,$2,(select updated_at from special_activity_designs where id=$2))",[fOrg,eligible]);
        const fLocation=(await finance.query("select id from locations where app_id='test-branch'")).rows[0].id;
        const addPrincipal=async(amount:number,key:string) => (await finance.query(
          "select * from post_stored_value_top_up_v1($1,$2,$3,'staff-fixture',$4,$5,'CASH')",[fOrg,member,fLocation,amount,key])).rows[0];
        const key="top-up:"+randomUUID(), source=await addPrincipal(12000,key);
        expect((await addPrincipal(12000,key)).entry_id).toBe(source.entry_id);
        await addPrincipal(11999,"top-up:"+randomUUID());
        await finance.query("insert into stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,effect_key,created_by_staff_id,reason) values($1,$2,$3,'ADJUSTMENT',12000,$4,'staff-fixture','bonus fixture')",[fOrg,source.account_id,member,"bonus:"+randomUUID()]);
        await Promise.all([finance,second].map((db:any)=>db.query("select special_activity_checkout_batch($1)",[fOrg])));
        const events=async()=> (await finance.query("select transaction_id,state from special_activity_checkout_events where activity_id=$1 and state<>'skipped'",[eligible])).rows;
        expect(await events()).toEqual([{transaction_id:source.entry_id,state:"granted"}]);
        await finance.query("insert into stored_value_ledger_entries(organization_id,account_id,customer_id,type,amount_delta_minor,effect_key,created_by_staff_id,reverses_entry_id) values($1,$2,$3,'REVERSAL',-12000,$4,'staff-fixture',$5)",[fOrg,source.account_id,member,"reversal:"+randomUUID(),source.entry_id]);
        await finance.query("select special_activity_checkout_batch($1)",[fOrg]);
        expect(await events()).toEqual([{transaction_id:source.entry_id,state:"revoked"}]);
        await finance.query(await migration("migrations/20261208123000_special_activity_top_up_bag_settlement.sql"));
        await finance.query("update products set tracks_inventory=false where id=$1",[sku]);
        const newRules={...topUpConfig,checkoutActive:false,
          topUpTiers:[tier("A","6600","11999",poolA),{...tier("B","12000",null,poolB),perTransaction:null}]};
        expect((await finance.query("select special_activity_qualification_save($1,$2,1,'manager',$3) value",
          [fOrg,draftOnly,newRules])).rows[0].value).toBe(2);
        const tx=(db:any,requestId:string,quantity:number,received:number,principal=12000,memberId=member)=>
          db.query("select special_activity_stage_top_up_bag_payment($1,$2,2,$3,$4,'staff-fixture',$5,$6,$7,$8,'CREDIT_CARD') receipt",
            [fOrg,draftOnly,fLocation,memberId,requestId,principal,quantity,received]);
        const countPaid=async()=> (await finance.query("select count(*)::int n from special_activity_top_up_bag_units where state='paid'")).rows[0].n;
        const balance = async()=> Number((await finance.query("select sum(amount_delta_minor) balance from stored_value_ledger_entries where account_id=$1",[wallet])).rows[0].balance);
        const before=await balance();
        const orderId=randomUUID();
        await expect(tx(finance,orderId,2,12000)).rejects.toThrow("top_up_bag_invalid_total_or_quantity");
        await expect(tx(finance,orderId,2,6000,5000)).rejects.toThrow("top_up_bag_tier_mismatch");
        await expect(tx(finance,orderId,2,7600,6600)).rejects.toThrow("top_up_bag_invalid_total_or_quantity");
        await expect(tx(finance,orderId,2,13000,12000,randomUUID())).rejects.toThrow("Customer not found");
        // Make the retail leg fail after the top-up leg has run.
        await finance.query("update products set tracks_inventory=true where id=$1",[sku]);
        await expect(tx(finance,orderId,2,13000)).rejects.toThrow("Insufficient product stock");
        expect(await balance()).toBe(before);
        expect(await countPaid()).toBe(0);
        await finance.query("update products set tracks_inventory=false where id=$1",[sku]);
        const same=await Promise.all([finance,second].map(db=>tx(db,orderId,2,13000)));
        const receipt=same[0].rows[0].receipt;
        expect(same[1].rows[0].receipt).toBe(receipt);
        expect(await balance()).toBe(before+12000);
        expect(await countPaid()).toBe(2);
        await expect(tx(finance,orderId,1,12500)).rejects.toThrow("top_up_bag_request_changed");
        const recorded=(await finance.query(`select o.pool_activity_id,o.tier_snapshot->>'name' tier,t.total_minor,
            (select sum(p.amount_minor) from transaction_payments p where p.transaction_id=t.id) paid
          from special_activity_top_up_bag_orders o join transactions t on t.id=o.receipt_id
          where o.request_id=$1`,[orderId])).rows[0];
        expect(recorded).toMatchObject({pool_activity_id:poolB,tier:"B",total_minor:"1000",paid:"1000"});
        const finalSlots=await Promise.allSettled([finance,second].map(db=>tx(db,randomUUID(),2,13000)));
        expect(finalSlots.filter(result=>result.status==="fulfilled")).toHaveLength(1);
        expect(finalSlots.filter(result=>result.status==="rejected").map(result=>String(result.reason))).toEqual([expect.stringMatching(/top_up_bag_allocation_limit/)]);
        expect(await countPaid()).toBe(4);
        await finance.query("update transactions set status='VOIDED',voided_at=now(),voided_by='staff-fixture',void_reason='fixture refund' where id=$1",[receipt]);
        const reconcile=async()=> (await finance.query("select special_activity_stage_reconcile_top_up_bag($1,$2) n",[fOrg,orderId])).rows[0].n;
        expect(await reconcile()).toBe(2);
        expect(await reconcile()).toBe(0);
        expect(await countPaid()).toBe(2);
        await finance.query("update special_activity_designs set draft=$2 where id=$1",[
          poolB,{prizePool:[{name:"changed prize",weight:1,stock:10}]},
        ]);
        await expect(tx(finance,randomUUID(),1,12500)).rejects.toThrow("top_up_bag_pool_unavailable");
        expect((await finance.query("select pool_snapshot from special_activity_top_up_bag_orders where request_id=$1",[orderId])).rows[0].pool_snapshot)
          .toEqual(onePrize.prizePool);
        expect((await finance.query(`select has_function_privilege('service_role',
         'public.special_activity_stage_top_up_bag_payment(uuid,uuid,integer,uuid,uuid,text,uuid,bigint,integer,bigint,text)','execute') allowed`)).rows[0].allowed).toBe(false);
        await finance.query(await migration("migrations/20261208133000_special_activity_current_top_up_checkout.sql"));
        const discountedActivity=randomUUID(), [lowPool,highPool]=[randomUUID(),randomUUID()];
        const discountedPool={prizePool:[{name:"8 折",weight:1,stock:1,policy:{type:"percent_coupon",amount:20}}]};
        for (const poolId of [lowPool,highPool])
          await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft) values($1,$2,'pool','draft',$3)",
            [poolId,fOrg,discountedPool]);
        await finance.query("insert into special_activity_designs(id,organization_id,title,status) values($1,$2,'discounted top-up','draft')",[discountedActivity,fOrg]);
        expect((await save(discountedActivity,tierDraft(tier("A","6600","11999",lowPool),tier("B","12000",null,highPool)))).rows[0].value).toBe(1);
        const discountedOrder=randomUUID();
        const newOrder=(order:string,who=member,planned=12000)=>finance.query(
          "select special_activity_current_top_up_open($1,$2,$3,1,$4,$5,'staff-fixture',$6)",[order,fOrg,discountedActivity,who,fLocation,planned]);
        const payBag=(db:any,order=discountedOrder)=>db.query("select special_activity_current_top_up_bag_paid($1,$2,'staff-fixture','CARD',500) id",[order,fOrg]);
        const drawTopUp=(db:any,order=discountedOrder,who=member)=>db.query("select special_activity_current_top_up_draw($1,$2,$3) percent",[order,fOrg,who]);
        const payPrincipal=(db:any,amount=9600,order=discountedOrder)=>db.query(
          "select special_activity_current_top_up_settle($1,$2,'staff-fixture','CARD',$3) id",[order,fOrg,amount]);
        const review=(order:string)=>finance.query(
          "select special_activity_current_top_up_request_cancel($1,$2,'staff-fixture','isolated review fixture') state",[order,fOrg]);
        const readTopUp=async(order=discountedOrder)=> (await finance.query(
          "select state,tier->>'name' as tier,planned,percent_paid,principal_due,unknown_stage from special_activity_current_top_up_orders where id=$1",[order])).rows[0];
        const unknown=(stage:string,order=discountedOrder)=>finance.query(
          "select special_activity_current_top_up_mark_unknown($1,$2,'staff-fixture',$3) marked",[order,fOrg,stage]);
        const balanceBeforeDiscount=await balance();
        await newOrder(discountedOrder);
        expect(await readTopUp()).toMatchObject({state:"pending_bag",tier:"B",planned:"12000",percent_paid:null});
        await expect(drawTopUp(finance)).rejects.toThrow("top_up_draw_unavailable");
        await expect(payPrincipal(finance)).rejects.toThrow("top_up_principal_payment_invalid");
        expect((await unknown("bag")).rows[0].marked).toBe(true);
        expect(await readTopUp()).toMatchObject({state:"pending_bag",unknown_stage:"bag"});
        const bagReceipts=await Promise.all([finance,second].map(db=>payBag(db)));
        expect(bagReceipts[0].rows[0].id).toBe(bagReceipts[1].rows[0].id);
        const foreignMember=randomUUID();
        await finance.query("insert into customers(id,organization_id,full_name) values($1,$2,'second fixture member')",[foreignMember,fOrg]);
        await finance.query("insert into member_line_customer_links values($1,$2,$3,now())",[fOrg,foreignMember,"b1".repeat(32)]);
        await expect(drawTopUp(finance,discountedOrder,foreignMember)).rejects.toThrow("top_up_draw_unavailable");
        const otherOrder=randomUUID();
        await newOrder(otherOrder,foreignMember);
        await expect(payBag(second,otherOrder)).rejects.toThrow("top_up_pool_sold_out");
        expect((await review(otherOrder)).rows[0].state).toBe("cancelled");
        const drawReplay=await Promise.all([finance,second].map(db=>drawTopUp(db)));
        expect(drawReplay.map(result=>result.rows[0].percent)).toEqual([80,80]);
        expect(await readTopUp()).toMatchObject({state:"drawn",tier:"B",planned:"12000",percent_paid:80,principal_due:"9600"});
        expect(await balance()).toBe(balanceBeforeDiscount);
        await expect(newOrder(discountedOrder,member,13000)).rejects.toThrow("top_up_order_changed");
        expect((await unknown("principal")).rows[0].marked).toBe(true);
        await expect(payPrincipal(finance,9500)).rejects.toThrow("top_up_principal_payment_invalid");
        expect(await readTopUp()).toMatchObject({state:"drawn",unknown_stage:"principal",percent_paid:80});
        const receipts=await Promise.all([finance,second].map(db=>payPrincipal(db)));
        expect(receipts[0].rows[0].id).toBe(receipts[1].rows[0].id);
        expect(await readTopUp()).toMatchObject({state:"settled",unknown_stage:null});
        expect(await balance()).toBe(balanceBeforeDiscount+12000);
        const accounting=(await finance.query(`select core.total_minor::int principal,bag.total_minor::int bag,
           (bag.total_minor+core.total_minor)::int collected,core.discount_total_minor::int saving,
           (select sum(amount_delta_minor)::int from stored_value_ledger_entries where transaction_id=core.id) credited
          from special_activity_current_top_up_orders o
          join transactions core on core.id=o.principal_receipt join transactions bag on bag.id=o.bag_receipt where o.id=$1`,
        [discountedOrder])).rows[0];
        expect(accounting).toEqual({principal:9600,bag:500,collected:10100,saving:2400,credited:12000});
        expect((await review(discountedOrder)).rows[0].state).toBe("review");
        expect((await drawTopUp(finance)).rows[0].percent).toBe(80);
        await expect(newOrder(randomUUID())).rejects.toThrow("top_up_review_required");
        expect(await balance()).toBe(balanceBeforeDiscount+12000);
        expect((await finance.query(
          "select has_function_privilege('service_role','public.special_activity_current_top_up_settle(uuid,uuid,text,text,bigint)','execute') allowed"
        )).rows[0].allowed).toBe(false);
        await finance.query(await migration("migrations/20261208150000_special_activity_top_up_operations.sql"));
        await finance.query("update customers set app_id='top-up-http-fixture' where id=$1",[foreignMember]);
        const httpInput={organizationId:"org-the-enjoye",locationId:"test-branch",customerId:"top-up-http-fixture",planned:11000};
        const httpOrder=randomUUID();
        const httpAction=(action:string,fields={})=>fetch(origin+"/top-up-bag",{
          method:"POST",headers:{origin,"content-type":"application/json"},
          body:JSON.stringify({...httpInput,action,orderId:httpOrder,...fields}),
        });
        const httpOffer=(orderId?:string)=>fetch(origin+"/top-up-bag?"+new URLSearchParams({...httpInput,planned:String(httpInput.planned),...(orderId?{orderId}:{})}));
        expect((await httpAction("open",{activityId:discountedActivity,version:1})).status).toBe(409);
        expect(await (await httpOffer()).json()).toBeNull();
        await finance.query("update special_activity_designs set status='published',published_design='{}'::jsonb where id=$1",[discountedActivity]);
        await finance.query("insert into special_activity_current_top_up_releases values($1,1,$2,true)",[discountedActivity,fOrg]);
        expect(await (await httpOffer()).json()).toMatchObject({offer:{activityId:discountedActivity,version:1,tier:"A"}});
        expect((await httpAction("open",{activityId:discountedActivity,version:1,locationId:"other-branch"})).status).toBe(403);
        expect(await (await httpAction("open",{activityId:discountedActivity,version:1})).json()).toMatchObject({id:httpOrder,state:"pending_bag"});
        const bagAttestation={method:"CREDIT_CARD",amount:500,manualPaymentConfirmed:true};
        expect((await httpAction("bag",bagAttestation)).status).toBe(409);
        expect(await (await httpAction("unknown-bag")).json()).toMatchObject({unknown:"bag"});
        const bagResult=await (await httpAction("bag",bagAttestation)).json();
        expect(bagResult).toMatchObject({state:"bag_paid"});
        expect((await (await httpAction("bag",bagAttestation)).json()).bagReceipt).toBe(bagResult.bagReceipt);
        const memberRpc=(who:string,order:string|null)=>finance.query(
          "select special_activity_top_up_member_order($1,$2,$3,$4) as value",[fOrg,who,discountedActivity,order]
        ).then((result:any)=>result.rows[0].value);
        expect(await memberRpc(member,httpOrder)).toBeNull();
        expect(await memberRpc(foreignMember,randomUUID())).toBeNull();
        if (process.env.TEST_MEMBER_APP_ROOT) {
          const [{serve}, subjects] = [createRequire(import.meta.url)("../../../../../scripts/free-bag-member-http-fixture.cjs"),
            ["U"+"a".repeat(32),"U"+"b".repeat(32)]];
          const [hash,otherHash]=subjects.map(subject=>createHash("sha256").update(subject).digest("hex"));
          await finance.query("create table if not exists member_finance_binding_challenges(organization_id uuid,line_subject_hash text,status text,confirmed_at timestamptz,confirmed_customer_id uuid)");
          await booking.query("create table if not exists member_contact_profiles(organization_id uuid,line_user_id_hash text,display_name text,contact_phone text)");
          for (const [who,subjectHash] of [[foreignMember,hash],[member,otherHash]]) {
            await finance.query("update member_line_customer_links set line_subject_hash=$2 where customer_id=$1",[who,subjectHash]);
            await booking.query("insert into member_contact_profiles(organization_id,line_user_id_hash,display_name,contact_phone) values('f59c48df-68d1-4718-822c-f03e21aa5d9d',$1,'隔離 LINE 會員','0900000000')",[subjectHash]);
          }
          const memberHttp=await serve(finance,booking);
          try {
            const payload={activityId:discountedActivity,requestId:randomUUID(),topUpOrderId:httpOrder};
            expect((await memberHttp.draw(payload)).status).toBe(401);
            expect((await memberHttp.draw(payload,memberHttp.session(subjects[0])+"tampered")).status).toBe(401);
            expect((await memberHttp.draw(payload,memberHttp.session(subjects[1]))).status).toBe(404);
            const first=await memberHttp.draw(payload,memberHttp.session(subjects[0]));
            expect(first.status,await first.clone().text()).toBe(200);
            expect(await first.json()).toMatchObject({prize:"8 折",remaining:0});
            expect(await (await memberHttp.draw(payload,memberHttp.session(subjects[0]))).json()).toMatchObject({prize:"8 折",remaining:0});
            expect(await memberRpc(foreignMember,httpOrder)).toMatchObject({id:httpOrder,state:"drawn",principal:8800});
          } finally { memberHttp.close(); }
        } else {
        expect(await memberRpc(foreignMember,httpOrder)).toMatchObject({id:httpOrder,state:"drawn",principal:8800});
        }
        expect(await (await httpOffer()).json()).toMatchObject({order:{id:httpOrder,principal:8800}});
        expect(await (await httpAction("unknown-principal")).json()).toMatchObject({unknown:"principal"});
        const principalAttestation={method:"CREDIT_CARD",amount:8800,manualPaymentConfirmed:true};
        const paid=await (await httpAction("principal",principalAttestation)).json();
        expect(paid).toMatchObject({state:"settled"});
        expect(await (await httpOffer(httpOrder)).json()).toMatchObject({order:{id:httpOrder,state:"settled",principalReceipt:paid.principalReceipt}});
        expect((await (await httpAction("principal",principalAttestation)).json()).principalReceipt).toBe(paid.principalReceipt);
        expect(await memberRpc(foreignMember,null)).toMatchObject({id:httpOrder,state:"settled",principalReceipt:paid.principalReceipt});
        expect(await (await httpAction("review",{reason:"isolated recovery review"})).json()).toMatchObject({state:"review"});
        expect(await (await httpOffer(httpOrder)).json()).toMatchObject({order:{
          state:"review",bagReceipt:bagResult.bagReceipt,principalReceipt:paid.principalReceipt}});
        expect((await finance.query(`select count(*)::int as completed,sum(total_minor)::int as total
          from transactions where id=any($1::uuid[]) and status='COMPLETED'`,[[bagResult.bagReceipt,paid.principalReceipt]])).rows[0])
          .toEqual({completed:2,total:9300});
        expect((await finance.query(`select
          has_function_privilege('authenticated','public.special_activity_top_up_member_order(uuid,uuid,uuid,uuid)','execute') as member,
          has_function_privilege('anon','public.special_activity_top_up_staff_offer(uuid,uuid,uuid,bigint,uuid)','execute') as guest`)).rows[0])
          .toEqual({member:false,guest:false});
        // An inline pool uses the parent activity for locking without sharing another tier's stock.
        for (const file of ["20261208163000_special_activity_top_up_release_approval.sql",
          "20261209150000_special_activity_inline_top_up_pools.sql",
          "20261209153000_special_activity_top_up_publication.sql","20261209154000_special_activity_top_up_sales.sql"]) {
          await finance.query(await migration("migrations/"+file));
        }
        await finance.query("update special_activity_current_top_up_releases set enabled=false where activity_id=$1",[discountedActivity]);
        const inlineActivity=randomUUID(), inlineSku=randomUUID(), tierMembers=[randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID()];
        const inlineTiers=[
          {name:"A",minimum:"6600",maximum:"6600",rate:85,price:500},
          {name:"B",minimum:"10000",maximum:"11999",rate:70,price:450},
          {name:"C",minimum:"20000",maximum:"20000",rate:68,price:500},
        ].map(({rate,...tier})=>({...tier,productId:tier.price===500?sku:inlineSku,poolId:randomUUID(),perTransaction:1,perMember:1,
          prizes:[{name:tier.name+" 獎",stock:1,weight:1,policy:{type:"percent_coupon",amount:100-rate,topUpOnly:true}}]}));
        await finance.query("insert into products(id,organization_id,name,price_minor,currency,is_active,tracks_inventory) values($1,$2,'第二種費用',450,'TWD',true,false)",[inlineSku,fOrg]);
        const cloudDraft={title:"inline pools",rules:"每袋售價 NT$500，課程費用另計",subtitle:"袋袋有獎・單堂最低 $1,140",
          cover:"kept-cover",background:"kept-background",animation:"kept-animation",prizePool:[]};
        const displayRevision=(await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft) values($1,$2,'inline pools','draft',$3) returning updated_at::text",
          [inlineActivity,fOrg,cloudDraft])).rows[0].updated_at;
        const config={...topUpConfig,checkoutActive:false,topUpTiers:inlineTiers};
        const saveInline=(value:unknown)=>finance.query("select special_activity_qualification_save($1,$2,0,'manager',$3) value",[fOrg,inlineActivity,value]);
        expect((await saveInline({...config,topUpTiers:[inlineTiers[0],{...inlineTiers[1],minimum:"6600"},inlineTiers[2]]})).rows[0].value).toBeNull();
        expect((await saveInline(config)).rows[0].value).toBe(1);
        const overview=(activity=inlineActivity)=>finance.query("select special_activity_top_up_admin_summary($1,array[$2]::uuid[]) value",[fOrg,activity]).then((result:any)=>result.rows[0].value);
        expect((await overview())[inlineActivity]).toMatchObject({version:1,displayVersion:null,approved:false,salesEnabled:false,
          tiers:[{name:"A",prizes:[{rate:85,stock:1,remaining:1}]},{name:"B",prizes:[{rate:70}]},{name:"C",prizes:[{rate:68}]}]});
        const publishDisplay=(timestamp:string)=>finance.query("select special_activity_publish_top_up_display($1,$2,$3) value",
          [fOrg,inlineActivity,timestamp]).then((result:any)=>result.rows[0].value);
        await expect(publishDisplay("2026-01-01")).rejects.toThrow("top_up_display_stale");
        const shown=await publishDisplay(displayRevision);
        expect(shown).toMatchObject({status:"published",draft:cloudDraft,published_design:{
          topUpDisplayVersion:1,topUpTierDisplay:inlineTiers.map(tier=>({id:tier.poolId,name:tier.name})),
          drawEnabled:false,prizePool:[],cover:"kept-cover",background:"kept-background",animation:"kept-animation",
          rules:expect.stringContaining("本次儲值本金"),
        }});
        expect(await publishDisplay(shown.updated_at)).toEqual(shown);
        expect(await overview(discountedActivity)).toHaveProperty(discountedActivity);
        expect((await finance.query("select count(*)::int n from special_activity_prize_inventory where activity_id=$1",[inlineActivity])).rows[0].n).toBe(0);
        expect((await finance.query(`select has_function_privilege('authenticated','public.special_activity_publish_top_up_display(uuid,uuid,timestamptz)','execute') as publish,
          has_function_privilege('anon','public.special_activity_top_up_admin_summary(uuid,uuid[])','execute') as summary`)).rows[0]).toEqual({publish:false,summary:false});
        const published=shown.updated_at;
        const preview=() => finance.query("select special_activity_top_up_review_release($1,$2,1,$3) value",
          [fOrg,inlineActivity,published]).then((result:any)=>result.rows[0].value);
        const checked=await preview();
        expect(checked.tiers.map((tier:any)=>tier.pool[0].name)).toEqual(["A 獎","B 獎","C 獎"]);
        const approvedInline=await finance.query("select special_activity_approve_top_up_release($1,$2,1,$3,'manager',$4) value",
          [fOrg,inlineActivity,published,checked.fingerprint]);
        expect(approvedInline.rows[0].value.salesEnabled).toBe(false);
        expect((await overview())[inlineActivity]).toMatchObject({displayVersion:1,approved:true,salesEnabled:false});
        for(const [index,who] of tierMembers.entries()) {
          await finance.query("insert into customers(id,organization_id,app_id,full_name) values($1,$2,$3,'tier fixture')",[who,fOrg,"tier-fixture-"+index]);
          await finance.query("insert into member_line_customer_links values($1,$2,$3,now())",[fOrg,who,String(index+3).repeat(64)]);
        }
        const inlineOrders=tierMembers.map(()=>randomUUID());
        const act=(index:number,action:string,planned:number,fields={})=>httpAction(action,{
          customerId:"tier-fixture-"+index,orderId:inlineOrders[index],activityId:inlineActivity,version:1,planned,...fields,
        });
        const tiersFor=(who:string)=>finance.query("select special_activity_top_up_member_tiers($1,$2,$3) value",[fOrg,who,inlineActivity])
          .then((result:any)=>result.rows[0].value);
        const tierParams={organizationId:"org-the-enjoye",locationId:"test-branch",customerId:"tier-fixture-0",view:"tiers"};
        const tierResponse=await fetch(origin+"/top-up-bag?"+new URLSearchParams(tierParams));
        expect(tierResponse.status).toBe(200);
        expect((await tierResponse.json()).tiers.filter((tier:{activityId:string})=>tier.activityId===inlineActivity)).toEqual([
          {activityId:inlineActivity,name:"A",minimum:6600,maximum:6600,price:500},
          {activityId:inlineActivity,name:"B",minimum:10000,maximum:11999,price:450},
          {activityId:inlineActivity,name:"C",minimum:20000,maximum:20000,price:500},
        ]);
        expect((await fetch(origin+"/top-up-bag?"+new URLSearchParams({...tierParams,locationId:"other-branch"}))).status).toBe(403);
        expect(await tiersFor(tierMembers[0])).toEqual([]);
        expect((await act(0,"open",10000)).status).toBe(409);
        const readSale=()=>fetch(origin+"/top-up-sale?activity="+inlineActivity);
        const switchSale=(revision:string,open:boolean,requestOrigin=origin)=>fetch(origin+"/top-up-sale",{
          method:"POST",headers:{origin:requestOrigin,"content-type":"application/json"},
          body:JSON.stringify({activity:inlineActivity,revision,open}),
        });
        const ready=await (await readSale()).json();
        expect(ready).toMatchObject({enabled:false,blocker:null,version:1});
        ctx.role="STAFF";
        expect((await switchSale(ready.revision,true)).status).toBe(403);
        ctx.role="MANAGER";
        expect((await switchSale(ready.revision,true,"https://elsewhere.example")).status).toBe(403);
        await finance.query("update products set is_active=false where id=$1",[inlineSku]);
        expect((await (await readSale()).json()).blocker).toBe("payment");
        expect((await switchSale(ready.revision,true)).status).toBe(409);
        await finance.query("update products set is_active=true where id=$1",[inlineSku]);
        expect((await finance.query("select public.special_activity_top_up_in_period($1,$2) value",[
          {startsAt:"2026-12-10T09:00",endsAt:"2026-12-10T18:00"},"2026-12-10T00:59:59Z",
        ])).rows[0].value).toBe(false);
        expect((await finance.query("select public.special_activity_top_up_in_period($1,$2) value",[
          {startsAt:"2026-12-10T09:00",endsAt:"2026-12-10T18:00"},"2026-12-10T01:00:00Z",
        ])).rows[0].value).toBe(true);
        const live=await (await switchSale(ready.revision,true)).json();
        expect(live).toMatchObject({enabled:true,blocker:null});
        expect((await switchSale(ready.revision,false)).status).toBe(409);
        expect((await act(0,"open",9999)).status).toBe(409);
        expect((await act(0,"open",10000)).status).toBe(200);
        expect((await act(1,"open",11000)).status).toBe(200);
        expect((await act(2,"open",6600)).status).toBe(200);
        expect((await act(3,"open",20000)).status).toBe(200);
        expect((await act(3,"unknown-bag",20000)).status).toBe(200);
        ctx.concurrentOrder=inlineOrders[1];ctx.concurrentDb=second;
        const competed=await Promise.all([0,1].map(index=>act(index,"unknown-bag",10000)));
        ctx.concurrentOrder=null;ctx.concurrentDb=null;
        expect(competed.map(reply=>reply.status).sort()).toEqual([200,409]);
        const winner=competed.findIndex(reply=>reply.ok);
        expect((await act(winner,"bag",10000,bagAttestation)).status).toBe(409);
        const attempt={...bagAttestation,amount:450};
        const confirmed=await Promise.all([act(winner,"bag",10000,attempt),act(winner,"bag",10000,attempt)]);
        const confirmedOrders=await Promise.all(confirmed.map(reply=>reply.json()));
        expect(confirmedOrders).toEqual([expect.objectContaining({state:"bag_paid",tier:"B",bagPrice:450}),confirmedOrders[0]]);
        expect((await act(2,"unknown-bag",6600)).status).toBe(200);
        expect((await act(2,"bag",6600,bagAttestation)).status).toBe(200);
        expect((await (await switchSale(live.revision,false)).json()).enabled).toBe(false);
        expect((await act(4,"open",20000)).status).toBe(409);
        expect((await act(1-winner,"unknown-bag",11000)).status).toBe(409);
        const paidBeforeStop=await (await act(3,"bag",20000,bagAttestation)).json();
        expect(paidBeforeStop).toMatchObject({state:"bag_paid",tier:"C"});
        await expect(finance.query("update transactions set status='VOIDED' where id=$1",[paidBeforeStop.bagReceipt])).rejects.toThrow("top_up_refund_requires_review");
        expect((await act(3,"review",20000,{reason:"refund fixture"})).status).toBe(200);
        const refund={amount:500,refundConfirmed:true,reference:"test refund receipt",reason:"refund fixture"};
        ctx.role="STAFF";
        expect((await act(3,"refund-bag",20000,refund)).status).toBe(403);
        ctx.role="MANAGER";
        const refunded=await act(3,"refund-bag",20000,refund);
        expect(refunded.status,await refunded.clone().text()).toBe(200);
        expect(await (await act(3,"refund-bag",20000,refund)).json()).toMatchObject({refunded:true});
        expect((await act(3,"refund-bag",20000,{...refund,reference:"other receipt"})).status).toBe(409);
        expect((await finance.query("select status from transactions where id=$1",[paidBeforeStop.bagReceipt])).rows[0].status).toBe("VOIDED");
        expect(await tiersFor(tierMembers[3])).toEqual([]);
        const drawInline=(db:any,who:string,order:string)=>db.query(
          "select special_activity_top_up_member_order($1,$2,$3,$4) value",[fOrg,who,inlineActivity,order]).then((result:any)=>result.rows[0].value);
        expect(await drawInline(finance,tierMembers[2],inlineOrders[winner])).toBeNull();
        const selected=await tiersFor(tierMembers[winner]);
        expect(selected.map((tier:any)=>[tier.name,tier.order?.id??null])).toEqual([["B",inlineOrders[winner]]]);
        const drawn=await Promise.all([finance,second].map(db=>drawInline(db,tierMembers[winner],inlineOrders[winner])));
        expect(drawn[0]).toMatchObject({tier:"B",prize:"B 獎",rate:70,principal:7000});
        expect(drawn[1]).toEqual(drawn[0]);
        if (process.env.TEST_MEMBER_APP_ROOT) {
          const {serve}=createRequire(import.meta.url)("../../../../../scripts/free-bag-member-http-fixture.cjs");
          const subject="U"+"f".repeat(32);
          const hash=createHash("sha256").update(subject).digest("hex");
          await finance.query("update member_line_customer_links set line_subject_hash=$2 where customer_id=$1",[tierMembers[2],hash]);
          await booking.query("insert into member_contact_profiles(organization_id,line_user_id_hash,display_name,contact_phone) values('f59c48df-68d1-4718-822c-f03e21aa5d9d',$1,'inline member','0900000000')",[hash]);
          const memberHttp=await serve(finance,booking);
          try {
            const payload={activityId:inlineActivity,requestId:randomUUID(),topUpOrderId:inlineOrders[2]};
            const session=memberHttp.session(subject);
            expect((await memberHttp.draw(payload)).status).toBe(401);
            expect((await memberHttp.draw({...payload,topUpOrderId:inlineOrders[winner]},session)).status).toBe(404);
            const result=await memberHttp.draw(payload,session);
            expect(result.status,await result.clone().text()).toBe(200);
            expect(await result.json()).toMatchObject({prize:"A 獎",remaining:0});
          } finally {memberHttp.close();}
        }
        expect(await drawInline(finance,tierMembers[2],inlineOrders[2])).toMatchObject({tier:"A",rate:85,principal:5610});
        const heldPrincipal=await (await act(winner,"unknown-principal",10000)).json();
        expect(heldPrincipal).toMatchObject({state:"drawn",unknown:"principal",unknownSince:expect.any(String)});
        const noPayment={unknownSince:heldPrincipal.unknownSince,unpaidConfirmed:true,reference:"terminal audit",reason:"isolated interruption"};
        const recovered=await act(winner,"confirm-unpaid",10000,noPayment);
        expect(recovered.status,await recovered.clone().text()).toBe(200);
        expect(await recovered.json()).toMatchObject({unknown:null,state:"drawn",principal:7000});
        expect((await act(winner,"confirm-unpaid",10000,noPayment)).status).toBe(200);
        expect((await act(winner,"principal",10000,{...bagAttestation,amount:7000})).status).toBe(409);
        expect((await act(winner,"unknown-principal",10000)).status).toBe(200);
        expect((await act(winner,"principal",10000,{...bagAttestation,amount:6999})).status).toBe(409);
        const tender={...bagAttestation,amount:7000};
        const pay=await (await act(winner,"principal",10000,tender)).json();
        expect(pay).toMatchObject({state:"settled",principal:7000});
        expect((await (await act(winner,"principal",10000,tender)).json()).principalReceipt).toBe(pay.principalReceipt);
        expect((await finance.query("select sum(amount_delta_minor)::int value from stored_value_ledger_entries where transaction_id=$1",
          [pay.principalReceipt])).rows[0].value).toBe(10000);
        expect((await preview()).statistics).toMatchObject({
          [inlineTiers[0].poolId]:{paid:1,drawn:1,settled:0,prizes:[{remaining:0}]},
          [inlineTiers[1].poolId]:{paid:1,drawn:1,settled:1,prizes:[{remaining:0}]},
          [inlineTiers[2].poolId]:{paid:1,drawn:0,settled:0,prizes:[{remaining:1}]},
        });
        expect((await finance.query("select has_function_privilege('authenticated','public.special_activity_top_up_member_tiers(uuid,uuid,uuid)','execute') allowed")).rows[0].allowed).toBe(false);
        vi.unstubAllEnvs();
        await finance.query(await migration("migrations/20261208140000_special_activity_oil_bag_settlement.sql"));
        const oilActivity=randomUUID(), oilId=randomUUID(), oilBagId=randomUUID(), altProduct=randomUUID();
        const oilPrize={name:"指定精油折扣",weight:1,stock:3,policy:{type:"percent_coupon",amount:20,
          uses:2,items:[{kind:"product",id:oilId}]}};
        await finance.query("insert into special_activity_designs(id,organization_id,title,status,draft) values($1,$2,'oil bag','draft',$3)",
          [oilActivity,fOrg,{prizePool:[oilPrize]}]);
        await finance.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,1,'manager',$2)",
          [oilActivity,{...topUpConfig,checkoutActive:false,oilBag:{productId:oilBagId,eligibleProducts:[oilId]}}]);
        for(const [id,price] of [[oilId,1000],[oilBagId,500],[altProduct,1000]])
          await finance.query("insert into products(id,organization_id,name,price_minor,currency,is_active,tracks_inventory) values($1,$2,'isolated oil checkout',$3,'TWD',true,false)",[id,fOrg,price]);
        const oilRequest=randomUUID();
        const oilCart=(quantity:number,productId=oilId)=>[{productId,quantity:1},{productId:oilBagId,quantity}];
        const oilCheckout=(db:any,key=oilRequest,cart=oilCart(2),amount=2000)=>db.query(
          "select special_activity_stage_oil_bag_checkout($1,$2,1,$3,$4,'staff-fixture',$5,$6,'CARD',$7) id",
          [fOrg,oilActivity,fLocation,member,key,JSON.stringify(cart),amount]);
        const oilUnits=async()=> (await finance.query("select id,ordinal,drawn_at,revoked_at,review_required from special_activity_oil_bag_units where request_id=$1 order by ordinal",[oilRequest])).rows;
        await expect(oilCheckout(finance,oilRequest,oilCart(2,altProduct))).rejects.toThrow("oil_bag_requires_eligible_product_and_bag");
        await expect(oilCheckout(finance,oilRequest,[{productId:oilId,quantity:1},{productId:altProduct,quantity:1}])).rejects.toThrow("oil_bag_requires_eligible_product_and_bag");
        await expect(oilCheckout(finance,oilRequest,oilCart(2),1000)).rejects.toThrow("Retail price or availability changed");
        expect(await oilUnits()).toEqual([]);
        const oilReplay=await Promise.all([finance,second].map(db=>oilCheckout(db)));
        const oilReceipt=oilReplay[0].rows[0].id;
        expect(oilReplay[1].rows[0].id).toBe(oilReceipt);
        expect(await oilUnits()).toHaveLength(2);
        await expect(oilCheckout(finance,oilRequest,oilCart(1),1500)).rejects.toThrow("oil_bag_request_changed");
        const oilFinal=await Promise.allSettled([finance,second].map(db=>oilCheckout(db,randomUUID(),oilCart(1),1500)));
        expect(oilFinal.filter(result=>result.status==="fulfilled")).toHaveLength(1);
        expect(oilFinal.filter(result=>result.status==="rejected").map(result=>String(result.reason))).toEqual([expect.stringMatching(/oil_bag_sold_out/)]);
        const units=await oilUnits();
        const oilDraw=(db:any,unit:string,who=member)=>db.query(
          "select special_activity_stage_draw_oil_bag($1,$2,$3) award",[fOrg,who,unit]);
        await expect(oilDraw(finance,units[0].id,foreignMember)).rejects.toThrow("oil_bag_draw_unavailable");
        expect((await Promise.all([finance,second].map(db=>oilDraw(db,units[0].id)))).map(result=>result.rows[0].award)).toEqual([oilPrize,oilPrize]);
        await finance.query("update transactions set status='VOIDED',voided_at=now(),voided_by='staff-fixture',void_reason='oil refund fixture' where id=$1",[oilReceipt]);
        const oilRefund=async()=> (await finance.query("select special_activity_stage_reconcile_oil_bag($1,$2) n",[fOrg,oilReceipt])).rows[0].n;
        expect(await oilRefund()).toBe(1);
        expect(await oilRefund()).toBe(0);
        const reconciled=await oilUnits();
        expect(reconciled[0]).toMatchObject({review_required:true,revoked_at:null});
        expect(reconciled[1].revoked_at).not.toBeNull();
        await expect(oilDraw(finance,units[1].id)).rejects.toThrow("oil_bag_draw_unavailable");
        expect(await status()).toEqual(sale);
        await finance.query(await migration("migrations/20261210143000_special_activity_paid_bag_grant_fence.sql"));
        const blockedOil = "5dae009b-e979-4822-9d38-b282531e6e2b";
        await finance.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$2,'paid oil draft','published','{}')",
          [blockedOil,fOrg]);
        await expect(finance.query("update special_activity_designs set qualification_activated_at=now() where id=$1",[blockedOil]))
          .rejects.toThrow("paid_bag_requires_payment");
        for (const id of [oilActivity,blockedOil,inlineActivity]) {
          await expect(finance.query("select public.special_activity_staff_grant($1,$2,$3,$4,1,'manager','fixture')",
            [fOrg,id,member,randomUUID()])).rejects.toThrow("manual_grant_not_allowed");
        }
        expect((await finance.query("select has_function_privilege('authenticated','public.special_activity_staff_grant(uuid,uuid,text,uuid,integer,text,text)','execute') allowed")).rows[0].allowed).toBe(false);
        const calculations = await finance.query("select n, (2000-special_activity_award_saving('percent_coupon',n,2000,'product'))::int payable from unnest(array[20,25,30,40]) n order by n");
        expect(calculations.rows.map((row:{payable:number})=>row.payable)).toEqual([1600,1500,1400,1200]);
      }});
    });
  }finally{vi.unstubAllEnvs();server.close();}
},30000);

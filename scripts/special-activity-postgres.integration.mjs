import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const { Client } = (await import(process.env.MEMBER_BROADCAST_TEST_PG_DRIVER || "pg")).default;
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1", member = randomUUID(), second = randomUUID();
const activity = randomUUID(), request = randomUUID();
const name = "activity_test_" + randomUUID().replaceAll("-", "");
async function connect(database) {
  const db = new Client({ host:"127.0.0.1",port:55432,user:"postgres",database });
  await db.connect();
  return db;
}
const admin = await connect("postgres");
let a,b,observer;
try {
  await admin.query(`create database ${name}`);
  [a,b,observer]=await Promise.all([connect(name),connect(name),connect(name)]);
  await a.query(`do $$ begin
    if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
    if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
  end $$;
  create table public.customers(id uuid primary key,organization_id uuid,full_name text,status text default 'ACTIVE');
  create table public.transactions(id uuid primary key,organization_id uuid,customer_id uuid,status text,completed_at timestamptz,voided_at timestamptz,currency text,total_minor bigint);
  create table public.transaction_items(organization_id uuid,transaction_id uuid,type text,reference_id uuid);
  create table public.member_line_customer_links(organization_id uuid,customer_id uuid,line_subject_hash text,verified_at timestamptz);
  create table public.line_customer_bindings(organization_id text,customer_uuid uuid,line_user_id_hash text,status text,unbound_at timestamptz,blocked_at timestamptz);
  create schema extensions;
  create extension pgcrypto with schema extensions;`);
  for (const file of ["beauty-os/special_activity_designs.sql","beauty-os/special_activity_draws.review.sql","migrations/20261204213000_special_activity_operations.sql","migrations/20261204220000_special_activity_redemption.sql","migrations/20261204223000_special_activity_qualification_versions.sql","migrations/20261204230000_special_activity_checkout_grants.sql"]) {
    await a.query(await readFile(new URL("../supabase/"+file,import.meta.url),"utf8"));
  }
  await a.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$2,'fixture','published',$3)",
    [activity,org,{eligibility:"manual",drawEnabled:true,maxEntries:3}]);
  await a.query("insert into special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining) values($1,'fixture',1,1,1)",[activity]);

  await a.query("update special_activity_designs set published_design=published_design||jsonb_build_object('subtitle','new visual') where id=$1",[activity]);
  await assert.rejects(a.query("update special_activity_designs set published_design=published_design||jsonb_build_object('maxEntries',50) where id=$1",[activity]),/initialized_activity_snapshot_locked/);
  const grant=(db,who,id,count=1)=>db.query("select (special_activity_grant_audited($1,$2,$3,$4,$5,'manager','fixture')).granted as granted",[org,activity,who,id,count]);
  await a.query("begin");
  assert.equal((await grant(a,member,request)).rows[0].granted,1);
  const competingGrant=grant(b,member,request);
  async function assertBlocked(){
    for(let i=0;i<60;i++){
      if((await observer.query("select wait_event_type from pg_stat_activity where pid=$1",[b.processID])).rows[0]?.wait_event_type==="Lock")return;
      await delay(15);
    }
    assert.fail("Independent PostgreSQL session did not wait for the lock");
  }
  await assertBlocked();
  await a.query("commit");
  assert.equal((await competingGrant).rows[0].granted,1);
  assert.equal((await grant(a,member,randomUUID(),2)).rows[0].granted,3);
  await assert.rejects(grant(b,member,randomUUID()),/entry_limit/);
  await grant(b,second,randomUUID());
  const draw=(db,who,id)=>db.query("select (special_activity_draw_review($1,$2,$3)).id as id",[activity,who,id]);
  const drawKey=randomUUID();
  await a.query("begin");
  const winner=(await draw(a,member,drawKey)).rows[0].id;
  const losing=draw(b,second,randomUUID()).then(()=>null,e=>e);
  await assertBlocked();
  await a.query("commit");
  assert.match((await losing).message,/sold_out/);
  const replay=await Promise.all([draw(a,member,drawKey),draw(b,member,drawKey)]);
  assert.ok(replay.every(r=>r.rows[0].id===winner));
  await assert.rejects(draw(a,randomUUID(),randomUUID()),/no_entitlement/);
  assert.equal((await a.query("select used from special_activity_entitlements where member_id=$1",[second])).rows[0].used,0);
  assert.equal((await a.query("select remaining from special_activity_prize_inventory")).rows[0].remaining,0);
  await a.query("insert into customers(id,organization_id,full_name) values($1,$2,'Fixture member')",[member,org]);
  await a.query("update special_activity_draw_records set expires_at=now()-interval '1 second' where id=$1",[winner]);
  assert.equal((await a.query("select status from special_activity_prize_records($1,$2,$3,0)",[org,activity,member])).rows[0].status,"expired");
  assert.equal((await a.query("select special_activity_redeem_manual_review($1,$2,'manager','fixture') as ok",[org,winner])).rows[0].ok,false);
  await a.query("update special_activity_draw_records set expires_at=null,review_required=true where id=$1",[winner]);
  assert.equal((await a.query("select status from special_activity_prize_records($1,$2,$3,0)",[org,activity,member])).rows[0].status,"review");
  assert.equal((await a.query("select special_activity_redeem_manual_review($1,$2,'manager','fixture') as ok",[org,winner])).rows[0].ok,false);
  await a.query("update special_activity_draw_records set review_required=false where id=$1",[winner]);
  const redeem=db=>db.query("select special_activity_redeem_manual_review($1,$2,'manager','fixture') as ok",[org,winner]);
  const redemption=await Promise.all([redeem(a),redeem(b)]);
  assert.equal(redemption.filter(r=>r.rows[0].ok).length,1);
  const summary=(await a.query("select special_activity_operations_summary($1,$2) as data",[org,activity])).rows[0].data;
  assert.equal(summary.members,2);
  assert.equal(summary.granted,4);
  assert.equal(summary.used,1);
  assert.equal(summary.redeemed,1);
  assert.equal((await a.query("select special_activity_operations_summary($1,$2) as data",[randomUUID(),activity])).rows[0].data,null);
  const acl=await a.query("select has_function_privilege('anon','special_activity_operations_summary(uuid,uuid)','execute') as anon,has_function_privilege('service_role','special_activity_grant_audited(uuid,uuid,text,uuid,integer,text,text)','execute') as grants");
  assert.deepEqual(acl.rows[0],{anon:false,grants:false});
  const config={mode:"mixed",logic:"AND",conditions:[{kind:"manual",value:""}],perGrant:1,dailyCap:1,monthlyCap:1,activityCap:1,validDays:30};
  const save=(db,expected,rule)=>db.query("select special_activity_qualification_save($1,$2,$3,'manager',$4) as version",[org,activity,expected,rule]);
  await a.query("begin");
  assert.equal((await save(a,0,config)).rows[0].version,1);
  const concurrentVersion=save(b,0,{...config,logic:"OR"});
  await assertBlocked();
  await a.query("commit");
  assert.equal((await concurrentVersion).rows[0].version,null);
  assert.equal((await save(b,1,{...config,logic:"OR"})).rows[0].version,2);
  const versions=(await a.query("select version,configuration from special_activity_qualification_versions where activity_id=$1 order by version",[activity])).rows;
  assert.deepEqual(versions.map(v=>[v.version,v.configuration.logic]),[[1,"AND"],[2,"OR"]]);
  assert.equal((await a.query("select special_activity_qualification_read($1,$2) data",[randomUUID(),activity])).rows[0].data,null);
  assert.equal((await a.query("select has_function_privilege('anon','special_activity_qualification_read(uuid,uuid)','execute') as ok")).rows[0].ok,false);
  assert.equal((await a.query("select used from special_activity_entitlements where member_id=$1",[member])).rows[0].used,1);
  const saleActivity=randomUUID(), saleMember=randomUUID(), product=randomUUID();
  await a.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$2,'checkout fixture','published',$3)",
    [saleActivity,org,{eligibility:"manual",drawEnabled:false,maxEntries:3}]);
  await a.query("insert into customers(id,organization_id,full_name) values($1,$2,'Checkout member')",[saleMember,org]);
  await a.query("insert into member_line_customer_links values($1,$2,$3,now())",[org,saleMember,"a".repeat(64)]);
  const auto={...config,checkoutActive:true,perGrant:1,dailyCap:2,monthlyCap:3,activityCap:3,
    conditions:[{kind:"product",value:product},{kind:"single_spend",value:"1000"}]};
  await a.query("select special_activity_qualification_save($1,$2,0,'manager',$3)",[org,saleActivity,auto]);
  async function sale(status="COMPLETED", amount=100000) {
    const id=randomUUID();
    await a.query("insert into transactions values($1,$2,$3,$4,clock_timestamp(),null,'TWD',$5)",[id,org,saleMember,status,amount]);
    await a.query("insert into transaction_items values($1,$2,'PRODUCT',$3)",[org,id,product]);
    return id;
  }
  const firstSale=await sale(), secondSale=await sale(), third=await sale(), unpaid=await sale("PENDING");
  const award=(db,id)=>db.query("select special_activity_checkout_apply($1,$2,$3) as state",[org,saleActivity,id]);
  await a.query("begin");
  assert.equal((await award(a,firstSale)).rows[0].state,"granted");
  const replaySale=award(b,firstSale);
  await assertBlocked();
  await a.query("commit");
  assert.equal((await replaySale).rows[0].state,"granted");
  assert.equal((await award(a,secondSale)).rows[0].state,"granted");
  assert.equal((await award(a,third)).rows[0].state,"skipped");
  assert.equal((await award(a,unpaid)).rows[0].state,"unsettled");
  assert.equal((await a.query("select granted from special_activity_entitlements where activity_id=$1",[saleActivity])).rows[0].granted,2);
  await a.query("select special_activity_qualification_save($1,$2,1,'manager',$3)",[org,saleActivity,{...auto,logic:"OR"}]);
  assert.equal((await a.query("select version from special_activity_checkout_events where transaction_id=$1",[firstSale])).rows[0].version,1);
  const lowSale=await sale("COMPLETED",100);
  assert.equal((await a.query("select special_activity_checkout_evidence($1,$2,$3) ok",[org,lowSale,auto])).rows[0].ok,false);
  assert.equal((await a.query("select special_activity_checkout_evidence($1,$2,$3) ok",[org,lowSale,{...auto,logic:"OR"}])).rows[0].ok,true);
  await a.query("update transactions set voided_at=now() where id=$1",[firstSale]);
  const reverse=(db,id)=>db.query("select special_activity_checkout_adjust($1,$2,$3) as state",[org,saleActivity,id]);
  const reversal=await Promise.all([reverse(a,firstSale),reverse(b,firstSale)]);
  assert.deepEqual(reversal.map(r=>r.rows[0].state).sort(),["revoked","unchanged"]);
  await a.query("update special_activity_entitlements set used=1 where activity_id=$1",[saleActivity]);
  await a.query("update transactions set voided_at=now() where id=$1",[secondSale]);
  assert.equal((await reverse(b,secondSale)).rows[0].state,"review");
  assert.deepEqual((await a.query("select granted,used from special_activity_entitlements where activity_id=$1",[saleActivity])).rows[0],{granted:1,used:1});
  const actual=(await a.query("select special_activity_checkout_summary($1,$2) as data",[org,saleActivity])).rows[0].data;
  assert.equal(actual.review,1);
  assert.equal(actual.revoked,1);
  assert.equal(actual.recentReviews[0].transaction_id,secondSale);
  // Use a disposable database, including for the production-shaped UUIDs.
  await a.query("alter table transaction_items add column quantity integer, add column unit_price_minor bigint, add column line_total_minor bigint");
  await a.query(await readFile(new URL("../supabase/migrations/20261205163000_course_bag_order_snapshots.sql",import.meta.url),"utf8"));
  const course="1f394965-143c-4c0d-a24c-74ba09ecd90b";
  const bag="5f915847-d724-44b9-b07e-06f94b1ef813";
  await a.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$2,'course fixture','published',$3)",[course,org,{drawEnabled:false}]);
  const courseRule={...config,checkoutActive:true,conditions:[{kind:"product",value:bag}]};
  await a.query("select special_activity_qualification_save($1,$2,0,'manager',$3)",[org,course,courseRule]);
  const release=randomUUID(), replacement=randomUUID();
  for(const [id,terms] of [[release,"fixture terms A"],[replacement,"fixture terms B"]]){
    await a.query("insert into course_bag_release_versions values($1,$2,1,$3,$3,'[]'::jsonb,1)",[id,course,terms]);
  }
  const fixtureSale=async(who,digit)=>{
    const id=randomUUID();
    await a.query("insert into customers(id,organization_id,full_name) values($1,$2,'Course fixture')",[who,org]);
    await a.query("insert into member_line_customer_links values($1,$2,$3,clock_timestamp())",[org,who,digit.repeat(64)]);
    await a.query("insert into transactions values($1,$2,$3,'COMPLETED',clock_timestamp(),null,'TWD',500)",[id,org,who]);
    await a.query("insert into transaction_items values($1,$2,'PRODUCT',$3,1,500,500)",[org,id,bag]);
    assert.equal((await a.query("select special_activity_checkout_apply($1,$2,$3) outcome",[org,course,id])).rows[0].outcome,"granted");
    return id;
  };
  const courseA=await fixtureSale(randomUUID(),"8"), courseB=await fixtureSale(randomUUID(),"9");
  const reserve=(db,receipt,version)=>db.query("select reserve_course_bag_order_snapshot($1,$2) as version",[receipt,version]);
  await a.query("begin");
  assert.equal((await reserve(a,courseA,release)).rows[0].version,release);
  const courseContender=reserve(b,courseB,replacement).catch(error=>error);
  await assertBlocked();
  await a.query("commit");
  assert.match((await courseContender).message,/course_bag_sold_out/);
  assert.equal((await reserve(a,courseA,release)).rows[0].version,release);
  await assert.rejects(reserve(a,courseA,replacement),/course_bag_order_version_conflict/);
  await a.query("update transactions set status='VOIDED',voided_at=clock_timestamp() where id=$1",[courseA]);
  await assert.rejects(reserve(b,courseB,replacement),/course_bag_sold_out/);
  assert.equal((await a.query("select special_activity_checkout_adjust($1,$2,$3) outcome",[org,course,courseA])).rows[0].outcome,"revoked");
  assert.equal((await reserve(b,courseB,replacement)).rows[0].version,replacement);
  console.log("PASS course bag snapshot: competing versions share capacity, retries keep the purchased version, and void releases only after revocation");
  // Remove only previous fixtures in the disposable database. The new
  // implementation deliberately refuses to silently convert legacy orders.
  await a.query("delete from course_bag_order_snapshots");
  await a.query(await readFile(new URL("../supabase/migrations/20261205200000_course_bag_unit_ledger.sql",import.meta.url),"utf8"));
  await a.query("update special_activity_designs set published_design=jsonb_build_object('drawEnabled',true) where id=$1",[course]);
  const livePrize=randomUUID();
  await a.query("insert into special_activity_prize_inventory(id,activity_id,name,weight,initial_stock,remaining) values($1,$2,'course fixture prize',1,2,2)",[livePrize,course]);
  await a.query("update course_bag_release_versions set capacity=2,prize_pool_snapshot=$1 where id=$2",[JSON.stringify([{id:livePrize,weight:1}]),release]);
  const courseC=await fixtureSale(randomUUID(),"6"), courseD=await fixtureSale(randomUUID(),"7");
  await a.query("update transactions set total_minor=1000 where id=$1",[courseC]);
  await a.query("update transaction_items set quantity=2,line_total_minor=1000 where transaction_id=$1",[courseC]);
  const recordUnits=(db,id)=>db.query("select course_bag_record_paid_units($1,$2) n",[id,release]);
  await a.query("begin");
  assert.equal((await recordUnits(a,courseC)).rows[0].n,2);
  const competingUnits=recordUnits(b,courseD).catch(error=>error);
  await assertBlocked();
  await a.query("commit");
  assert.match((await competingUnits).message,/course_bag_sold_out/);
  assert.equal((await recordUnits(b,courseC)).rows[0].n,2);
  const positions=(await a.query("select position,u.customer_id,(draw_deadline=t.completed_at+interval '720 hours') exact_deadline from course_bag_units u join transactions t on t.id=u.transaction_id where transaction_id=$1 order by position",[courseC])).rows;
  assert.deepEqual(positions.map(u=>[u.position,u.exact_deadline]),[[1,true],[2,true]]);
  const drawUnit=(db,position,who,key)=>db.query("select (course_bag_draw_unit($1,$2,$3,$4)).prize_id prize",[courseC,position,who,key]);
  const unitKey=randomUUID(), owner=positions[0].customer_id;
  await assert.rejects(drawUnit(a,1,randomUUID(),unitKey),/course_bag_not_found/);
  const unitDraws=await Promise.all([drawUnit(a,1,owner,unitKey),drawUnit(b,1,owner,unitKey)]);
  assert.deepEqual(unitDraws.map(r=>r.rows[0].prize),[livePrize,livePrize]);
  assert.equal((await a.query("select remaining from special_activity_prize_inventory where id=$1",[livePrize])).rows[0].remaining,1);
  const redeemUnit=db=>db.query("select course_bag_redeem_unit($1,1,$2,'fixture manager') ok",[courseC,owner]);
  assert.equal((await Promise.all([redeemUnit(a),redeemUnit(b)])).filter(r=>r.rows[0].ok).length,1);
  await assert.rejects(a.query("select course_bag_revoke_voided_units($1)",[courseC]),/course_bag_refund_unconfirmed/);
  await a.query("update transactions set status='VOIDED',voided_at=clock_timestamp() where id=$1",[courseC]);
  assert.equal((await a.query("select course_bag_revoke_voided_units($1) n",[courseC])).rows[0].n,1);
  assert.equal((await a.query("select course_bag_revoke_voided_units($1) n",[courseC])).rows[0].n,0);
  assert.equal((await recordUnits(b,courseD)).rows[0].n,1);
  assert.equal((await a.query("select count(*)::integer n from course_bag_units where transaction_id=$1 and drawn_at is not null",[courseC])).rows[0].n,1);
  console.log("PASS course bag units: multi-unit receipt, exact deadlines, concurrent last capacity, cross-member denial, idempotent draw, one redemption and refund release of undrawn units");

  // New private, atomic unit-grant function. The disposable database allows
  // editing fixture releases; real published releases remain immutable.
  await a.query(await readFile(new URL("../supabase/migrations/20261205213000_course_bag_atomic_unit_checkout.sql",import.meta.url),"utf8"));
  const extraPrize=randomUUID();
  await a.query("insert into special_activity_prize_inventory(id,activity_id,name,weight,initial_stock,remaining) values($1,$2,'second fixture prize',1,2,2)",[extraPrize,course]);
  await a.query("update course_bag_release_versions set capacity=4,prize_pool_snapshot=$1 where id=$2",[
    JSON.stringify([{id:livePrize,weight:1},{id:extraPrize,weight:1}]),release
  ]);
  const newCustomer=randomUUID(), newReceipt=randomUUID();
  await a.query("insert into customers(id,organization_id,full_name) values($1,$2,'Multi-purchase fixture')",[newCustomer,org]);
  await a.query("insert into member_line_customer_links values($1,$2,$3,clock_timestamp())",[org,newCustomer,"c".repeat(64)]);
  await a.query("insert into transactions values($1,$2,$3,'COMPLETED',clock_timestamp(),null,'TWD',1000)",[newReceipt,org,newCustomer]);
  await a.query("insert into transaction_items values($1,$2,'PRODUCT',$3,2,500,1000)",[org,newReceipt,bag]);
  assert.equal((await a.query("select course_bag_grant_paid_units($1,$2) count",[org,newReceipt])).rows[0].count,2);
  assert.equal((await a.query("select count(*)::integer n from course_bag_units where transaction_id=$1",[newReceipt])).rows[0].n,2);
  assert.equal((await a.query("select quantity from special_activity_checkout_events where transaction_id=$1",[newReceipt])).rows[0].quantity,2);
  assert.equal((await a.query("select granted from special_activity_entitlements where activity_id=$1 and member_id=$2",[course,newCustomer])).rows[0].granted,2);
  await assert.rejects(a.query("select course_bag_grant_paid_units($1,$2)",[org,newReceipt]),/course_bag_existing_grant_requires_review/);
  await a.query("update special_activity_designs set published_design=jsonb_build_object('drawEnabled',true) where id=$1",[course]);
  await a.query("select course_bag_draw_unit($1,1,$2,$3)",[newReceipt,newCustomer,randomUUID()]);
  assert.deepEqual((await a.query("select granted,used from special_activity_entitlements where activity_id=$1 and member_id=$2",[course,newCustomer])).rows[0],{granted:2,used:1});
  await a.query("update transactions set status='VOIDED',voided_at=clock_timestamp() where id=$1",[newReceipt]);
  assert.equal((await a.query("select special_activity_checkout_adjust($1,$2,$3) state",[org,course,newReceipt])).rows[0].state,"review");
  assert.equal((await a.query("select course_bag_revoke_voided_units($1) n",[newReceipt])).rows[0].n,1);
  assert.equal((await a.query("select count(*)::integer n from course_bag_units where transaction_id=$1 and drawn_at is not null",[newReceipt])).rows[0].n,1);
  console.log("PASS course bag staged grant: two paid units, single event, no replay, draw increments used, refund retains drawn evidence");

  console.log("PASS checkout qualification: actual connection contention, settled-event dedupe, AND/OR, cumulative awards, cap, pinned version, unpaid rejection, void rollback and used-prize review");
  console.log("PASS overlapping version saves reject stale writes; previous rule, draw and entitlement retained");
  console.log("PASS actual concurrent PostgreSQL sessions: entitlement replay, accumulation and limits, final-stock contention, sold-out rollback, draw replay, one-time redemption, org scoping, privileges");
} finally {
  if(a) await a.query("rollback").catch(()=>{});
  await Promise.allSettled([a,b,observer].filter(Boolean).map(db=>db.end()));
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const { Client } = (await import(process.env.MEMBER_BROADCAST_TEST_PG_DRIVER || "pg")).default;
const database = "retail_test_" + randomUUID().replaceAll("-", "");
async function connect(name) {
  const connection = new Client({host:"127.0.0.1", port:55432, user:"postgres", database:name});
  await connection.connect();
  return connection;
}
const admin = await connect("postgres");
let a, b, booking;
const bookingDatabase=database+"_booking";
const [org, other, branch, member, tracked, untracked, first, second] = Array.from({length:8}, randomUUID);
try {
  await admin.query("create database " + database);
  [a,b] = await Promise.all([connect(database),connect(database)]);
  await a.query(`
    do $$ begin
      if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
      if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
      if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
    end $$;
    create type public.inventory_movement_type as enum ('RECEIVE','SALE','ADJUSTMENT','REVERSAL');
    create type public.payment_method as enum ('CASH','CARD','TRANSFER','OTHER');
    create table public.organizations(id uuid primary key);
    create table public.locations(id uuid primary key,organization_id uuid,is_active boolean);
    create table public.customers(id uuid primary key,organization_id uuid,status text);
    create table public.products(id uuid primary key,organization_id uuid,name text,price_minor bigint,currency text,is_active boolean);
    create table public.transactions(id uuid primary key default gen_random_uuid(),organization_id uuid,location_id uuid,
      customer_id uuid,app_id text,transaction_number text,status text,subtotal_minor bigint,discount_total_minor bigint,
      total_minor bigint,currency text,created_by_staff_id text,completed_at timestamptz,voided_at timestamptz,voided_by text,void_reason text);
    create table public.transaction_items(id uuid primary key default gen_random_uuid(),organization_id uuid,transaction_id uuid,
      type text,reference_id text,name_snapshot text,unit_price_minor bigint,quantity integer,line_subtotal_minor bigint,
      discount_amount_minor bigint,line_total_minor bigint,sort_order integer);
    create table public.transaction_payments(organization_id uuid,transaction_id uuid,method public.payment_method,
      amount_minor bigint,paid_at timestamptz);
    create table public.inventory_movements(id uuid primary key default gen_random_uuid(),organization_id uuid,location_id uuid,
      product_id uuid,type public.inventory_movement_type,quantity_delta integer,reason text,note text,transaction_id uuid,
      transaction_item_id uuid,reverses_movement_id uuid,effect_key text,created_by_staff_id text);
    create unique index on public.inventory_movements(organization_id,effect_key) where effect_key is not null;
    create function public.next_transaction_number(uuid,timestamptz) returns text language sql as 'select gen_random_uuid()::text';
  `);
  for (const name of ["20261205001000_product_inventory_policy", "20261205002000_product_receipt_inventory",
    "20261205003000_product_standalone_settlement"]) {
    await a.query(await readFile(new URL("../supabase/migrations/" + name + ".sql", import.meta.url), "utf8"));
  }
  await a.query("insert into organizations values ($1),($2)",[org,other]);
  await a.query("insert into locations values ($1,$2,true)",[branch,org]);
  await a.query("insert into customers values ($1,$2,'ACTIVE')",[member,org]);
  await a.query("insert into products values ($1,$3,'物品',500,'TWD',true,true),($2,$3,'活動',500,'TWD',true,false)",[tracked,untracked,org]);
  await a.query("select record_product_stock($1,$2,$3,'manager','receive',1,'fixture','fixture-restock-0001')",[org,branch,tracked]);
  const settle = (db, request, product=tracked, amount=500, tenant=org) =>
    db.query("select settle_standalone_product_checkout($1,$2,$3,'staff',$4,$5,'CASH',$6) id",
      [tenant,branch,member,request,JSON.stringify([{productId:product,quantity:1}]),amount]);
  const voidReceipt = (db,id,amount) =>
    db.query("select void_standalone_product_checkout($1,$2,'manager','refund verified',$3)",[org,id,amount]);
  const stock = async () => Number((await a.query("select sum(quantity_delta) balance from inventory_movements where product_id=$1",[tracked])).rows[0].balance);

  await a.query("begin");
  const receipt = (await settle(a,first)).rows[0].id;
  const contender = settle(b,second).then(result => ({result}),error => ({error}));
  await delay(125);
  const wait = await a.query("select exists(select from pg_stat_activity where wait_event_type='Lock' and query like '%settle_standalone_product_checkout%') waiting");
  assert.equal(wait.rows[0].waiting,true);
  await a.query("commit");
  assert.equal((await contender).error?.code,"23514");
  assert.equal(await stock(),0);
  assert.equal((await settle(b,first)).rows[0].id,receipt);
  await assert.rejects(settle(b,first,tracked,499), {code:"23505"});
  await assert.rejects(settle(b,randomUUID(),untracked,500,other), {code:"23514"});
  assert.equal(Number((await a.query("select count(*) n from transactions")).rows[0].n),1);

  await assert.rejects(voidReceipt(a,receipt,499), {code:"23514"});
  await a.query("update products set tracks_inventory=false where id=$1",[tracked]);
  await Promise.all([voidReceipt(a,receipt,500),voidReceipt(b,receipt,500)]);
  assert.equal(await stock(),1);
  assert.equal(Number((await a.query("select count(*) n from inventory_movements where type='REVERSAL'")).rows[0].n),1);

  await settle(a,randomUUID(),untracked);
  assert.equal(Number((await a.query("select count(*) n from inventory_movements where product_id=$1",[untracked])).rows[0].n),0);
  await a.query("update products set tracks_inventory=true where id=$1",[tracked]);
  await a.query(await readFile(new URL("../supabase/migrations/20261205004000_product_standalone_release_guard.sql", import.meta.url), "utf8"));
  await a.query("begin");
  const mixed = (await a.query("insert into transactions(organization_id,location_id,status,currency,created_by_staff_id) values ($1,$2,'COMPLETED','TWD','staff') returning id",[org,branch])).rows[0].id;
  await assert.rejects(a.query("insert into transaction_items(organization_id,transaction_id,type,reference_id,quantity,unit_price_minor) values ($1,$2,'SERVICE','service',1,1000),($1,$2,'PACKAGE_PURCHASE','package',1,2000),($1,$2,'PRODUCT',$3,1,500)",[org,mixed,tracked]), {code:"23514"});
  await a.query("rollback");
  assert.equal(await stock(),1);
  assert.equal(Number((await a.query("select count(*) n from transactions where id=$1",[mixed])).rows[0].n),0);
  const final = (await settle(a,randomUUID())).rows[0].id;
  assert.equal(await stock(),0);
  const history = await a.query(`select t.status,i.reference_id,i.name_snapshot from transactions t
    join transaction_items i on i.transaction_id=t.id and i.organization_id=t.organization_id
    where t.organization_id=$1 and t.customer_id=$2 and t.id=$3 and i.type='PRODUCT'`, [org,member,final]);
  assert.deepEqual(history.rows,[{status:"COMPLETED",reference_id:tracked,name_snapshot:"物品"}]);
  await voidReceipt(a,final,500);
  assert.equal(await stock(),1);
  console.log("PASS isolated PostgreSQL: member history, standalone stock, competing connections, rollback, replay, whole refund and rejection of mixed checkout.");

  // Course-bag integration uses the exact existing course migrations and
  // receipt routines against disposable rows only.
  await a.query(`
    create schema extensions;
    create extension pgcrypto with schema extensions;
    create table public.member_line_customer_links(organization_id uuid,customer_id uuid,line_subject_hash text,verified_at timestamptz);
    create table public.line_customer_bindings(organization_id text,customer_uuid uuid,line_user_id_hash text,status text,unbound_at timestamptz,blocked_at timestamptz);
  `);
  for(const file of [
    "beauty-os/special_activity_designs.sql","beauty-os/special_activity_draws.review.sql",
    "migrations/20261204213000_special_activity_operations.sql",
    "migrations/20261204223000_special_activity_qualification_versions.sql",
    "migrations/20261204230000_special_activity_checkout_grants.sql",
    "migrations/20261205163000_course_bag_order_snapshots.sql",
    "migrations/20261205200000_course_bag_unit_ledger.sql",
    "migrations/20261205220000_course_bag_atomic_unit_checkout.sql",
    "migrations/20261205230000_course_bag_member_awards.sql",
    "migrations/20261206000000_course_bag_release_candidate.sql",
    "migrations/20261206010000_course_bag_checkout_reservations.sql",
    "migrations/20261206021000_course_bag_payment_observation.sql",
    "migrations/20261206101000_course_bag_purchase_rule_snapshots.sql",
    "migrations/20261206102000_course_bag_package_quota.sql",
    "migrations/20261206104000_course_bag_confirm_package_purchase.sql",
  ]) await a.query(await readFile(new URL("../supabase/"+file,import.meta.url),"utf8"));
  const courseOrg="62bd49b6-a4c3-4da1-b53e-4746923685f1";
  const course="1f394965-143c-4c0d-a24c-74ba09ecd90b", bag="5f915847-d724-44b9-b07e-06f94b1ef813";
  const [courseLoc,customer,release,prize,request]=Array.from({length:5},randomUUID);
  await a.query("insert into organizations values ($1)",[courseOrg]);
  await a.query("insert into locations values ($1,$2,true)",[courseLoc,courseOrg]);
  await a.query("insert into customers values ($1,$2,'ACTIVE')",[customer,courseOrg]);
  await a.query("insert into member_line_customer_links values($1,$2,$3,clock_timestamp())",[courseOrg,customer,"a".repeat(64)]);
  await a.query("insert into products values($1,$2,'course fixture',500,'TWD',true,false)",[bag,courseOrg]);
  await a.query("insert into special_activity_designs(id,organization_id,title,status,published_design) values($1,$2,'course fixture','published',jsonb_build_object('drawEnabled',true))",[course,courseOrg]);
  const buy=(db,key,n)=>db.query("select course_bag_atomic_unit_checkout($1,$2,$3,'staff',$4,$5,'CASH',$6) as id",
    [courseOrg,courseLoc,customer,key,JSON.stringify([{productId:bag,quantity:n}]),500*n]).then(r=>r.rows[0].id);
  await assert.rejects(buy(a,request,2),/course_bag_release_unavailable/);
  await a.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,2,'fixture','{}')",[course]);
  await a.query("begin");
  const courseSnapshot=[{id:randomUUID(),name:"fixture main course"}];
  await assert.rejects(b.query("select course_bag_prepare_release_candidate('manager','[]')"),/course_bag_courses_required/);
  for (const [label,stock] of [["$1,440",40],["$1,340",30],["$1,240",20],["$1,140",10]]) {
    await a.query("insert into special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining) values($1,$2,$3,$3,$3)",[course,label,stock]);
  }
  await a.query("insert into course_bag_award_drafts(activity_id,courses,updated_by) values($1,$2,'manager')",[course,JSON.stringify(courseSnapshot)]);
  const prepare=()=>a.query("select course_bag_prepare_release_candidate('manager',$1) result",[JSON.stringify(courseSnapshot)]).then(r=>r.rows[0].result);
  const candidate=await prepare();
  assert.deepEqual(await prepare(),candidate);
  await a.query("update course_bag_award_drafts set courses=$1,updated_at=clock_timestamp() where activity_id=$2",[JSON.stringify([{id:randomUUID(),name:"later course"}]),course]);
  await a.query("update course_bag_award_drafts set courses=$1,purchase_rules=jsonb_set(purchase_rules,'{1340}', '{\"limit\":12,\"mode\":\"once\"}'),updated_at=clock_timestamp() where activity_id=$2",[JSON.stringify(courseSnapshot),course]);
  const revised=await prepare();
  assert.notEqual(revised.id,candidate.id);
  const nextPrize=(await a.query("select prize_snapshot from course_bag_release_candidates where id=$1",[revised.id])).rows[0].prize_snapshot;
  assert.deepEqual(nextPrize.find(prize=>prize.coursePrice===1340).purchaseRule,{limit:12,mode:"once"});
  const locked=(await a.query("select course_snapshot,prize_snapshot,usage_rules from course_bag_release_candidates where id=$1",[candidate.id])).rows[0];
  assert.deepEqual(locked.course_snapshot,courseSnapshot);
  assert.deepEqual(locked.prize_snapshot.map(prize=>prize.coursePrice),[1440,1340,1240,1140]);
  assert.equal(locked.usage_rules.addOnsChargedSeparately,true);
  assert.ok(locked.prize_snapshot.every(prize=>prize.purchaseRule.limit===20&&prize.purchaseRule.mode==="cumulative"));
  assert.equal((await a.query("select count(*)::int n from course_bag_release_versions where activity_id=$1",[course])).rows[0].n,0);
  assert.equal((await a.query("select has_function_privilege('authenticated','course_bag_prepare_release_candidate(text,jsonb)','execute') ok")).rows[0].ok,false);
  await a.query("update products set is_active=false where id=$1",[bag]);
  const finalize=()=>a.query("select course_bag_finalize_release_candidate($1,'fixture approved v1','fixture approved terms') id",[candidate.id]);
  assert.equal((await finalize()).rows[0].id,candidate.id);
  assert.equal((await finalize()).rows[0].id,candidate.id);
  assert.equal((await a.query("select is_active from products where id=$1",[bag])).rows[0].is_active,false);
  assert.deepEqual((await a.query("select prize_pool_snapshot from course_bag_release_versions where id=$1",[candidate.id])).rows[0].prize_pool_snapshot,locked.prize_snapshot);
  assert.equal((await a.query("select has_function_privilege('service_role','course_bag_finalize_release_candidate(uuid,text,text)','execute') ok")).rows[0].ok,false);
  await a.query("rollback");
  console.log("PASS release candidate: four exact prizes, immutable courses, repeat-safe preparation and restricted finalization without activating sale");
  await a.query("insert into special_activity_prize_inventory(id,activity_id,name,weight,initial_stock,remaining) values($1,$2,'course prize',1,2,2)",[prize,course]);
  const secondCourse=randomUUID();
  await a.query("insert into course_bag_release_versions values($1,$2,2,'fixture','fixture',$3,2)",[release,course,JSON.stringify([{id:prize,weight:1,coursePrice:1140,purchaseRule:{limit:20,mode:"cumulative"},courses:[{id:randomUUID(),name:"fixture course"},{id:secondCourse,name:"fixture second course"}]}])]);
  await assert.rejects(a.query("select settle_standalone_product_checkout($1,$2,$3,'staff',$4,$5,'CASH',500)",
    [courseOrg,courseLoc,customer,randomUUID(),JSON.stringify([{productId:bag,quantity:1}])]),/course_bag_reservation_required/);
  await a.query("begin");
  const receipt2=await buy(a,request,2);
  const competitor=buy(b,randomUUID(),1).catch(error=>error);
  let blocked=false;
  for(let i=0;i<50;i++){
    const r=await a.query("select wait_event_type from pg_stat_activity where pid=$1",[b.processID]);
    if(r.rows[0]?.wait_event_type==="Lock"){blocked=true;break;}
    await delay(20);
  }
  assert.equal(blocked,true);
  await a.query("commit");
  assert.match((await competitor).message,/course_bag_reservation_rejected/);
  assert.equal(await buy(b,request,2),receipt2);
  assert.equal((await a.query("select count(*)::int n from transactions where organization_id=$1",[courseOrg])).rows[0].n,1);
  const units=(await a.query("select position,draw_deadline=t.completed_at+interval '720 hours' exact from course_bag_units u join transactions t on t.id=u.transaction_id where u.transaction_id=$1 order by position",[receipt2])).rows;
  assert.deepEqual(units,[{position:1,exact:true},{position:2,exact:true}]);
  const readRights=(db,who)=>db.query("select course_bag_member_paid_rights($1) as data",[who]).then(r=>r.rows[0].data);
  const drawKey=randomUUID();
  const draw=(db,who)=>db.query("select course_bag_member_paid_draw($1,$2) as data",[who,drawKey]).then(r=>r.rows[0].data);
  assert.deepEqual(await readRights(a,customer),{remaining:2,records:[]});
  assert.deepEqual(await readRights(a,member),{remaining:0,records:[]});
  const results=await Promise.all([draw(a,customer),draw(b,customer)]);
  assert.deepEqual(results[0],results[1]);
  assert.equal(results[0].remaining,1);
  assert.equal((await readRights(a,customer)).records[0].course_price,1140);
  assert.equal((await readRights(a,customer)).records[0].courses[0].name,"fixture course");
  await assert.rejects(draw(b,member),/course_bag_ineligible/);
  assert.equal((await a.query("select has_function_privilege('authenticated','course_bag_member_paid_draw(uuid,uuid)','execute') ok")).rows[0].ok,false);
  const awardCourse=(await readRights(a,customer)).records[0].courses[0].id;
  const reserve=(db,key,service,sessions)=>db.query(
    "select course_bag_reserve_package_purchase($1,$2,1,$3,$4,$5) data",
    [key,receipt2,customer,service,sessions],
  ).then(r=>r.rows[0].data);
  const firstPurchase=randomUUID();
  const firstReservation=await reserve(a,firstPurchase,awardCourse,5);
  assert.equal(firstReservation.amount,5700);
  assert.deepEqual(await reserve(b,firstPurchase,awardCourse,5),firstReservation);
  await assert.rejects(reserve(b,firstPurchase,awardCourse,6),/request_conflict/);
  await reserve(a,randomUUID(),secondCourse,8);
  await a.query("begin");
  const finalReservation=await reserve(a,randomUUID(),awardCourse,7);
  const excess=reserve(b,randomUUID(),secondCourse,1).catch(error=>error);
  let waiting=false;
  for(let i=0;i<50;i++){
    const state=await a.query("select wait_event_type from pg_stat_activity where pid=$1",[b.processID]);
    if(state.rows[0]?.wait_event_type==="Lock"){waiting=true;break;}
    await delay(20);
  }
  assert.equal(waiting,true);
  await a.query("commit");
  assert.equal(finalReservation.amount,7980);
  assert.match((await excess).message,/quota_exceeded/);
  assert.equal((await a.query("select sum(sessions)::int n from course_bag_package_purchases")).rows[0].n,20);
  assert.equal((await a.query("select count(*)::int n from course_bag_package_purchases where booking_receipt_id is not null")).rows[0].n,0);
  const [packageReceipt,packageId]=Array.from({length:2},randomUUID);
  const confirm=(db,amount)=>db.query("select course_bag_confirm_package_purchase($1,$2,$3,5,$4,$5,$6) id",
    [firstPurchase,customer,awardCourse,amount,packageReceipt,packageId]).then(r=>r.rows[0].id);
  await assert.rejects(confirm(a,5699),/package_evidence_conflict/);
  assert.deepEqual(await Promise.all([confirm(a,5700),confirm(b,5700)]),[packageId,packageId]);
  assert.equal((await a.query("select count(*)::int n from course_bag_package_purchases where booking_receipt_id is not null")).rows[0].n,1);
  await a.query("delete from course_bag_package_purchases where purchase_id=$1",[receipt2]);
  console.log("PASS package quota: 5+8+7, two courses, same-request replay and concurrent excess rejection; holds are unpaid");
  const [checkout,draft,line,nextCheckout,nextDraft,nextLine]=Array.from({length:6},randomUUID);
  const hold=(db,ids,who=customer,course=awardCourse,stacked=false,original=2000)=>db.query(
    "select course_bag_hold_checkout_line($1,$2,$3,$4,$5,$6,1,$7,'fixture staff',$8) price",
    [...ids,course,who,receipt2,original,stacked]).then(r=>r.rows[0].price);
  await assert.rejects(hold(a,[checkout,draft,line],member),/course_bag_award_unavailable/);
  await assert.rejects(hold(a,[checkout,draft,line],customer,randomUUID()),/course_bag_course_ineligible/);
  await assert.rejects(hold(a,[checkout,draft,line],customer,awardCourse,true),/course_bag_checkout_invalid/);
  await assert.rejects(hold(a,[checkout,draft,line],customer,awardCourse,false,1100),/course_bag_course_ineligible/);
  await a.query("begin");
  assert.equal(await hold(a,[checkout,draft,line]),1140);
  const racingHold=hold(b,[nextCheckout,nextDraft,nextLine]).catch(error=>error);
  blocked=false;
  for(let i=0;i<50;i++){
    const lock=await a.query("select wait_event_type from pg_stat_activity where pid=$1",[b.processID]);
    if(lock.rows[0]?.wait_event_type==="Lock"){blocked=true;break;}
    await delay(20);
  }
  assert.equal(blocked,true);
  await a.query("commit");
  assert.equal((await racingHold).code,"23505");
  assert.equal(await hold(b,[checkout,draft,line]),1140);
  await b.query("select course_bag_hold_unknown_payment($1)",[checkout]);
  await a.query("select course_bag_hold_unknown_payment($1)",[checkout]);
  await assert.rejects(hold(b,[nextCheckout,nextDraft,nextLine]),{code:"23505"});
  const held=(await b.query("select state from course_bag_checkout_reservations where checkout_id=$1",[checkout])).rows[0];
  assert.equal(held.state,"payment_unknown");
  assert.equal((await b.query("select count(*)::int n from course_bag_checkout_observations where checkout_id=$1",[checkout])).rows[0].n,2);
  assert.equal((await b.query("select redeemed_at from course_bag_units where transaction_id=$1 and position=1",[receipt2])).rows[0].redeemed_at,null);
  assert.deepEqual((await b.query("select has_function_privilege('service_role','course_bag_hold_unknown_payment(uuid)','execute') service_call,has_table_privilege('authenticated','course_bag_checkout_reservations','select') member_read")).rows[0],{service_call:false,member_read:false});
  await admin.query("create database "+bookingDatabase);
  booking=await connect(bookingDatabase);
  await booking.query(`
    create table checkout_drafts(id uuid primary key);
    create table transactions(id uuid primary key,checkout_draft_id uuid,organization_id uuid,
      customer_id uuid,status text,completed_at timestamptz,total_minor bigint,voided_at timestamptz,
      currency text,discount_total_minor bigint,package_redemption jsonb);
    create table transaction_payments(transaction_id uuid,organization_id uuid,method text,amount_minor bigint,paid_at timestamptz);
    create table transaction_items(transaction_id uuid,organization_id uuid,app_id text,type text,
      reference_id text,quantity integer,unit_price_minor bigint,line_total_minor bigint,discount_amount_minor bigint);
  `);
  await booking.query(`
    create table customer_packages(id uuid, purchase_transaction_id uuid, organization_id uuid,
      customer_id uuid, status text, session_count_snapshot int, price_snapshot_minor bigint, included_service_ids_snapshot text[]);
    create table package_ledger_entries(transaction_id uuid,customer_package_id uuid,organization_id uuid,customer_id uuid,type text,session_delta int);
    alter table transaction_items add session_count_snapshot int;
  `);
  await booking.query(await readFile(new URL("../supabase/booking/20261206105000_course_bag_package_payment_proof.sql",import.meta.url),"utf8"));
  await booking.query(await readFile(new URL("../supabase/booking/20261206020000_course_bag_payment_evidence.sql",import.meta.url),"utf8"));
  const [bookingCustomer,bookingReceipt]=Array.from({length:2},randomUUID);
  const bookingOrg="f59c48df-68d1-4718-822c-f03e21aa5d9d";
  const [packDraft,packRequest]=Array.from({length:2},randomUUID);
  await booking.query("insert into checkout_drafts values($1)",[packDraft]);
  await booking.query("insert into course_bag_package_booking_plans values($1,$2,$3,'course-demo',5,5700)",[packRequest,packDraft,bookingCustomer]);
  const packageProof=()=>booking.query("select course_bag_read_package_payment($1) evidence",[packRequest]).then(r=>r.rows[0].evidence);
  assert.equal(await packageProof(),null);
  await booking.query("insert into transactions values($1,$2,$3,$4,'COMPLETED',clock_timestamp(),5700,null,'TWD',0,null)",[packageReceipt,packDraft,bookingOrg,bookingCustomer]);
  await booking.query("insert into transaction_payments values($1,$2,'CASH',5700,clock_timestamp())",[packageReceipt,bookingOrg]);
  await booking.query("insert into transaction_items values($1,$2,'package-line','PACKAGE_PURCHASE','pkg-demo',1,5700,5700,0,5)",[packageReceipt,bookingOrg]);
  assert.equal(await packageProof(),null);
  await booking.query("insert into customer_packages values($1,$2,$3,$4,'ACTIVE',5,5700,array['course-demo'])",[packageId,packageReceipt,bookingOrg,bookingCustomer]);
  await booking.query("insert into package_ledger_entries values($1,$2,$3,$4,'PURCHASE',5)",[packageReceipt,packageId,bookingOrg,bookingCustomer]);
  assert.equal((await packageProof()).package_id,packageId);
  assert.equal((await packageProof()).amount,5700);
  console.log("PASS package evidence: both receipt and package ledger required; finance posting is idempotent");
  const items=[
    {lineId:"01",type:"SERVICE",courseId:awardCourse,quantity:1,price:1140,total:1140},
    {lineId:"02",type:"CUSTOM",courseId:"booking-addon:fixture",quantity:1,price:300,total:300},
  ];
  const proof=async()=> (await booking.query("select course_bag_read_booking_payment_evidence($1) as data",[checkout])).rows[0].data;
  assert.equal((await proof()).state,"not_enrolled");
  await booking.query("insert into checkout_drafts values($1)",[draft]);
  await booking.query("insert into course_bag_booking_evidence_intents(checkout_id,draft_id,organization_id,customer_id,expected_total,expected_items) values($1,$2,$3,$4,1440,$5)",
    [checkout,draft,bookingOrg,bookingCustomer,JSON.stringify(items)]);
  assert.equal((await proof()).state,"unknown");
  await booking.query("insert into transactions values($1,$2,$3,$4,'COMPLETED',clock_timestamp(),1440,null,'TWD',0,null)",[bookingReceipt,draft,bookingOrg,bookingCustomer]);
  assert.equal((await proof()).state,"review");
  for(const row of items)await booking.query("insert into transaction_items values($1,$2,$3,$4,$5,1,$6,$6,0,null)",[bookingReceipt,bookingOrg,row.lineId,row.type,row.courseId,row.price]);
  await booking.query("insert into transaction_payments values($1,$2,'CASH',1440,clock_timestamp())",[bookingReceipt,bookingOrg]);
  const confirmed=await proof();
  assert.equal(confirmed.state,"confirmed");
  assert.equal(confirmed.amount,1440);
  assert.equal(confirmed.receiptId,bookingReceipt);
  const ingest=(db,amt=1440)=>db.query("select course_bag_record_booking_payment($1,$2,$3,$4,$5,$6,$7) as created",
    [checkout,draft,customer,bookingCustomer,bookingReceipt,amt,confirmed.completedAt]).then(r=>r.rows[0].created);
  // A failed finance attempt rolls back. The independent booking receipt
  // survives, and its same evidence can be replayed once finance resumes.
  await a.query("begin");
  assert.equal(await ingest(a),true);
  await a.query("rollback");
  assert.equal((await proof()).state,"confirmed");
  assert.deepEqual((await Promise.all([ingest(a),ingest(b)])).sort(),[false,true]);
  await assert.rejects(ingest(b,1439),/course_bag_payment_evidence_conflict/);
  assert.equal((await a.query("select redeemed_at from course_bag_units where transaction_id=$1 and position=1",[receipt2])).rows[0].redeemed_at,null);
  await booking.query("update transactions set status='VOIDED',voided_at=clock_timestamp() where id=$1",[bookingReceipt]);
  assert.equal((await proof()).state,"review");
  console.log("PASS independent booking and finance databases: exact receipt, unchanged add-on, missing proof, rollback, concurrent replay and void review");
  console.log("PASS reservation foundation: ownership, locked course and price, no stacking, concurrent exclusion, replay and unknown-payment retention");
  await a.query("select void_standalone_product_checkout($1,$2,'manager','fixture refund',1000)",[courseOrg,receipt2]);
  await a.query("select void_standalone_product_checkout($1,$2,'manager','fixture retry',1000)",[courseOrg,receipt2]);
  const states=(await a.query("select position,drawn_at is not null drawn,refunded_at is not null refunded from course_bag_units where transaction_id=$1 order by position",[receipt2])).rows;
  assert.deepEqual(states,[{position:1,drawn:true,refunded:false},{position:2,drawn:false,refunded:true}]);
  assert.deepEqual((await a.query("select position from course_bag_refund_reviews where transaction_id=$1",[receipt2])).rows,[{position:1}]);
  assert.equal((await readRights(b,customer)).records[0].review_required,true);
  assert.equal((await readRights(b,customer)).remaining,0);
  console.log("PASS paid award bridge: member isolation, concurrent replay, immutable course snapshot and refund review");
  assert.ok(await buy(b,randomUUID(),1));
  const regressed=await settle(b,randomUUID(),untracked);
  assert.ok(regressed.rows[0].id);
  console.log("PASS course bag atomic retail: no release, legacy bypass rejection, two-bag proof, concurrent capacity, replay, rollback, drawn refund review, capacity return and ordinary retail");

} finally {
  await Promise.allSettled([a?.end(),b?.end(),booking?.end()]);
  await admin.query("drop database if exists " + database + " with (force)");
  await admin.query("drop database if exists "+bookingDatabase+" with (force)");
  await admin.end();
}

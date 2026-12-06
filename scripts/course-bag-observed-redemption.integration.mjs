import { runFirstSettlement } from "./course-bag-first-settlement.integration.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";

const { Client } = (await import(process.env.TEST_PG_DRIVER || "pg")).default;
export async function runObservedRedemption({httpRecovery}={}) {
const database = "observed_redemption_" + randomUUID().replaceAll("-", "");
async function connect(db) {
  const client = new Client({host:"127.0.0.1", port:55432, user:"postgres", database:db});
  await client.connect();
  return client;
}
const admin = await connect("postgres");
let a, b;
try {
  await admin.query("create database " + database);
  [a,b] = await Promise.all([connect(database),connect(database)]);
  await a.query(`
    create table course_bag_units(transaction_id uuid,position int,customer_id uuid,drawn_at timestamptz,refunded_at timestamptz,redeemed_at timestamptz,redeemed_by text);
    create table customers(id uuid primary key,status text,organization_id uuid);
    alter table course_bag_units add primary key(transaction_id,position);
    create table transactions(id uuid,customer_id uuid,status text,voided_at timestamptz);
    create table course_bag_refund_reviews(transaction_id uuid,position int);
    alter table course_bag_units add prize_id uuid, add draw_request uuid default gen_random_uuid(), add prize_name text, add draw_deadline timestamptz;
    alter table transactions add organization_id uuid;
    create table course_bag_order_snapshots(transaction_id uuid,release_id uuid);
    create table course_bag_release_versions(id uuid,activity_id uuid,prize_pool_snapshot jsonb);
  `);
  for (const migration of [
    "20261206010000_course_bag_checkout_reservations",
    "20261206021000_course_bag_payment_observation",
    "20261206060000_course_bag_atomic_redemption",
    "20261206061000_course_bag_checkout_recovery",
    "20261206062000_course_bag_checkout_quote",
    "20261206063000_course_bag_batch_reservation",
    "20261206064000_course_bag_member_redemption_receipts",
    "20261206067000_course_bag_hold_outcome",
  ]) {
    await a.query(await readFile(new URL(`../supabase/migrations/${migration}.sql`,import.meta.url),"utf8"));
  }
  const [checkout, customer, draft, purchase] = Array.from({length:4}, randomUUID);
  const finalize = "select course_bag_finalize_observed_checkout($1) receipt";
  const redeemed = async () => (await a.query("select count(*)::int n from course_bag_units where redeemed_at is not null")).rows[0].n;
  await a.query("insert into customers values($1,'ACTIVE','62bd49b6-a4c3-4da1-b53e-4746923685f1')",[customer]);
  await a.query("insert into transactions values($1,$2,'COMPLETED',null,'62bd49b6-a4c3-4da1-b53e-4746923685f1')",[purchase,customer]);
  await a.query("insert into course_bag_units select $1,n,$2,now(),null,null,null,null from generate_series(1,2) n",[purchase,customer]);
  const [release,prize,course,secondPrize] = Array.from({length:4},randomUUID);
  await a.query("update course_bag_units set prize_id=case when position=1 then $1::uuid else $2::uuid end",[prize,secondPrize]);
  await a.query("insert into course_bag_order_snapshots values($1,$2)",[purchase,release]);
  await a.query("insert into course_bag_release_versions values($1,'1f394965-143c-4c0d-a24c-74ba09ecd90b',$2)",
    [release,JSON.stringify([{ id:prize, coursePrice:1440, courses:[{id:course,name:"Fixture course"}] },{ id:secondPrize, coursePrice:1240, courses:[{id:course,name:"Fixture course"}] }])]);
  const available = "select * from course_bag_available_checkout_awards($1)";
  const awards = await a.query(available,[customer]);
  assert.equal(awards.rowCount,2);
  assert.equal(awards.rows[0].course_price,1440);
  assert.deepEqual(awards.rows[0].courses,[{id:course,name:"Fixture course"}]);
  assert.equal((await a.query(available,[randomUUID()])).rowCount,0);
  const bookingCustomer = randomUUID();
  const lines = [1,2].map(position=>({line_id:randomUUID(),course_id:course,purchase_id:purchase,
    award_position:position,original_price:1800}));
  const hold = "select course_bag_hold_checkout_batch($1,$2,$3,$4,'staff',4899,$5) total";
  const holdArgs = [checkout,draft,customer,bookingCustomer];
  await assert.rejects(a.query(hold,[...holdArgs,JSON.stringify([lines[0],{...lines[1],course_id:randomUUID()}])]), /course_ineligible/);
  const rejectedId=randomUUID();
  const rejectedArgs=[rejectedId,randomUUID(),customer,bookingCustomer];
  const outcome=hold.replace("course_bag_hold_checkout_batch","course_bag_request_checkout_hold");
  const invalid=JSON.stringify([lines[0],{...lines[1],course_id:randomUUID()}]);
  const [rejectA,rejectB]=await Promise.all([a.query(outcome,[...rejectedArgs,invalid]),b.query(outcome,[...rejectedArgs,invalid])]);
  assert.deepEqual(rejectA.rows[0].total,{state:"rejected"});
  assert.deepEqual(rejectB.rows[0].total,{state:"rejected"});
  assert.deepEqual((await a.query(outcome,[...rejectedArgs,JSON.stringify(lines)])).rows[0].total,{state:"rejected"});
  assert.equal((await a.query(available,[customer])).rowCount,2);
  for (let i=0;i<2;i++)
    assert.equal((await a.query(hold,[...holdArgs,JSON.stringify(lines)])).rows[0].total,"3979");
  assert.equal((await a.query(available,[customer])).rowCount,0);
  await assert.rejects(a.query(finalize,[checkout]), /payment_not_confirmed/);
  assert.equal(await redeemed(),0);
  const evidence = await runFirstSettlement({draft,customer:bookingCustomer,checkout,
    beforeSettlement: async ({booking,actor})=>{
      if (!httpRecovery) return;
      await a.query("insert into course_bag_refund_reviews values($1,2)",[purchase]);
      try {
        const financeHold={p_checkout:checkout,p_draft:draft,p_finance_customer:customer,p_booking_customer:bookingCustomer,
          p_staff:"staff",p_original_total:4899,p_lines:lines};
        await booking.query("update course_bag_booking_settlement_plans set finance_hold=$2,hold_confirmed=false where checkout_id=$1",
          [checkout,JSON.stringify(financeHold)]);
        await httpRecovery({booking,finance:a,actor,checkout,draft,bookingCustomer});
      }
      finally { await a.query("delete from course_bag_refund_reviews where transaction_id=$1",[purchase]); }
    },
  });
  const receipt = evidence.receiptId;
  const settledAt = evidence.completedAt;
  const recover = "select course_bag_recover_verified_checkout($1,$2,$3,$4,$5,$6) receipt";
  const args = [checkout,draft,bookingCustomer,receipt,3979,settledAt];
  await assert.rejects(a.query(recover,[...args.slice(0,4),3980,settledAt]), /payment_plan_mismatch/);
  await assert.rejects(a.query(recover,[checkout,draft,randomUUID(),...args.slice(3)]), /payment_plan_mismatch/);

  if (!httpRecovery) {
  await a.query("insert into course_bag_refund_reviews values($1,2)",[purchase]);
  await assert.rejects(a.query(recover,args), /award_unavailable/);
  assert.equal((await a.query("select count(*)::int n from course_bag_booking_payment_observations")).rows[0].n,0);
  assert.equal(await redeemed(),0);
  await a.query("delete from course_bag_refund_reviews where transaction_id=$1",[purchase]);
  }
  await a.query("begin");
  assert.equal((await a.query(recover,args)).rows[0].receipt,receipt);
  const concurrent = b.query(recover,args);
  let waiting = false;
  for (let i=0;i<100;i++) {
    const state = await a.query("select wait_event_type from pg_stat_activity where pid=$1",[b.processID]);
    if (state.rows[0]?.wait_event_type==="Lock") {waiting=true;break;}
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.equal(waiting,true);
  await a.query("commit");
  assert.equal((await concurrent).rows[0].receipt,receipt);
  assert.equal(await redeemed(),2);
  assert.equal((await a.query("select award_count from course_bag_checkout_redemptions")).rows[0].award_count,2);
  const rights = "select course_bag_member_paid_rights($1) as rights";
  const result = (await a.query(rights,[customer])).rows[0].rights.records;
  assert.equal(result.length,2);
  assert.ok(result.every(record => record.redemption_receipt_id===receipt &&
    record.redemption_total===3979 && record.redeemed_course_name==="Fixture course"));
  assert.deepEqual((await a.query(rights,[randomUUID()])).rows[0].rights.records,[]);
  const grants = await a.query("select role,has_function_privilege(role,'course_bag_finalize_observed_checkout(uuid)','EXECUTE') permitted from unnest(array['anon','authenticated','service_role']) role");
  assert.ok(grants.rows.every(row=>!row.permitted));
  assert.equal((await a.query("select count(*)::int n from course_bag_booking_payment_observations")).rows[0].n,1);
  console.log("PASS: booking receipt survives a failed finance attempt across two databases, unknown payment held, refund review rolls back whole batch, concurrent retry returns same receipt, RPC private, quote excludes cross-member and held awards");
} finally {
  await a?.end();
  await b?.end();
  await admin.query("drop database " + database);
  await admin.end();
}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await runObservedRedemption();

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { withFinancePackageFixture } from "./course-bag-finance-package-fixture.mjs";

const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const activity = "1f394965-143c-4c0d-a24c-74ba09ecd90b";
const bag = "5f915847-d724-44b9-b07e-06f94b1ef813";
const release = "70a8ccdc-a9d0-45a3-bf3f-96babfc6d2e0";

export async function verifyCourseBagLaunch(checkReceipts, verifyNewRelease) {
await withFinancePackageFixture(async ({finance,second,member,award,course1,booking,actor,course2}) => {
  await finance.query(`
    create table if not exists public.booking_source_customer_links(
      organization_id uuid, finance_booking_customer_id uuid, source_customer_key text,
      status text,evidence_kind text,revoked_at timestamptz
    );
    delete from public.course_bag_units;
    delete from public.course_bag_order_snapshots;
    delete from public.special_activity_prize_inventory;
  `);
  for (const name of [
    "20261205001000_product_inventory_policy",
    "20261205002000_product_receipt_inventory",
    "20261205003000_product_standalone_settlement",
    "20261205183000_course_bag_atomic_checkout",
    "20261205230000_course_bag_member_awards",
    "20261206000000_course_bag_release_candidate",
    "20261206021000_course_bag_payment_observation",
    "20261206060000_course_bag_atomic_redemption",
    "20261206064000_course_bag_member_redemption_receipts",
    "20261206113000_course_bag_package_refund",
    "20261206124000_course_bag_sale_control",
  ]) {
    try { await finance.query(await readFile(new URL("../supabase/migrations/"+name+".sql",import.meta.url),"utf8")); }
    catch (error) { throw Error(name+": "+error.message,{cause:error}); }
  }
  await finance.query("insert into products(id,organization_id,name,price_minor,currency,is_active,tracks_inventory) values($1,$2,'課程自由福袋',500,'TWD',false,false)",[bag,org]);
  // Match the live V3 generic rule. Its product belongs to the old flow.
  const genericRule = { mode:"automatic",logic:"AND",dailyCap:1,perGrant:1,validDays:30,
    conditions:[{kind:"product",value:"0c9e633b-3584-415a-863a-4e8bf11158f4"}],
    monthlyCap:1,activityCap:30,checkoutActive:true };
  await finance.query("insert into special_activity_qualification_versions(activity_id,version,created_by,configuration) values($1,3,'fixture',$2)",[activity,JSON.stringify(genericRule)]);
  const snapshot = [];
  for(const [price,n] of [[1440,40],[1340,30],[1240,20],[1140,10]]) {
    const {rows:[row]}=await finance.query("insert into special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining) values($1,$2,$3,$3,$3) returning id",[activity,String(price),n]);
    snapshot.push({id:row.id,coursePrice:price,weight:n,initialStock:n,purchaseRule:{mode:"cumulative",limit:20},courses:[{id:course1,name:"A"}]});
  }
  await finance.query("insert into course_bag_release_versions values ($1,$2,3,'3','fixture-approved terms',$3,100)",[release,activity,JSON.stringify(snapshot)]);
  const location=(await finance.query("select id from public.locations where app_id='test-branch'")).rows[0].id;
  const q=async (conn,statement,values=[]) => (await conn.query(statement,values)).rows[0]?.value;
  const sale=(open,revision=null,rule=release)=>q(finance,"select public.course_bag_set_sale($1,$2,$3,'manager') as value",[open,rule,revision]);
  const paid=(key,qty=1,amount=500*qty)=>q(finance,"select public.course_bag_atomic_unit_checkout($1,$2,$3,'staff',$4,$5,'CASH',$6) as value",[org,location,member,key,JSON.stringify([{productId:bag,quantity:qty}]),amount]);
  const draw=(conn,key,customer=member)=>q(conn,"select public.course_bag_member_paid_draw($1,$2) as value",[customer,key]);
  const status=()=>q(finance,"select public.course_bag_sale_status() as value");
  assert.equal((await status()).state,"closed");
  await assert.rejects(paid(randomUUID()),/course_bag_release_unavailable/);
  await assert.rejects(sale(true,null,randomUUID()));
  const open=await sale(true);
  assert.equal(open.state,"open");
  await assert.rejects(sale(false,null),/sale_stale/);
  const committed = () => q(finance,`select json_build_object(
    'receipts',(select count(*) from public.product_checkout_requests),
    'payments',(select count(*) from public.transaction_payments),
    'snapshots',(select count(*) from public.course_bag_order_snapshots),
    'units',(select count(*) from public.course_bag_units),
    'grants',(select count(*) from public.special_activity_checkout_events)
  ) as value`);
  const openingCounts=await committed();
  const oneKey=randomUUID();
  const key=randomUUID();
  await assert.rejects(paid(oneKey),/course_bag_grant_unavailable/);
  await assert.rejects(paid(key,2),/course_bag_single_purchase_required/);
  assert.deepEqual(await committed(),openingCounts);
  console.log("REPRODUCTION: the legacy grant rejects a single V3 bag and the legacy quantity check rejects two; both roll back every write.");

  await finance.query(await readFile(new URL("../supabase/migrations/20261207002500_course_bag_remove_legacy_checkout_grant.sql",import.meta.url),"utf8"));
  // A caller that bypasses the approved wrapper cannot commit even with
  // the bag SKU in the catalogue.
  await assert.rejects(q(finance,"select public.settle_standalone_product_checkout($1,$2,$3,'staff',$4,$5,'CASH',500) as value",
    [org,location,member,randomUUID(),JSON.stringify([{productId:bag,quantity:1}])]),/course_bag_reservation_required/);
  assert.deepEqual(await committed(),openingCounts);
  const single=await paid(oneKey);
  const items=await finance.query("select quantity,line_total_minor::int as amount from public.transaction_items where transaction_id=$1",[single]);
  assert.deepEqual(items.rows,[{quantity:1,amount:500}]);
  assert.equal(await q(finance,"select count(*)::int as value from public.course_bag_units where transaction_id=$1",[single]),1);
  assert.equal((await prepForCleanup(single)).stage,"reserved");
  await q(finance,"select public.void_standalone_product_checkout($1,$2,'manager','fixture refund',500) as value",[org,single]);
  async function prepForCleanup(tx) {
    return q(finance,"select public.course_bag_prepare_retail_refund($1,$2,'manager','case review',500) as value",[org,tx]);
  }
  const args=[org,location,member,key,JSON.stringify([{productId:bag,quantity:2}])];
  const [receipt,replayed]=await Promise.all([finance,second].map(conn=>q(conn,
    "select public.course_bag_atomic_unit_checkout($1,$2,$3,'staff',$4,$5,'CASH',1000) as value",args)));
  assert.equal(receipt,replayed);
  assert.equal(await q(finance,"select count(*)::int as value from public.transaction_payments where transaction_id=$1",[receipt]),1);
  assert.deepEqual((await finance.query("select quantity,line_total_minor::int as amount from public.transaction_items where transaction_id=$1",[receipt])).rows,[{quantity:2,amount:1000}]);
  assert.equal((await q(finance,"select public.course_bag_member_paid_rights($1) as value",[member])).remaining,2);
  assert.equal((await q(finance,"select public.course_bag_member_paid_rights($1) as value",[randomUUID()])).remaining,0);
  await assert.rejects(paid(key,3),/Retail request payload changed/);
  const settledCounts=await committed();
  await assert.rejects(paid(randomUUID(),99),/course_bag_reservation_rejected/);
  await assert.rejects(paid(randomUUID(),2,999),/Retail price or availability changed/);
  assert.deepEqual(await committed(),settledCounts);
  assert.equal(await q(finance,"select sum(remaining)::int as value from public.special_activity_prize_inventory where activity_id=$1",[activity]),100);
  assert.equal(settledCounts.grants,0);
  await checkReceipts?.({finance,org,member,location,receipt,requestId:key,bag});
  assert.equal(await paid(key,2),receipt);
  assert.equal(await q(finance,"select count(*)::int as value from public.course_bag_units where transaction_id=$1",[receipt]),2);
  assert.equal(await q(finance,"select release_id as value from public.course_bag_order_snapshots where transaction_id=$1",[receipt]),release);
  const paused=await sale(false,open.revision);
  assert.equal(paused.state,"paused");
  await assert.rejects(paid(randomUUID()),/course_bag_release_unavailable/);
  assert.equal(await paid(key,2),receipt);
  await assert.rejects(draw(second,randomUUID(),randomUUID()),/course_bag_ineligible/);
  const drawKey=randomUUID();
  const [left,right]=await Promise.all([draw(finance,drawKey),draw(second,drawKey)]);
  assert.deepEqual(left,right);
  assert.equal(left.remaining,1);

  const prep=(tx,amount)=>q(finance,"select public.course_bag_prepare_retail_refund($1,$2,'manager','case review',$3) as value",[org,tx,amount]);
  const refund=(tx,amount)=>q(finance,"select public.void_standalone_product_checkout($1,$2,'manager','fixture refund',$3) as value",[org,tx,amount]);
  assert.equal((await prep(receipt,1000)).stage,"review");
  await assert.rejects(refund(receipt,1000),/bag_refund_requires_review/);
  await assert.rejects(draw(finance,randomUUID()),/course_bag_ineligible/);
  const resumed=await sale(true,paused.revision);
  assert.equal(resumed.state,"open");
  await assert.rejects(paid(randomUUID(),1,499));
  const fresh=await paid(randomUUID());
  await assert.rejects(refund(fresh,500),/bag_refund_requires_review/);
  assert.equal((await prep(fresh,500)).stage,"reserved");
  await assert.rejects(draw(finance,randomUUID()),/course_bag_ineligible/);
  assert.equal(await refund(fresh,500),fresh);
  assert.equal(await refund(fresh,500),fresh);
  assert.equal(await q(finance,"select count(*)::int as value from public.course_bag_units where transaction_id=$1 and refunded_at is not null",[fresh]),1);
  assert.equal(await q(finance,"select sum(remaining)::int as value from public.special_activity_prize_inventory where activity_id=$1",[activity]),99);

  const secondAward=await paid(randomUUID());
  await draw(finance,randomUUID());
  const bookingMember=(await booking.query("select id from customers limit 1")).rows[0].id;
  await finance.query("delete from public.member_booking_finance_identity_links"); // This isolated path uses the supported source link.
  await finance.query("insert into public.booking_source_customer_links values($1,$2,$3,'ACTIVE','LINE_VERIFIED_SESSION',null)",[org,member,bookingMember]);
  const price=await q(finance,"select (e->>'coursePrice')::integer as value from public.course_bag_units u join public.course_bag_release_versions r on r.id=$2 cross join lateral jsonb_array_elements(r.prize_pool_snapshot) e where u.transaction_id=$1 and e->>'id'=u.prize_id::text",[secondAward,release]);
  const executeKey=randomUUID();
  const settle=()=>q(finance,"select public.course_bag_settle_finance_package($1,$2,1,$3,$4,$5,'course-a',2,$6,'test-branch',$7) as value",
    [executeKey,secondAward,member,bookingMember,course1,actor,JSON.stringify([{method:"CASH",amount:2*price,id:executeKey}])]);
  const packageSale=await settle();
  assert.equal(packageSale.amount,price*2);
  assert.deepEqual(await settle(),packageSale);
  assert.equal(await q(finance,"select has_function_privilege('authenticated','public.course_bag_set_sale(boolean,uuid,uuid,text)','execute') as value"),false);
  assert.ok(award);
  console.log("PASS isolated PostgreSQL: approved V3 opens, pauses, resumes, issues paid units once, serializes draw replay, keeps paid rights during pause, guards drawn and unused refunds, and settles discounted packages through verified booking source links.");
  await verifyNewRelease?.({
    finance, second, booking, member, course1, course2, actor, activity, bag, paid, draw, sale, status, release,
  });
});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await verifyCourseBagLaunch();

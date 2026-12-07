import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";

const {Client}= (await import(process.env.TEST_PG_DRIVER || "pg")).default;
async function connect(db) {
  const c=new Client({host:"127.0.0.1",port:55432,user:"postgres",database:db});
  await c.connect();
  return c;
}
/** @param {{
 * draft?: string, customer?: string, checkout?: string,
 * beforeSettlement?: (fixture: any) => unknown,
 * afterSettlement?: (fixture: any) => unknown,
 * isolatedCheckout?: (fixture: any) => unknown
 * }} options */
export async function runFirstSettlement({draft=randomUUID(),customer=randomUUID(),checkout=randomUUID(),beforeSettlement,afterSettlement,isolatedCheckout}={}) {
const database="first_settlement_"+randomUUID().replaceAll("-","");
const admin=await connect("postgres");
let booking, retry;
try {
  await admin.query("create database "+database);
  [booking,retry]=await Promise.all([connect(database),connect(database)]);
  for (const file of [
    "tests/booking-checkout-receipt-compat.local-stub.sql",
    "booking/20261115171000_checkout_stored_value_receipt.sql",
    "booking/20261206020000_course_bag_payment_evidence.sql",
    "booking/20261206065000_course_bag_settle_recovery_lookup.sql",
    "booking/20261206066000_course_bag_first_settlement.sql",
  ]) {
    if (file.includes("payment_evidence")) await booking.query("alter table transactions add voided_at timestamptz");
    await booking.query(await readFile(new URL("../supabase/"+file,import.meta.url),"utf8"));
  }
  const [actor,location,lineA,lineB]=Array.from({length:4},randomUUID);
  const org="f59c48df-68d1-4718-822c-f03e21aa5d9d";
  const {rows:[row]}=await booking.query(`insert into checkout_drafts
    (id,organization_id,location_id,customer_id,app_id,subtotal_minor,total_minor,created_by_staff_id)
    values($1,$2,$3,$4,'course-draft',4899,4899,'staff') returning updated_at::text`,[draft,org,location,customer]);
  await booking.query(`insert into checkout_items
    (id,organization_id,checkout_draft_id,app_id,type,reference_id,name_snapshot,unit_price_minor,quantity,line_subtotal_minor,line_total_minor)
    values($1,$3,$4,'a','SERVICE','course-a','A',1800,1,1800,1800),($2,$3,$4,'b','SERVICE','course-b','B',1800,1,1800,1800),
    (gen_random_uuid(),$3,$4,'addon','CUSTOM','booking-addon:demo','Add-on',1299,1,1299,1299)`,[lineA,lineB,org,draft]);
  await booking.query("insert into checkout_payments(organization_id,checkout_draft_id,method,amount_minor) values($1,$2,'CASH',4899)",[org,draft]);
  if(isolatedCheckout){
    await Promise.all([booking,retry].map(c=>c.query("select set_config('tests.uid',$1,false)",[actor])));
    return await isolatedCheckout({booking,retry,actor,draft,customer,revision:row.updated_at,lineA,lineB,org});
  }
  const refused=randomUUID();
  const amounts=JSON.stringify({[lineA]:1440,[lineB]:1240});
  await booking.query("insert into course_bag_booking_settlement_plans values($1,$2,$3,$4,$5,3979,$6,'{}',false,null)",[refused,draft,customer,actor,row.updated_at,amounts]);
  await assert.rejects(booking.query("update checkout_drafts set updated_at=now() where id=$1",[draft]), /payment_in_progress/);
  assert.equal((await booking.query("select course_bag_release_rejected_checkout($1) released",[refused])).rows[0].released,true);
  assert.equal((await booking.query("select course_bag_find_checkout_enrollment($1) id",[draft])).rows[0].id,null);
  await booking.query("insert into course_bag_booking_settlement_plans values($1,$2,$3,$4,$5,3979,$6,'{}',true,null)",[checkout,draft,customer,actor,row.updated_at,JSON.stringify({[lineA]:1440,[lineB]:1240})]);
  await assert.rejects(booking.query("update checkout_drafts set updated_at=now() where id=$1",[draft]), /payment_in_progress/);
  const call="select course_bag_settle_prepared_checkout($1) evidence";
  await assert.rejects(booking.query(call,[checkout]), /forbidden/);
  await Promise.all([booking,retry].map(c=>c.query("select set_config('tests.uid',$1,false)",[actor])));
  await beforeSettlement?.({booking,actor,draft,customer,checkout});
  const [first,second]=await Promise.all([booking.query(call,[checkout]),retry.query(call,[checkout])]);
  const evidence=first.rows[0].evidence;
  assert.equal(evidence.state,"confirmed");
  assert.equal(evidence.amount,3979);
  assert.equal((await booking.query("select course_bag_release_rejected_checkout($1) released",[checkout])).rows[0].released,false);
  assert.deepEqual(second.rows[0].evidence,evidence);
  assert.equal((await booking.query("select count(*)::int as n from transactions")).rows[0].n,1);
  await afterSettlement?.({booking,evidence});
  return evidence;
} finally {
  await booking?.end();
  await retry?.end();
  await admin.query("drop database "+database);
  await admin.end();
}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  await runFirstSettlement();
  console.log("PASS: booking settlement and receipt evidence are atomic; concurrent retry returns the original NT$3,979 receipt");
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
const { Client } = (await import(process.env.TEST_PG_DRIVER || "pg")).default;
const name="test_checkout_"+randomUUID().replaceAll("-","");
async function connect(database){const c=new Client({host:"127.0.0.1",port:55432,user:"postgres",database});await c.connect();return c;}
const admin=await connect("postgres");
let a,b;
try {
  await admin.query("create database "+name);
  [a,b]=await Promise.all([connect(name),connect(name)]);
  await a.query("create table customers(id uuid primary key,organization_id uuid,status text)");
  for(const migration of ["20261205210000_course_bag_supervised_test","20261206030000_course_bag_test_checkout","20261206040000_course_bag_test_checkout_batch","20261206100000_course_bag_test_checkout_request_scope"]) {
    await a.query(await readFile(new URL("../supabase/migrations/"+migration+".sql",import.meta.url),"utf8"));
  }
  const [member,other,course]=Array.from({length:3},randomUUID);
  await a.query("insert into customers values($1,'62bd49b6-a4c3-4da1-b53e-4746923685f1','ACTIVE'),($2,'62bd49b6-a4c3-4da1-b53e-4746923685f1','ACTIVE')",[member,other]);
  const pay=(db,request,award,who=member)=>db.query("select course_bag_test_checkout_pay($1,$2,$3,$4,'fixture course',2000,300,'manager') receipt",
    [request,award,who,course]).then(r=>r.rows[0].receipt);
  for(const [index,price] of [1440,1340,1240,1140].entries()){
    const [award,request]=Array.from({length:2},randomUUID);
    await a.query("insert into course_bag_test_results(id,member_id,prize_id,prize_name) values($1,$2,$3,'fixture prize')",[award,member,index+1]);
    await assert.rejects(pay(a,request,award,other),/course_bag_test_award_unavailable/);
    const first=await pay(a,request,award);
    const replay=await pay(b,request,award);
    assert.deepEqual(first,replay);
    assert.equal(first.discount,2000-price);
    assert.equal(first.total,price+300);
    await assert.rejects(pay(b,randomUUID(),award),/course_bag_test_award_used/);
  }
  const award=randomUUID();
  await a.query("insert into course_bag_test_results(id,member_id,prize_id,prize_name) values($1,$2,4,'fixture prize')",[award,member]);
  const race=await Promise.allSettled([pay(a,randomUUID(),award),pay(b,randomUUID(),award)]);
  assert.equal(race.filter(x=>x.status==="fulfilled").length,1);
  const read=(db,who)=>db.query("select course_bag_test_checkout_read($1) data",[who]).then(r=>r.rows[0].data);
  assert.equal((await read(a,member)).filter(x=>x.redeemedAt).length,5);
  assert.deepEqual(await read(b,other),[]);
  const r=await a.query("select has_function_privilege('authenticated','course_bag_test_checkout_read(uuid)','execute') member_rpc,has_table_privilege('service_role','course_bag_test_checkouts','insert') raw_write,(select sum(remaining) from course_bag_test_pool)::int pool");
  assert.deepEqual(r.rows[0],{member_rpc:false,raw_write:false,pool:100});
  const [awardA,awardB,draft,request,lineA,lineB]=Array.from({length:6},randomUUID);
  const awardC="00000000-0000-4000-8000-000000000001";
  await a.query("insert into course_bag_test_results(id,member_id,prize_id,prize_name) values($1,$2,2,'A'),($3,$2,4,'B'),($4,$2,3,'C')",[awardA,member,awardB,awardC]);
  const lines=[
    {lineId:lineA,courseId:course,name:"A",regular:1800,award:awardA},
    {lineId:lineB,courseId:course,name:"B",regular:2000,award:awardB},
  ];
  const batch=(db,rows=lines,id=request,bookingDraft=draft)=>db.query(
    "select course_bag_test_checkout_pay_batch($1,$2,$3,$4,300,'manager') receipt",
    [id,bookingDraft,member,JSON.stringify(rows)]).then(r=>r.rows[0].receipt);
  await assert.rejects(batch(a,[lines[0],{...lines[1],award:awardA}]),/course_bag_test_checkout_conflict/);
  const results=await Promise.all([batch(a),batch(b)]);
  assert.deepEqual(results[0],results[1]);
  assert.equal(results[0].total,2780);
  assert.equal(results[0].saved,1320);
  await assert.rejects(batch(b,[{...lines[0],regular:1900},lines[1]]),/course_bag_test_checkout_conflict/);
  await assert.rejects(batch(b,lines,randomUUID()),/course_bag_test_award_used/);
  const history=await read(a,member);
  assert.equal(history.filter(row=>row.receiptId===request&&row.total===2780).length,2);
  await assert.rejects(batch(b,[{...lines[0],award:awardC},lines[1]],randomUUID(),randomUUID()),/course_bag_test_award_used/);
  assert.equal((await read(b,member)).find(row=>row.id===awardC).redeemedAt,null);
  const keepOriginal=await batch(a,[{...lines[0],award:awardC},{...lines[1],award:null}],randomUUID(),randomUUID());
  assert.equal(keepOriginal.total,3540);
  assert.deepEqual(await read(b,other),[]);
  const [awardD,awardE,nextRequest]=Array.from({length:3},randomUUID);
  await a.query("insert into course_bag_test_results(id,member_id,prize_id,prize_name) values($1,$2,4,'D'),($3,$2,2,'E')",[awardD,member,awardE]);
  const nextLines=[{...lines[0],award:awardD},{...lines[1],regular:1800,award:awardE}];
  const next=async db=>(await db.query(
    "select course_bag_test_checkout_pay_batch($1,$2,$3,$4,1299,'manager') receipt",
    [nextRequest,draft,member,JSON.stringify(nextLines)],
  )).rows[0].receipt;
  const nextReceipt=await next(a);
  assert.equal(nextReceipt.total,3779);
  assert.deepEqual(await next(b),nextReceipt);
  assert.equal((await read(a,member)).filter(row=>row.receiptId===nextRequest&&row.total===3779).length,2);
  assert.equal((await read(a,member)).filter(row=>row.receiptId===request).length,2);
  console.log("PASS: same draft accepts a new NT$3,779 simulation with unused awards and preserves the prior batch");
  console.log("PASS batch price 2780, shared history, concurrent replay, duplicate selection rejection, all-or-nothing rollback and unselected course original price");
  console.log("PASS four prices, add-on unchanged, foreign-member denied, concurrent single use, replay, isolated history and unchanged test inventory");
} finally {
  await Promise.allSettled([a?.end(),b?.end()]);
  await admin.query("drop database if exists "+name+" with (force)");
  await admin.end();
}

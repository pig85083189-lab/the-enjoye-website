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
  for(const migration of ["20261205210000_course_bag_supervised_test","20261206030000_course_bag_test_checkout"]) {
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
  console.log("PASS four prices, add-on unchanged, foreign-member denied, concurrent single use, replay, isolated history and unchanged test inventory");
} finally {
  await Promise.allSettled([a?.end(),b?.end()]);
  await admin.query("drop database if exists "+name+" with (force)");
  await admin.end();
}

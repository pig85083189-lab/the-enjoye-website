import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const { Client } = (await import(process.env.MEMBER_BROADCAST_TEST_PG_DRIVER || "pg")).default;
const org = randomUUID(), member = randomUUID(), second = randomUUID();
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
  create table public.customers(id uuid primary key,organization_id uuid,full_name text);
  create schema extensions;
  create extension pgcrypto with schema extensions;`);
  for (const file of ["beauty-os/special_activity_designs.sql","beauty-os/special_activity_draws.review.sql","migrations/20261204213000_special_activity_operations.sql","migrations/20261204220000_special_activity_redemption.sql","migrations/20261204223000_special_activity_qualification_versions.sql"]) {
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
  await a.query("insert into customers values($1,$2,'Fixture member')",[member,org]);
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
  console.log("PASS overlapping version saves reject stale writes; previous rule, draw and entitlement retained");
  console.log("PASS actual concurrent PostgreSQL sessions: entitlement replay, accumulation and limits, final-stock contention, sold-out rollback, draw replay, one-time redemption, org scoping, privileges");
} finally {
  if(a) await a.query("rollback").catch(()=>{});
  await Promise.allSettled([a,b,observer].filter(Boolean).map(db=>db.end()));
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
}

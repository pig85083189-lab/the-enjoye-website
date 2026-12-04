import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
const { Client } = (await import(process.env.MEMBER_BROADCAST_TEST_PG_DRIVER || "pg")).default;
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const bookingOrg = "f59c48df-68d1-4718-822c-f03e21aa5d9d";
const name = "care_booking_test_" + randomUUID().replaceAll("-", "");
const open = async database => {
  const client = new Client({host:"127.0.0.1",port:55432,user:"postgres",database});
  await client.connect();
  return client;
};
const admin = await open("postgres");
let a,b;
try {
  await admin.query(`create database ${name}`);
  [a,b] = await Promise.all([open(name),open(name)]);
  await a.query(`
    do $$ begin
      if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
      if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
      if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
    end $$;
    create table organizations(id uuid primary key);
    create table customers(id uuid primary key,organization_id uuid,status text,birthday date);
    create table treatments(id uuid primary key,customer_id uuid,organization_id uuid,status text,completed_at timestamptz,follow_up jsonb);
    create table member_line_customer_links(organization_id uuid,customer_id uuid,line_subject_hash text,verified_at timestamptz);
    create table line_customer_bindings(organization_id text,line_user_id_hash text,status text,unbound_at timestamptz,blocked_at timestamptz,customer_uuid uuid);
    create table line_automation_rules(organization_id text,enabled boolean,automation_type text,automation_id text);
    create table member_booking_finance_identity_links(organization_id uuid,booking_organization_id uuid,booking_customer_id uuid,finance_customer_id uuid,revoked_at timestamptz,verified_at timestamptz);
    create table booking_source_customer_links(organization_id uuid,source_customer_key text,finance_booking_customer_id uuid,evidence_kind text,status text,revoked_at timestamptz);
    create function member_broadcast_pilot_eligible(uuid,text) returns boolean language sql as 'select true';
  `);
  for (const path of [
    "migrations/20261203150000_member_notifications.sql",
    "migrations/20261203151000_member_broadcast_push_subscriptions.sql",
    "migrations/20261203162000_member_broadcast_campaigns.sql",
    "beauty-os/member_care_foundation.sql",
    "migrations/20261204110000_member_care_booking_source.sql",
    "beauty-os/member_care_send_guard.sql",
  ]) {
    // Install the existing queue wrapper without replacing the new guard definition.
    let sql=await readFile(new URL("../supabase/"+path,import.meta.url),"utf8");
    if(path.endsWith("member_care_send_guard.sql")){
      sql=sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.member_broadcast_claim"));
    }
    await a.query(sql);
  }
  await a.query("create unique index member_care_event_stable_key on member_care_events(organization_id,kind,event_key)");
  await a.query("insert into organizations values($1)",[org]);
  const tomorrow = (await a.query("select ((now() at time zone 'Asia/Taipei')::date+1+time '12:00') at time zone 'Asia/Taipei' as t")).rows[0].t;
  const today = (await a.query("select to_char(now() at time zone 'Asia/Taipei','YYYY-MM-DD') as d")).rows[0].d;
  const one = { booking_id:randomUUID(),finance_id:randomUUID(),subject_hash:"a".repeat(64),match_kind:"confirmed" };
  const two = { booking_id:randomUUID(),finance_id:randomUUID(),subject_hash:"b".repeat(64),match_kind:"session" };
  const missing = {finance_id:randomUUID(),subject_hash:"c".repeat(64)};
  for(const x of [one,two,missing]){
    await a.query("insert into customers values($1,$2,'ACTIVE',$3)",[x.finance_id,org,today]);
    await a.query("insert into member_line_customer_links values($1,$2,$3,now())",[org,x.finance_id,x.subject_hash]);
    await a.query("insert into treatments values($1,$2,$3,'COMPLETED',now()-interval '24 hours 30 seconds',jsonb_build_object('suggestedDate',$4::text))",[randomUUID(),x.finance_id,org,today]);
  }
  await a.query("insert into member_booking_finance_identity_links values($1,$2,$3,$4,null,now())",[org,bookingOrg,one.booking_id,one.finance_id]);
  await a.query("insert into booking_source_customer_links values($1,$2,$3,'LINE_VERIFIED_SESSION','ACTIVE',null)",[org,two.booking_id,two.finance_id]);
  await a.query("insert into member_care_rules(organization_id,kind,enabled,title,body,enabled_at,local_time) select $1,x,true,'title','body',now()-interval '3 days',(now() at time zone 'Asia/Taipei')::time - interval '30 seconds' from unnest(array['appointment_reminder','next_care','post_treatment','birthday']) x",[org]);
  const appointment={id:randomUUID(),customer_id:one.booking_id,starts_at:tomorrow};
  let last=0;
  const snapshot=async(data,at) => {
    const time=at??new Date(Math.max(Date.now()-1000,last+1));
    last=Math.max(last,+time);
    return (await a.query("select member_care_replace_booking_snapshot($1,$2,$3) as ok",[org,time,data])).rows[0].ok;
  };
  const payload={line_active:false,mappings:[one,two],appointments:[appointment],treatments:[
    {id:randomUUID(),customer_id:one.booking_id,suggested_date:today},
    {id:randomUUID(),customer_id:two.booking_id,suggested_date:today},
  ]};
  await snapshot(payload,new Date(Date.now()-60000));
  assert.equal((await a.query("select count(*)::int as n from member_care_booking_matches($1)",[org])).rows[0].n,0);
  assert.equal(await snapshot(payload),true);
  assert.equal(await snapshot(null,new Date(last-1)),false);
  await a.query("begin");
  const first=await a.query("select member_care_enqueue($1) as n",[org]);
  const competing=b.query("select member_care_enqueue($1) as n",[org]);
  const wait = async () => {
    for(let i=0;i<30;i++){
      if((await a.query("select wait_event from pg_stat_activity where pid=$1",[b.processID])).rows[0]?.wait_event==="advisory")return true;
      await new Promise(resolve=>setTimeout(resolve,15));
    }
    return false;
  };
  assert.equal(await wait(),true);
  await a.query("commit");
  assert.equal(first.rows[0].n,8);
  assert.equal((await competing).rows[0].n,0);
  const events=(await a.query("select * from member_care_events")).rows;
  const appt=events.find(x=>x.kind==="appointment_reminder"), care=events.find(x=>x.kind==="next_care");
  assert.equal(appt.subject_hash,one.subject_hash);
  assert.equal(care.subject_hash,two.subject_hash);
  assert.equal(care.event_key,payload.treatments[1].id);
  const eligible=async e=>(await a.query("select member_care_send_eligible($1,$2,$3) as ok",[org,e.campaign_id,e.subject_hash])).rows[0].ok;
  assert.equal(await eligible(appt),true);
  assert.equal(await eligible(care),true);
  await snapshot({...payload,line_active:true});
  assert.equal(await eligible(appt),false);
  await snapshot({...payload,appointments:[{...appointment,starts_at:new Date(+tomorrow+86400000)}]});
  assert.equal(await eligible(appt),false);
  await snapshot({...payload,appointments:[]});
  assert.equal(await eligible(appt),false);
  await snapshot({...payload,appointments:[appointment,{...appointment,id:randomUUID(),customer_id:two.booking_id}]});
  assert.equal(await eligible(care),false);
  await snapshot(null);
  assert.equal(await eligible(care),false);
  await snapshot(payload);
  await a.query("update member_booking_finance_identity_links set revoked_at=now()");
  assert.equal(await eligible(appt),false);
  await a.query("update member_booking_finance_identity_links set revoked_at=null");
  await a.query("insert into line_customer_bindings values('org-the-enjoye',$1,'blocked',null,now(),$2)",[two.subject_hash,two.finance_id]);
  assert.equal(await eligible(care),false);
  assert.equal(await eligible(events.find(x=>x.kind==="birthday"&&x.subject_hash===one.subject_hash)),true);
  assert.equal(await eligible(events.find(x=>x.kind==="post_treatment"&&x.subject_hash===one.subject_hash)),true);
  assert.equal(await eligible({campaign_id:randomUUID(),subject_hash:one.subject_hash}),true);
  await a.query("insert into member_broadcast_push_subscriptions(organization_id,line_subject_hash,endpoint,p256dh,auth) values($1,$2,'https://fcm.googleapis.com/care-fixture',$3,$4)",[org,one.subject_hash,"a".repeat(87),"a".repeat(22)]);
  const start=await a.query("select member_broadcast_start($1,$2,false,false,true) as id",[org,appt.campaign_id]);
  assert.equal(start.rows[0].id,appt.campaign_id);
  assert.equal((await a.query("select count(*)::int as n from member_broadcast_inbox where campaign_id=$1",[appt.campaign_id])).rows[0].n,1);
  assert.equal((await a.query("select count(*)::int as n from member_broadcast_claim($1,$2,false,false)",[org,appt.campaign_id])).rows[0].n,1);
  const perms=await a.query("select has_function_privilege('anon','public.member_care_replace_booking_snapshot(uuid,timestamptz,jsonb)','execute') as anon");
  assert.equal(perms.rows[0].anon,false);
  console.log("PASS PostgreSQL care snapshots, real advisory-lock overlap, cancellation, reschedule, verified identity, stale/source failure, next-care suppression, inbox/Web Push queue and regressions");
} finally {
  if(a)await a.query("rollback").catch(()=>{});
  await Promise.allSettled([a,b].filter(Boolean).map(c=>c.end()));
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
}

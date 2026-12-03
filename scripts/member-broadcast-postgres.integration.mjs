import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const { Client } = (await import(process.env.MEMBER_BROADCAST_TEST_PG_DRIVER || "pg")).default;
async function connect(database) {
  const client = new Client({
    host: "127.0.0.1", port: Number(process.env.MEMBER_BROADCAST_TEST_PG_PORT || "55432"),
    user: "postgres", database,
  });
  await client.connect();
  return client;
}

const name = "member_broadcast_test_" + randomUUID().replaceAll("-", "");
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const other = randomUUID();
const a = "a".repeat(64), b = "b".repeat(64);
const admin = await connect("postgres");
let one, two, observer;
try {
  await admin.query(`create database ${name}`);
  [one, two, observer] = await Promise.all([connect(name), connect(name), connect(name)]);
  await one.query(`
    do $$ begin
      if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
      if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
      if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
    end $$;
    create table public.organizations(id uuid primary key);
    create table public.line_customer_bindings(
      organization_id text, line_user_id_hash text, status text, unbound_at timestamptz, blocked_at timestamptz
    );
    grant select on public.line_customer_bindings to service_role;
  `);
  for (const file of [
    "20261203150000_member_notifications.sql",
    "20261203151000_member_broadcast_push_subscriptions.sql",
    "20261203162000_member_broadcast_campaigns.sql",
  ]) {
    await one.query(await readFile(new URL("../supabase/migrations/" + file, import.meta.url), "utf8"));
  }
  await one.query("insert into organizations values($1),($2)", [org,other]);
  const device = async (key, hash, organization = org) =>
    one.query("insert into member_broadcast_push_subscriptions(organization_id,line_subject_hash,endpoint,p256dh,auth) values($1,$2,$3,$4,$5)",
      [organization,hash,"https://fcm.googleapis.com/" + key,"a".repeat(87),"a".repeat(22)]);
  await device("first",a);
  await device("another-organization",b,other);
  await assert.rejects(device("first",b), { code: "23505" });
  const audience = await one.query("select * from member_broadcast_audience($1,$2)", [org,[a,b,a]]);
  assert.deepEqual(new Map(audience.rows.map(row => [row.subject_hash,row.has_device])),new Map([[a,true],[b,false]]));

  const create = (db,id,mode,hashes=[a,b],at=new Date(Date.now()-60000)) => db.query(
    "select member_broadcast_create($1,$2,'manager','title','body',$3,$4,$5) as ok",[id,org,mode,at,hashes]);
  const start = (db,id,schedule=true,pilot=false,organization=org) => db.query(
    "select member_broadcast_start($1,$2,$3,$4,true) as id",[organization,id,schedule,pilot]);
  const claim = (db,id) => db.query("select * from member_broadcast_claim($1,$2,true,false)",[org,id]);
  const finish = (db,id,token,outcome) => db.query(
    "select member_broadcast_finish($1,$2,$3,$4) as ok",[org,id,token,outcome]);
  const cancel = (db,id) => db.query("select member_broadcast_cancel($1,$2) as ok",[org,id]);

  const campaign = randomUUID();
  const creates = await Promise.all([create(one,campaign,"scheduled"),create(two,campaign,"scheduled")]);
  assert.ok(creates.every(r=>r.rows[0].ok));
  assert.equal((await start(one,campaign,false)).rows[0].id,null,"schedule gate");
  assert.equal((await start(one,campaign,true,false,other)).rows[0].id,null,"organization isolation");
  await one.query("begin");
  assert.equal((await start(one,campaign)).rows[0].id,campaign);
  assert.equal((await start(two,campaign)).rows[0].id,null,"live competing claim skips locked campaign");
  const cancellation = cancel(two,campaign);
  let waited = false;
  for (let i = 0; i < 40 && !waited; i++) {
    await delay(15);
    const state = await observer.query("select wait_event_type from pg_stat_activity where pid=$1",[two.processID]);
    waited = state.rows[0]?.wait_event_type === "Lock";
  }
  assert.equal(waited,true);
  await one.query("commit");
  assert.equal((await cancellation).rows[0].ok,false);

  const inbox = await one.query("select line_subject_hash from member_broadcast_inbox where campaign_id=$1 order by line_subject_hash",[campaign]);
  assert.deepEqual(inbox.rows.map(r=>r.line_subject_hash),[a,b]);
  await one.query("begin");
  const job = (await claim(one,campaign)).rows[0];
  assert.ok(job.claim_token);
  assert.equal((await claim(two,campaign)).rowCount,0);
  await one.query("commit");
  assert.equal((await finish(two,job.delivery_id,randomUUID(),"accepted")).rows[0].ok,false);
  assert.equal((await finish(one,job.delivery_id,job.claim_token,"retry")).rows[0].ok,true);
  assert.equal((await claim(two,campaign)).rowCount,0);
  await one.query("update member_broadcast_deliveries set due_at=now()-interval '1 second' where id=$1",[job.delivery_id]);
  const retry = (await claim(two,campaign)).rows[0];
  assert.notEqual(retry.claim_token,job.claim_token);
  await one.query("update member_broadcast_deliveries set due_at=now()-interval '1 second' where id=$1",[job.delivery_id]);
  await one.query("select member_broadcast_settle($1)",[org]);
  assert.equal((await finish(two,retry.delivery_id,retry.claim_token,"accepted")).rows[0].ok,false);
  assert.equal((await claim(one,campaign)).rowCount,0);
  const history = (await one.query("select * from member_broadcast_history($1,0,true)",[org])).rows[0];
  assert.equal(history.status,"completed");
  assert.equal(history.inbox_count,2);
  assert.equal(history.no_device_count,1);
  assert.equal(history.uncertain,"1");
  assert.equal(Object.hasOwn(history,"endpoint"),false);

  const cancelled = randomUUID();
  await create(one,cancelled,"scheduled");
  assert.equal((await cancel(two,cancelled)).rows[0].ok,true);
  assert.equal((await start(one,cancelled)).rows[0].id,null);
  const rolledBack = randomUUID();
  await create(one,rolledBack,"immediate");
  await one.query("begin");
  await start(one,rolledBack);
  await one.query("rollback");
  assert.equal((await one.query("select id from member_broadcast_inbox where campaign_id=$1",[rolledBack])).rowCount,0);
  assert.equal((await start(two,rolledBack)).rows[0].id,rolledBack);

  const permissions = (await one.query(`
    select relrowsecurity as rls, has_table_privilege('anon',oid,'select') as anon,
      has_table_privilege('authenticated',oid,'select') as authenticated_read
    from pg_class where relnamespace='public'::regnamespace and relname like 'member_broadcast_%' and relkind='r'
  `)).rows;
  assert.equal(permissions.length,5);
  assert.ok(permissions.every(p=>p.rls&&!p.anon&&!p.authenticated_read));
  assert.equal((await one.query("select has_function_privilege('authenticated','public.member_broadcast_claim(uuid,uuid,boolean,boolean)','execute') as allowed")).rows[0].allowed,false);
  console.log("PASS real PostgreSQL: RLS/grants, cross-organization isolation, subscriptions, duplicate activity and inbox writes, simultaneous campaign and delivery claims, cancel race, retry backoff, stale leases, rollback and history");
} finally {
  if (one) await one.query("rollback").catch(()=>{});
  await Promise.allSettled([one,two,observer].filter(Boolean).map(client=>client.end()));
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
}

import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

const socket = process.env.CONSULTATION_TEST_PG_PORT ?? "55432";
const { Client } = (await import(process.env.CONSULTATION_TEST_PG_DRIVER ?? "pg")).default;
const dbName = "consultation_test_" + randomUUID().replaceAll("-", "");
const connect = async database => {
  const client = new Client({ host: "127.0.0.1", port: Number(socket), user: "postgres", database });
  await client.connect();
  return client;
};
const server = await connect("postgres");
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
let one, two, observer;
try {
  await server.query(`create database ${dbName}`);
  [one, two, observer] = await Promise.all([connect(dbName), connect(dbName), connect(dbName)]);
  await one.query(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
    end $$;
    create table live_consultation_conversations (
      id uuid primary key, organization_id uuid not null, line_subject_hash text not null,
      member_read_at timestamptz, member_presence_at timestamptz,
      unique (id, organization_id), unique(organization_id,line_subject_hash)
    );
    create table live_consultation_messages (
      id uuid primary key default gen_random_uuid(), conversation_id uuid not null,
      organization_id uuid not null, sender_kind text not null, client_message_id uuid not null,
      created_at timestamptz not null default now()-interval '2 minutes',
      foreign key (conversation_id,organization_id) references live_consultation_conversations (id,organization_id),
      unique(conversation_id,sender_kind,client_message_id)
    );
    create table live_consultation_notifications (
      id uuid primary key default gen_random_uuid(), message_id uuid not null references live_consultation_messages,
      channel text not null, created_at timestamptz not null default now()-interval '2 minutes',
      status text not null check(status in ('pending','sent','failed','skipped')),
      sent_at timestamptz, claimed_at timestamptz, claim_token uuid, external_reference text,
      unique(message_id,channel)
    );
    create table line_member_profiles (line_subject_hash text primary key, display_name text);
    create function live_consultation_enqueue_line() returns trigger language plpgsql as $$
    begin
      if new.sender_kind='staff' then
        insert into live_consultation_notifications(message_id,channel,status) values(new.id,'line','pending')
        on conflict(message_id,channel) do nothing;
      end if;
      return new;
    end $$;
    create trigger consultation_enqueue after insert on live_consultation_messages
      for each row execute function live_consultation_enqueue_line();
  `);
  await one.query(await readFile(new URL("../supabase/migrations/20261202161000_live_consultation_notification_lifecycle.sql", import.meta.url), "utf8"));
  const conversation = async label => {
    const id = randomUUID();
    const hash = createHash("sha256").update(randomUUID()).digest("hex");
    await one.query("insert into live_consultation_conversations (id,organization_id,line_subject_hash) values($1,$2,$3)", [id,org,hash]);
    await one.query("insert into line_member_profiles values($1,$2)", [hash,label]);
    return id;
  };
  const a = await conversation("會員甲");
  const b = await conversation("會員乙");
  const retryId = randomUUID();
  const send = (db, id, token, kind = "staff") => db.query(
    "insert into live_consultation_messages (conversation_id,organization_id,sender_kind,client_message_id) values ($1,$2,$3,$4) on conflict do nothing returning id",
    [id,org,kind,token],
  );
  const parallel = await Promise.all([send(one,a,retryId),send(two,a,retryId),send(observer,b,retryId)]);
  assert.equal(parallel[0].rowCount + parallel[1].rowCount, 1);
  assert.equal(parallel[2].rowCount, 1);
  const aMessage = (parallel[0].rows[0] ?? parallel[1].rows[0]).id;
  const bMessage = parallel[2].rows[0].id;
  const claim = (db,id) => db.query("select * from live_consultation_line_claim_v2($1)", [id]);
  const finish = (db,id,lease,outcome,reason=null,reference=null) => db.query(
    "select live_consultation_line_finish_v2($1,$2,$3,$4,$5) as finished", [id,lease,outcome,reason,reference],
  );
  await one.query("begin");
  const original = (await claim(one,aMessage)).rows[0];
  assert.ok(original.retry);
  const competing = claim(two,aMessage);
  let waited = false;
  for (let attempt = 0; attempt < 30 && !waited; attempt++) {
    await wait(20);
    const state = await observer.query("select wait_event from pg_stat_activity where pid=$1", [two.processID]);
    waited = state.rows[0]?.wait_event === "advisory";
  }
  assert.equal(waited, true, "second PostgreSQL connection must wait on the live advisory lock");
  const independent = (await claim(observer,bMessage)).rows[0];
  assert.ok(independent.retry, "another member's claim is independent");
  await one.query("commit");
  assert.equal((await competing).rowCount, 0);
  const merged = (await send(one,a,randomUUID())).rows[0].id;
  await one.query("update live_consultation_notifications set claimed_at=now()-interval '3 minutes' where message_id=$1", [aMessage]);
  const recovered = (await claim(two,aMessage)).rows[0];
  assert.equal(recovered.retry, original.retry);
  assert.notEqual(recovered.lease, original.lease);
  assert.equal((await finish(one,aMessage,original.lease,"sent")).rows[0].finished, false);
  assert.equal((await finish(two,aMessage,recovered.lease,"sent",null,"original-line-reference")).rows[0].finished, true);
  assert.equal((await one.query("select status from live_consultation_notifications where message_id=$1", [merged])).rows[0].status, "skipped");
  assert.equal((await claim(one,(await send(one,a,randomUUID())).rows[0].id)).rowCount,0,"five-minute cooldown");
  assert.equal((await finish(observer,bMessage,independent.lease,"uncertain","network_timeout")).rows[0].finished,true);
  assert.equal((await claim(one,bMessage)).rowCount,0,"backoff");
  await one.query("update live_consultation_notifications set next_attempt_at=now()-interval '1 second' where message_id=$1",[bMessage]);
  const retry = (await claim(two,bMessage)).rows[0];
  assert.equal(retry.retry, independent.retry);
  await finish(two,bMessage,retry.lease,"retry","rate_limited");
  assert.equal((await one.query("select status from live_consultation_notifications where message_id=$1",[bMessage])).rows[0].status,"uncertain");
  const safe = (await one.query("select live_consultation_line_requeue_v2($1) as ok",[bMessage])).rows[0];
  assert.equal(safe.ok,false);
  const c = await conversation("會員丙");
  const rateLimited = (await send(one,c,randomUUID())).rows[0].id;
  await one.query("update live_consultation_notifications set attempt_count=3 where message_id=$1",[rateLimited]);
  const fourth = (await claim(one,rateLimited)).rows[0];
  await finish(one,rateLimited,fourth.lease,"retry","rate_limited");
  assert.equal((await one.query("select live_consultation_line_requeue_v2($1) as ok",[rateLimited])).rows[0].ok,true);
  assert.equal((await one.query("select live_consultation_line_requeue_v2($1) as ok",[rateLimited])).rows[0].ok,false);
  const fifth = (await claim(two,rateLimited)).rows[0];
  assert.equal(fifth.retry,fourth.retry);
  await finish(two,rateLimited,fifth.lease,"retry","rate_limited");
  assert.equal((await claim(one,rateLimited)).rowCount,0);
  const d = await conversation("會員丁");
  const expired = (await send(one,d,randomUUID())).rows[0].id;
  await one.query("update live_consultation_messages set created_at=now()-interval '25 hours' where id=$1",[expired]);
  assert.equal((await claim(one,expired)).rowCount,0);
  assert.equal((await one.query("select status from live_consultation_notifications where message_id=$1",[expired])).rows[0].status,"expired");
  const permission = await one.query("select has_function_privilege('authenticated','public.live_consultation_line_claim_v2(uuid)','execute') as allowed");
  assert.equal(permission.rows[0].allowed,false);
  const filtered = await one.query("select * from live_consultation_line_history(now()-interval '1 day',now(),'sent','會員甲',0,null)");
  assert.equal(filtered.rowCount,1);
  assert.equal(filtered.rows[0].id,aMessage);
  assert.equal(Object.hasOwn(filtered.rows[0],"retry_key"),false);
  console.log("PASS actual overlapping PostgreSQL transactions, duplicate writes, cross-member lock isolation, retry fencing, merge, cooldown, unknown-result handling and history filters");
} finally {
  await Promise.allSettled([one,two,observer].filter(Boolean).map(db => db.end()));
  await server.query(`drop database if exists ${dbName} with (force)`);
  await server.end();
}

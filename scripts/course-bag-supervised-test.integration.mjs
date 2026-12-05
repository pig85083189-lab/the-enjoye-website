import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
const {Client}=(await import(process.env.TEST_PG_DRIVER || "pg")).default;
const name="course_test_"+randomUUID().replaceAll("-","");
const connect=async database=>{const c=new Client({host:"127.0.0.1",port:55432,user:"postgres",database});await c.connect();return c;};
const admin=await connect("postgres");
let a,b;
try{
 await admin.query("create database "+name);
 [a,b]=await Promise.all([connect(name),connect(name)]);
 await a.query("create table customers(id uuid primary key,organization_id uuid,status text); create table formal_inventory(stock integer); insert into formal_inventory values (100)");
 const migration=process.env.COURSE_TEST_MIGRATION || new URL("../supabase/migrations/20261205210000_course_bag_supervised_test.sql",import.meta.url);
 await a.query(await readFile(migration,"utf8"));
 const m=randomUUID(),other=randomUUID(),notSelected=randomUUID(),grant=randomUUID(),key=randomUUID();
 await a.query("insert into customers select x,'62bd49b6-a4c3-4da1-b53e-4746923685f1','ACTIVE' from unnest($1::uuid[]) x",[[m,other,notSelected]]);
 const draw=(db,member,id)=>db.query("select course_bag_test_member_action($1,$2) result",[member,id]).then(r=>r.rows[0].result);
 const issue=(member,id)=>a.query("select course_bag_test_manage_grant($1,$2,1,'supervisor')",[member,id]);
 assert.equal(await draw(a,notSelected,key),null);
 assert.equal(await draw(a,m,null),null);
 await issue(m,grant);await issue(m,grant);await issue(other,randomUUID());
 await assert.rejects(issue(other,grant),/test_grant_conflict/);
 assert.equal((await draw(a,m,null)).remaining,1);
 await a.query("update course_bag_test_pool set remaining=case when id=1 then 1 else 0 end");
 await a.query("begin");
 const won=await draw(a,m,key);
 const p=draw(b,other,randomUUID()).then(result=>result,error=>error);
 let blocked=false;
 for(let i=0;i<50;i++){
   const wait=await a.query("select wait_event_type from pg_stat_activity where pid=$1",[b.processID]);
   if(wait.rows[0]?.wait_event_type==="Lock"){blocked=true;break;}
   await sleep(20);
 }
 assert.equal(blocked,true);
 await a.query("commit");
 assert.match((await p).message,/test_sold_out/);
 assert.equal((await draw(b,other,null)).remaining,1);
 assert.deepEqual(await draw(b,m,key),won);
 assert.equal(won.remaining,0);
 assert.equal(won.records.length,1);
 assert.match(won.prize,/測試/);
 await assert.rejects(draw(b,other,key),/test_request_conflict/);
 await assert.rejects(draw(b,m,randomUUID()),/test_no_remaining/);
 const grants=await a.query("select has_function_privilege('authenticated','course_bag_test_member_action(uuid,uuid)','execute') user_call,has_function_privilege('anon','course_bag_test_manage_grant(uuid,uuid,integer,text)','execute') anon_grant,has_table_privilege('service_role','course_bag_test_results','insert') direct_insert");
 assert.deepEqual(grants.rows[0],{user_call:false,anon_grant:false,direct_insert:false});
 await a.query("set role service_role");
 assert.equal((await draw(a,m,null)).remaining,0);
 await a.query("reset role");
 assert.equal((await a.query("select stock from formal_inventory")).rows[0].stock,100);
 console.log("PASS designation, grant replay, real cross-session last-prize lock, losing balance, draw replay, tenant result isolation, service-only RPC and separate stock");
}finally{
 await a?.query("rollback").catch(()=>{});
 await Promise.allSettled([a?.end(),b?.end()]);
 await admin.query("drop database if exists "+name+" with (force)");
 await admin.end();
}

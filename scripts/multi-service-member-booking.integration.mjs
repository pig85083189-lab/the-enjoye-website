import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const { Client } = (await import(process.env.TEST_PG_DRIVER || 'pg')).default;
const database = 'multi_booking_' + randomUUID().replaceAll('-', '');
async function connect(db){const c=new Client({host:'127.0.0.1',port:55432,user:'postgres',database:db});await c.connect();return c;}
(async()=>{const admin=await connect('postgres'); let a,b;
try{
for(const role of ['anon','authenticated','service_role']) await admin.query('do $$ begin create role '+role+'; exception when duplicate_object then null; end $$');
await admin.query('create database '+database);
a=await connect(database); b=await connect(database);
await a.query(readFileSync(new URL('../supabase/tests/multi-service-member-booking.fixture.sql', import.meta.url),'utf8'));
await a.query(readFileSync(new URL('../supabase/booking/20261206050000_multi_service_member_booking.sql', import.meta.url),'utf8'));
const [org,loc,customer,other,main1,main2,addon,membership]=Array.from({length:8},randomUUID);
await a.query("insert into organizations(id,app_id) values($1,'org')",[org]);
await a.query("insert into locations(id,organization_id,is_active,app_id) values($1,$2,true,'loc')",[loc,org]);
await a.query("insert into customers(id,organization_id,status,full_name) values($1,$3,'ACTIVE','Customer'),($2,$3,'ACTIVE','Other')",[customer,other,org]);
await a.query("insert into services(id,organization_id,name,is_active,duration_minutes,price_minor,currency) values($1,$3,'Main A',true,60,180000,'TWD'),($2,$3,'Main B',true,45,200000,'TWD')",[main1,main2,org]);
await a.query("insert into booking_staff_service_qualifications(organization_id,location_id,staff_id,service_id) values($3,'loc','staff',$1),($3,'loc','staff',$2)",[main1,main2,org]);
await a.query("insert into staff_auth_memberships(id,organization_id,user_id,role,is_active,display_name) values($1,'org','staff','STAFF',true,'Staff')",[membership]);
await a.query("insert into staff_auth_membership_locations(membership_id,location_id) values($1,'loc')",[membership]);
await a.query("insert into booking_staff_working_hours(organization_id,location_id,staff_id,day_of_week,is_working,start_time,end_time) select 'org','loc','staff',d,true,'08:00','20:00' from generate_series(0,6) as d");
await a.query("insert into booking_addons(id,organization_id,name,price_twd,duration_minutes,is_active,online_enabled,all_services) values($1,$2,'Add-on',300,15,true,true,false)",[addon,org]);
await a.query("insert into booking_addon_services(organization_id,addon_id,service_id) values($1,$2,$3)",[org,addon,main2]);
await a.query("insert into booking_addon_staff(organization_id,addon_id,location_id,staff_id) values($1,$2,'loc','staff')",[org,addon]);
const date=(await a.query("select ((now() at time zone 'Asia/Taipei')::date+1)::text d")).rows[0].d;
const args=[org,customer,loc,[main1,main2],'staff',date+'T09:00:00+08:00',randomUUID(),'a'.repeat(64),[addon]];
const call='select member_booking_submit_services_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) id';
await a.query('begin');
const booked=(await a.query(call,args)).rows[0].id;
const conflict=[org,other,loc,[main1],'staff',date+'T10:30:00+08:00',randomUUID(),'b'.repeat(64),[]];
const second=b.query(call,conflict).then(()=>null,e=>e);
let waiting=false;
for(let i=0;i<100;i++){
  const state=await a.query('select wait_event_type from pg_stat_activity where pid=$1',[b.processID]);
  if(state.rows[0]?.wait_event_type==='Lock'){waiting=true;break;}
  await new Promise(resolve=>setTimeout(resolve,10));
}
assert.equal(waiting,true,'second connection must wait on the first transaction');
await a.query('commit');
assert.equal((await second)?.message,'STAFF_TIME_CONFLICT');
assert.equal((await a.query(call,args)).rows[0].id,booked);
const details=await a.query('select service_id,price_minor from booking_appointment_services where appointment_id=$1 order by position',[booked]);
assert.deepEqual(details.rows.map(r=>[r.service_id,r.price_minor]),[[main1,'180000'],[main2,'200000']]);
assert.equal((await a.query('select duration_minutes from appointments where id=$1',[booked])).rows[0].duration_minutes,120);
console.log('PASS: two connection overlap, idempotent retry, service snapshots, add-on and full duration');
await a.query(readFileSync(new URL('../supabase/booking/20261206052000_staff_multi_service_create.sql', import.meta.url),'utf8'));
const staffCall = 'select staff_booking_submit_services_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) id';
const staffArgs = [org, customer, loc, [main1, main2], 'staff', date+'T12:00:00+08:00',
  randomUUID(), 'c'.repeat(64), [addon], 'staff', 'Customer note', 'Internal note'];
const canExecute = await a.query("select has_function_privilege('authenticated', 'staff_booking_submit_services_v1(uuid,uuid,uuid,uuid[],text,timestamptz,uuid,text,uuid[],text,text,text)', 'EXECUTE') allowed");
assert.equal(canExecute.rows[0].allowed, false);
const unauthorized = [...staffArgs];
unauthorized[9] = 'outsider';
await assert.rejects(a.query(staffCall, unauthorized), { code: '42501' });
const staffBooking = (await a.query(staffCall, staffArgs)).rows[0].id;
assert.equal((await a.query(staffCall, staffArgs)).rows[0].id, staffBooking);
const { rows: [saved] } = await a.query('select duration_minutes,customer_note,internal_note,created_by from appointments where id=$1', [staffBooking]);
assert.deepEqual(saved, {duration_minutes:120, customer_note:'Customer note', internal_note:'Internal note', created_by:'staff'});
assert.equal((await a.query('select count(*)::int n from booking_appointment_services where appointment_id=$1', [staffBooking])).rows[0].n, 2);
assert.equal((await a.query('select count(*)::int n from booking_appointment_addons where appointment_id=$1', [staffBooking])).rows[0].n, 1);
console.log('PASS: staff authorization, idempotency, notes, two courses, and one add-on');

await a.query(`
  alter table booking_appointment_addons add unique (appointment_id, addon_id);
  create table booking_service_adjustment_history (
    appointment_id uuid, organization_id uuid, actor_staff_id text, request_id uuid,
    before_snapshot jsonb, after_snapshot jsonb, reason text,
    primary key (appointment_id, request_id)
  );
  create table checkout_drafts (id uuid, appointment_id uuid, organization_id uuid, created_at timestamptz);
  create table treatments (id uuid, appointment_id uuid, organization_id uuid);
  update appointments set updated_at=clock_timestamp() where updated_at is null;
`);
await a.query(readFileSync(new URL('../supabase/booking/20261206053000_staff_multi_service_adjustment.sql', import.meta.url),'utf8'));
const adjustment = 'select booking_adjust_multi_services_v1($1,$2,$3,$4,$5,$6,$7,$8) data';
const version = (await a.query('select updated_at::text from appointments where id=$1', [staffBooking])).rows[0].updated_at;
const edit = [org, staffBooking, 'staff', version, randomUUID(), [main2], [addon], 'Remove the first course'];
const { rows: [{ data: edited }] } = await a.query(adjustment, edit);
assert.equal(edited.duration_minutes, 60);
assert.deepEqual(edited.service_ids, [main2]);
assert.equal((await a.query(adjustment, edit)).rows[0].data.updated_at, edited.updated_at);
await assert.rejects(a.query(adjustment, [org, staffBooking, 'staff', version, randomUUID(), [main1], [], 'stale']), /STALE_OR_LOCKED/);
const resultingServices = await a.query('select service_id,price_minor from booking_appointment_services where appointment_id=$1', [staffBooking]);
assert.deepEqual(resultingServices.rows, [{ service_id: main2, price_minor: '200000' }]);
await a.query('insert into checkout_drafts values($1,$2,$3,now())',[randomUUID(),staffBooking,org]);
await assert.rejects(a.query(adjustment,[org,staffBooking,'staff',edited.updated_at,randomUUID(),[main2],[],'checkout locked']), /CHECKOUT_ALREADY_OPEN/);
console.log('PASS: atomic staff service adjustment, retained price snapshot, recalculated duration, stale-write and checkout guards');
}finally{await a?.end();await b?.end();await admin.query('drop database if exists '+database);await admin.end();}})().catch(e=>{console.error(e);process.exitCode=1;});

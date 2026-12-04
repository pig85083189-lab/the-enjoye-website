import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const { Client } = (await import(process.env.MEMBER_BROADCAST_TEST_PG_DRIVER || "pg")).default;
const database = "retail_test_" + randomUUID().replaceAll("-", "");
async function connect(name) {
  const connection = new Client({host:"127.0.0.1", port:55432, user:"postgres", database:name});
  await connection.connect();
  return connection;
}
const admin = await connect("postgres");
let a, b;
const [org, other, branch, member, tracked, untracked, first, second] = Array.from({length:8}, randomUUID);
try {
  await admin.query("create database " + database);
  [a,b] = await Promise.all([connect(database),connect(database)]);
  await a.query(`
    do $$ begin
      if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
      if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
      if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
    end $$;
    create type public.inventory_movement_type as enum ('RECEIVE','SALE','ADJUSTMENT','REVERSAL');
    create type public.payment_method as enum ('CASH','CARD','TRANSFER','OTHER');
    create table public.organizations(id uuid primary key);
    create table public.locations(id uuid primary key,organization_id uuid,is_active boolean);
    create table public.customers(id uuid primary key,organization_id uuid,status text);
    create table public.products(id uuid primary key,organization_id uuid,name text,price_minor bigint,currency text,is_active boolean);
    create table public.transactions(id uuid primary key default gen_random_uuid(),organization_id uuid,location_id uuid,
      customer_id uuid,app_id text,transaction_number text,status text,subtotal_minor bigint,discount_total_minor bigint,
      total_minor bigint,currency text,created_by_staff_id text,completed_at timestamptz,voided_at timestamptz,voided_by text,void_reason text);
    create table public.transaction_items(id uuid primary key default gen_random_uuid(),organization_id uuid,transaction_id uuid,
      type text,reference_id text,name_snapshot text,unit_price_minor bigint,quantity integer,line_subtotal_minor bigint,
      discount_amount_minor bigint,line_total_minor bigint,sort_order integer);
    create table public.transaction_payments(organization_id uuid,transaction_id uuid,method public.payment_method,
      amount_minor bigint,paid_at timestamptz);
    create table public.inventory_movements(id uuid primary key default gen_random_uuid(),organization_id uuid,location_id uuid,
      product_id uuid,type public.inventory_movement_type,quantity_delta integer,reason text,note text,transaction_id uuid,
      transaction_item_id uuid,reverses_movement_id uuid,effect_key text,created_by_staff_id text);
    create unique index on public.inventory_movements(organization_id,effect_key) where effect_key is not null;
    create function public.next_transaction_number(uuid,timestamptz) returns text language sql as 'select gen_random_uuid()::text';
  `);
  for (const name of ["20261205001000_product_inventory_policy", "20261205002000_product_receipt_inventory",
    "20261205003000_product_standalone_settlement"]) {
    await a.query(await readFile(new URL("../supabase/migrations/" + name + ".sql", import.meta.url), "utf8"));
  }
  await a.query("insert into organizations values ($1),($2)",[org,other]);
  await a.query("insert into locations values ($1,$2,true)",[branch,org]);
  await a.query("insert into customers values ($1,$2,'ACTIVE')",[member,org]);
  await a.query("insert into products values ($1,$3,'物品',500,'TWD',true,true),($2,$3,'活動',500,'TWD',true,false)",[tracked,untracked,org]);
  await a.query("select record_product_stock($1,$2,$3,'manager','receive',1,'fixture','fixture-restock-0001')",[org,branch,tracked]);
  const settle = (db, request, product=tracked, amount=500, tenant=org) =>
    db.query("select settle_standalone_product_checkout($1,$2,$3,'staff',$4,$5,'CASH',$6) id",
      [tenant,branch,member,request,JSON.stringify([{productId:product,quantity:1}]),amount]);
  const voidReceipt = (db,id,amount) =>
    db.query("select void_standalone_product_checkout($1,$2,'manager','refund verified',$3)",[org,id,amount]);
  const stock = async () => Number((await a.query("select sum(quantity_delta) balance from inventory_movements where product_id=$1",[tracked])).rows[0].balance);

  await a.query("begin");
  const receipt = (await settle(a,first)).rows[0].id;
  const contender = settle(b,second).then(result => ({result}),error => ({error}));
  await delay(125);
  const wait = await a.query("select exists(select from pg_stat_activity where wait_event_type='Lock' and query like '%settle_standalone_product_checkout%') waiting");
  assert.equal(wait.rows[0].waiting,true);
  await a.query("commit");
  assert.equal((await contender).error?.code,"23514");
  assert.equal(await stock(),0);
  assert.equal((await settle(b,first)).rows[0].id,receipt);
  await assert.rejects(settle(b,first,tracked,499), {code:"23505"});
  await assert.rejects(settle(b,randomUUID(),untracked,500,other), {code:"23514"});
  assert.equal(Number((await a.query("select count(*) n from transactions")).rows[0].n),1);

  await assert.rejects(voidReceipt(a,receipt,499), {code:"23514"});
  await a.query("update products set tracks_inventory=false where id=$1",[tracked]);
  await Promise.all([voidReceipt(a,receipt,500),voidReceipt(b,receipt,500)]);
  assert.equal(await stock(),1);
  assert.equal(Number((await a.query("select count(*) n from inventory_movements where type='REVERSAL'")).rows[0].n),1);

  await settle(a,randomUUID(),untracked);
  assert.equal(Number((await a.query("select count(*) n from inventory_movements where product_id=$1",[untracked])).rows[0].n),0);
  await a.query("update products set tracks_inventory=true where id=$1",[tracked]);
  await a.query(await readFile(new URL("../supabase/migrations/20261205004000_product_standalone_release_guard.sql", import.meta.url), "utf8"));
  await a.query("begin");
  const mixed = (await a.query("insert into transactions(organization_id,location_id,status,currency,created_by_staff_id) values ($1,$2,'COMPLETED','TWD','staff') returning id",[org,branch])).rows[0].id;
  await assert.rejects(a.query("insert into transaction_items(organization_id,transaction_id,type,reference_id,quantity,unit_price_minor) values ($1,$2,'SERVICE','service',1,1000),($1,$2,'PACKAGE_PURCHASE','package',1,2000),($1,$2,'PRODUCT',$3,1,500)",[org,mixed,tracked]), {code:"23514"});
  await a.query("rollback");
  assert.equal(await stock(),1);
  assert.equal(Number((await a.query("select count(*) n from transactions where id=$1",[mixed])).rows[0].n),0);
  const final = (await settle(a,randomUUID())).rows[0].id;
  assert.equal(await stock(),0);
  const history = await a.query(`select t.status,i.reference_id,i.name_snapshot from transactions t
    join transaction_items i on i.transaction_id=t.id and i.organization_id=t.organization_id
    where t.organization_id=$1 and t.customer_id=$2 and t.id=$3 and i.type='PRODUCT'`, [org,member,final]);
  assert.deepEqual(history.rows,[{status:"COMPLETED",reference_id:tracked,name_snapshot:"物品"}]);
  await voidReceipt(a,final,500);
  assert.equal(await stock(),1);
  console.log("PASS isolated PostgreSQL: member history, standalone stock, competing connections, rollback, replay, whole refund and rejection of mixed checkout.");

} finally {
  await Promise.allSettled([a?.end(),b?.end()]);
  await admin.query("drop database if exists " + database + " with (force)");
  await admin.end();
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { withFinancePackageFixture } from "./course-bag-finance-package-fixture.mjs";

const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const q = async (db, sql, args = []) => (await db.query(sql, args)).rows[0]?.result;
export async function prepareWalletPurchaseFixture(finance, member, course1) {
  for (const file of [
    "migrations/20261115140000_customer_wallet_identity.sql",
    "beauty-os/stored_value_checkout_atomic.sql",
    "migrations/20261208213000_package_component_entitlements.sql",
    "migrations/20261208215000_package_wallet_purchase.sql",
  ]) await finance.query(await readFile("supabase/" + file, "utf8"));

  const wallet = await q(finance, "insert into stored_value_accounts(organization_id,customer_id) values($1,$2) returning id result", [org,member]);
  await finance.query(`insert into stored_value_ledger_entries
    (organization_id,account_id,customer_id,type,amount_delta_minor,effect_key,created_by_staff_id)
    values($1,$2,$3,'TOP_UP',2500,'wallet-purchase-fixture','staff-fixture')`, [org,wallet,member]);
  const addon = randomUUID();
  const components = [{ kind:"SERVICE", id:course1, reference:"course-a", name:"主課程", units:2 },
    { kind:"CUSTOM", id:addon, reference:"booking-addon:"+addon, name:"加購", units:3 }];
  const plan = await q(finance, `insert into package_definitions
    (organization_id,app_id,name,included_services,session_count,price_minor,component_plan)
    values($1,'wallet-package','Wallet plan',$2,2,1000,$3) returning id result`,
    [org,JSON.stringify([{serviceId:course1,sessionsPerRedemption:1}]),JSON.stringify(components)]);
  return { wallet, plan, components };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await withFinancePackageFixture(async ({ finance, second, member, actor, course1 }) => {
  const { wallet, plan, components } = await prepareWalletPurchaseFixture(finance, member, course1);
  const prepare = (id) => q(finance, "select finance_package_checkout_bridge('OPEN',$1,$2,'fixture-member','test-branch','wallet-package')->'draft' result", [actor,id]);
  const settle = (db, draft, payments, operator=actor) => q(db, `select finance_package_wallet_purchase_bridge(
    'WALLET_SETTLE',$1,$2,null,null,null,$3,$4,$5) result`,
    [operator,draft.id,draft.updatedAt,JSON.stringify(payments),plan]);
  const balance = () => q(finance, "select sum(amount_delta_minor)::int result from stored_value_ledger_entries where account_id=$1", [wallet]);
  const countSale = () => q(finance, "select count(*)::int result from customer_packages where package_definition_id=$1", [plan]);
  const full = [{ method:"STORED_VALUE", amount:1000 }];
  const mixed = [{ method:"STORED_VALUE", amount:500 },{ method:"CASH", amount:500 }];
  const first = await prepare("wallet-full");
  await assert.rejects(settle(finance,first,full,randomUUID()),/finance actor not authorized/);
  const [result,replay] = await Promise.all([settle(finance,first,full),settle(second,first,full)]);
  assert.ok(result.customerPackageDbId);
  assert.equal(result.customerPackageDbId,replay.customerPackageDbId);
  assert.equal(result.transaction.id,replay.transaction.id);
  await assert.rejects(settle(finance,first,mixed),/package_wallet_replay_conflict/);
  assert.equal(await balance(),1500);
  assert.equal(await countSale(),1);
  await assert.rejects(finance.query(`update transactions
    set status='VOIDED', voided_at=now(), voided_by='staff-fixture', void_reason='Unsafe direct void'
    where id=(select purchase_transaction_id from customer_packages where id=$1)`,[result.customerPackageDbId]),
    /package_wallet_purchase_requires_finance_refund/);
  assert.equal(await balance(),1500);
  const history = await finance.query("select kind,remaining from package_component_history($1,$2) where package_id=$3 order by kind",
    [org,member,result.customerPackageDbId]);
  assert.deepEqual(history.rows.map(row=>[row.kind,Number(row.remaining)]),[["CUSTOM",3],["SERVICE",2]]);
  const secondDraft = await prepare("wallet-mixed");
  const mixedResult = await settle(finance,secondDraft,mixed);
  assert.equal(await balance(),1000);
  assert.deepEqual(mixedResult.transaction.payments.map(row=>row.method).sort(),["CASH","STORED_VALUE"]);

  const stale = await prepare("wallet-stale");
  await finance.query("update package_definitions set component_plan=$2 where id=$1",
    [plan,JSON.stringify([components[0],{...components[1],units:4}])]);
  await assert.rejects(settle(finance,stale,full),/package_component_offer_changed/);
  assert.equal(await balance(),1000);
  assert.equal(await countSale(),2);
  await finance.query("update package_definitions set component_plan=$2 where id=$1", [plan,JSON.stringify(components)]);
  const a = await prepare("wallet-race-a");
  const b = await prepare("wallet-race-b");
  const race = await Promise.allSettled([settle(finance,a,full),settle(second,b,full)]);
  assert.equal(race.filter(row=>row.status==="fulfilled").length,1);
  assert.match(race.find(row=>row.status==="rejected").reason.message,/儲值金餘額不足/);
  assert.equal(await balance(),0);
  assert.equal(await countSale(),3);
  await assert.rejects(settle(finance,await prepare("wallet-insufficient"),full),/儲值金餘額不足/);
  assert.equal(await q(finance,"select count(*)::int result from stored_value_ledger_entries where account_id=$1 and type='PAYMENT'",[wallet]),3);
  assert.equal(await q(finance,`select has_function_privilege('authenticated',
    'public.finance_package_wallet_purchase_bridge(text,uuid,text,text,text,text,timestamptz,jsonb,uuid)','execute') result`),false);
  console.log("PASS: atomic full and mixed package purchase, immutable quote, balance contention, insufficient funds, replay, component balances and permissions");
});

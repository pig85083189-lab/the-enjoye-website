import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { withFinancePackageFixture } from "./course-bag-finance-package-fixture.mjs";
import { prepareWalletPurchaseFixture } from "./package-wallet-purchase-postgres.integration.mjs";

await withFinancePackageFixture(async ({ finance, second, booking, member, actor, course1 }) => {
  const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
  const q = async (db,sql,args=[]) => (await db.query(sql,args)).rows[0]?.result;
  const { wallet, plan, components } = await prepareWalletPurchaseFixture(finance,member,course1);
  for (const db of [finance,second]) await db.query("select set_config('request.jwt.claim.role','service_role',false)");
  await finance.query(await readFile("supabase/migrations/20261209100000_package_purchase_refund.sql","utf8"));
  const bridge = (action,id,updated=null,payments=null) => q(finance,
    "select finance_package_checkout_bridge($1,$2,$3,$4,$5,$6,$7,$8,$9) result",
    [action,actor,id,action==="OPEN"?"fixture-member":null,action==="OPEN"?"test-branch":null,
      action==="OPEN"?"wallet-package":null,updated,payments && JSON.stringify(payments),action==="SETTLE"?plan:null]);
  const open = async () => (await bridge("OPEN","package-sale-"+randomUUID())).draft;
  async function purchase(payments) {
    const draft = await open();
    const settled = payments.some(payment=>payment.method==="STORED_VALUE")
      ? await q(finance,"select finance_package_wallet_purchase_bridge('WALLET_SETTLE',$1,$2,null,null,null,$3,$4,$5) result",
        [actor,draft.id,draft.updatedAt,JSON.stringify(payments),plan])
      : await bridge("SETTLE",draft.id,(await bridge("SAVE",draft.id,draft.updatedAt,payments)).draft.updatedAt);
    return { receipt:settled.transaction.transactionNumber, pack:settled.customerPackageDbId };
  }
  const refund = (db,action,target,evidence=null,locations=["test-branch"],operator=actor) => q(db,
    "select finance_package_purchase_refund($1,$2,$3,$4,$5,$6,$7) result",
    [org,operator,action,target,"isolated package refund",evidence && JSON.stringify(evidence),locations]);
  const full = [{id:"wallet",method:"STORED_VALUE",amount:1000}];
  const cash = [{id:"cash",method:"CASH",amount:1000}];
  const mixed = [{id:"wallet",method:"STORED_VALUE",amount:400},{id:"transfer",method:"TRANSFER",amount:600}];
  const balance = () => q(finance,"select sum(amount_delta_minor)::int result from stored_value_ledger_entries where account_id=$1",[wallet]);

  const cancelled = await open();
  await assert.rejects(refund(finance,"cancel_draft",cancelled.id),/requires_review/);
  for (let i=0;i<2;i++) assert.equal((await refund(finance,"cancel_draft",cancelled.id,{confirmedUnpaid:true})).stage,"cancelled");
  assert.equal(await q(finance,"select count(*)::int result from transactions t join checkout_drafts d on d.id=t.checkout_draft_id where d.app_id=$1",[cancelled.id]),0);
  const tenderSaved = await open();
  await bridge("SAVE",tenderSaved.id,tenderSaved.updatedAt,cash);
  await assert.rejects(refund(finance,"cancel_draft",tenderSaved.id,{confirmedUnpaid:true}),/requires_review/);

  const first = await purchase(full);
  assert.equal(await balance(),1500);
  await assert.rejects(refund(finance,"request",first.receipt,null,["elsewhere"]),/forbidden/);
  await assert.rejects(refund(finance,"request",first.receipt,null,["test-branch"],randomUUID()),/forbidden/);
  await assert.rejects(refund(finance,"complete",first.receipt,{}),/requires_review/);
  assert.equal((await refund(finance,"request",first.receipt)).stage,"reserved");

  // Force a late write to fail after both ledgers would have been reversed.
  await finance.query(`create function fixture_refund_fault() returns trigger language plpgsql as
    $$begin raise exception 'fixture_refund_fault'; end;$$;
    create trigger z_fixture_refund_fault before update on transactions for each row
      when(new.status='VOIDED') execute function fixture_refund_fault()`);
  await assert.rejects(refund(finance,"complete",first.receipt,{}),/fixture_refund_fault/);
  assert.equal(await balance(),1500);
  assert.equal(await q(finance,"select status result from customer_packages where id=$1",[first.pack]),"ACTIVE");
  await finance.query("drop trigger z_fixture_refund_fault on transactions");
  const responses = await Promise.all([refund(finance,"complete",first.receipt,{}),refund(second,"complete",first.receipt,{})]);
  assert.ok(responses.every(result=>result.stage==="refunded"));
  assert.equal(await balance(),2500);
  assert.equal(await q(finance,"select count(*)::int result from stored_value_ledger_entries where account_id=$1 and type='REVERSAL'",[wallet]),1);
  const closed=await finance.query("select remaining from package_component_history($1,$2) where package_id=$3",[org,member,first.pack]);
  assert.deepEqual(closed.rows.map(row=>Number(row.remaining)),[0,0]);
  assert.equal(await q(finance,"select stage result from package_purchase_refund_states($1,$2) where package_id=$3",[org,member,first.pack]),"refunded");
  assert.equal(await q(finance,"select count(*)::int result from package_purchase_refund_states($1,$2)",[org,randomUUID()]),0);
  assert.equal(await q(finance,`select has_function_privilege('authenticated',
    'public.finance_package_purchase_refund(uuid,uuid,text,text,text,jsonb,text[])','execute') result`),false);

  for (const payment of [cash,mixed]) {
    const sale = await purchase(payment);
    const pending = await refund(finance,"request",sale.receipt);
    assert.equal(pending.stage,"reserved");
    await assert.rejects(refund(finance,"complete",sale.receipt,{}),/evidence_required/);
    const external = pending.payments.find(t=>t.method!=="STORED_VALUE");
    const proof = { [external.id]: "isolated-proof-"+randomUUID() };
    assert.equal((await refund(finance,"record_proof",sale.receipt,proof)).stage,"reserved");
    assert.deepEqual((await refund(second,"lookup",sale.receipt)).proofs,proof);
    await assert.rejects(refund(finance,"record_proof",sale.receipt,{ [external.id]:"different-reference" }),/evidence_conflict/);
    assert.equal((await refund(finance,"complete",sale.receipt,proof)).stage,"refunded");
    await assert.rejects(refund(finance,"complete",sale.receipt,{ [external.id]:"different-reference" }),/evidence_conflict/);
    assert.equal(await balance(),2500);
    assert.equal(await q(finance,"select count(*)::int result from transaction_payments p join transactions t on t.id=p.transaction_id where t.transaction_number=$1",[sale.receipt]),payment.length);
  }

  const booked = await q(booking,"select customer_id result from checkout_drafts where app_id='booked'");
  async function prepareUsage(sale,component) {
    const entitlement = await q(finance,"select id result from package_component_entitlements where package_id=$1 and kind=$2",[sale.pack,component.kind]);
    const line = randomUUID(), checkout = randomUUID(), draft = randomUUID();
    const scope = {id:line,app:line,kind:component.kind,scope:component.id,reference:component.reference,quantity:1,unit:100,regular:100};
    const args = [org,checkout,member,draft,booked,JSON.stringify([scope]),JSON.stringify([{line_id:line,entitlement_id:entitlement}]),0,"[]"];
    return {checkout,draft, hold: db=>q(db,"select package_component_hold($1,$2,$3,$4,$5,$6,$7,$8,$9) result",args)};
  }
  for (const component of components) {
    const sale=await purchase(cash);
    const use=await prepareUsage(sale,component);
    const held=await use.hold(finance);
    assert.equal(held.state,"held");
    const paidAt=new Date().toISOString();
    await q(finance,"select package_component_finalize($1,$2) result",[use.checkout,JSON.stringify({
      state:"completed",receipt:randomUUID(),number:"BK:"+use.checkout,paidAt,draft:use.draft,
      customer:booked,lines:held.lines,tenders:[],total:0,
    })]);
    assert.equal((await refund(finance,"request",sale.receipt)).stage,"review");
    await assert.rejects(refund(finance,"complete",sale.receipt,{}),/requires_review/);
    assert.equal(await q(finance,"select count(*)::int result from package_component_uses where checkout_id=$1",[use.checkout]),1);
  }

  const race=await purchase(cash);
  const use=await prepareUsage(race,components[0]);
  await finance.query("begin");
  try {
    assert.equal((await refund(finance,"request",race.receipt)).stage,"reserved");
    const concurrent=use.hold(second);
    await finance.query("commit");
    assert.equal((await concurrent).state,"rejected");
  } finally { await finance.query("rollback"); }
  console.log("PASS: unpaid cancellation, cash/mixed/wallet refund, rollback, replay, component history, and concurrent holds");
});

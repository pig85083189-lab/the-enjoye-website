import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { withFinancePackageFixture } from "./course-bag-finance-package-fixture.mjs";

const organization="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const json=JSON.stringify;
const q=async(db,sql,values=[]) => (await db.query(sql,values)).rows[0]?.result;
await withFinancePackageFixture(async({finance,second,booking,member,actor,course1,course2})=>{
  await finance.query(await readFile("supabase/migrations/20261208213000_package_component_entitlements.sql","utf8"));
  await finance.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
  const booked=await q(booking,"select customer_id result from checkout_drafts where app_id='booked'");
  const addon1=randomUUID(),addon2=randomUUID(),planId=randomUUID(),legacy=randomUUID();
  const component=(kind,id,reference,name,units)=>({kind,id,reference,name,units});
  const a=component("SERVICE",course1,"course-a","Main A",2);
  const b=component("SERVICE",course2,"course-b","Main B",1);
  const x=component("CUSTOM",addon1,"booking-addon:"+addon1,"Add-on A",2);
  const y=component("CUSTOM",addon2,"booking-addon:"+addon2,"Add-on B",1);
  const offered=[a,b,x,y];
  const planServices=json([course1,course2].map(serviceId=>({serviceId,sessionsPerRedemption:1})));
  await finance.query("insert into package_definitions(id,organization_id,app_id,name,included_services,session_count,price_minor,component_plan) values($1,$2,'fixture-components','Components',$3,3,3600,$4),($5,$2,'fixture-legacy','Legacy',$3,3,3600,null)",[planId,organization,planServices,json(offered),legacy]);
  async function preparePurchase(app,definition){
    await finance.query("select open_package_purchase_checkout($1,'fixture-member','test-branch',$2)",[app,definition===legacy?"fixture-legacy":"fixture-components"]);
    await finance.query("insert into checkout_payments(organization_id,checkout_draft_id,app_id,method,amount_minor) select organization_id,id,app_id||':cash','CASH',3600 from checkout_drafts where app_id=$1",[app]);
    const revision=await q(finance,"select updated_at::text result from checkout_drafts where app_id=$1",[app]);
    return ()=>q(finance,"select settle_checkout_with_package_purchase($1,$2,$3) result",[app,revision,definition]);
  }
  const stale=await preparePurchase("fixture-stale-purchase",planId);
  await finance.query("update package_definitions set component_plan=$2 where id=$1",[planId,json([a,b,x,{...y,units:2}])]);
  await assert.rejects(stale(),/package_component_offer_changed/);
  assert.equal(await q(finance,"select count(*)::int result from transactions t join checkout_drafts d on t.checkout_draft_id=d.id where d.app_id='fixture-stale-purchase'"),0);
  await finance.query("update package_definitions set component_plan=$2 where id=$1",[planId,json(offered)]);
  const settle=await preparePurchase("fixture-component-purchase",planId);
  const analog=await preparePurchase("fixture-legacy-purchase",legacy);
  const paid=await settle();
  const standard=await analog();
  await assert.rejects(settle());
  const packageId=paid.customerPackageDbId;
  assert.equal(await q(finance,"select count(*)::int result from package_component_entitlements where package_id=$1",[standard.customerPackageDbId]),0);

  const purchased=(await finance.query("select id,catalog_id,name_snapshot,units from package_component_entitlements where package_id=$1",[packageId])).rows;
  assert.equal(purchased.length,4);
  const right=id=>purchased.find(row=>row.catalog_id===id).id;
  await finance.query("update package_definitions set component_plan=$2 where id=$1",[planId,json([a,b,{...x,units:100,name:"Do not change existing rights"},y])]);
  const cart=(comps)=>comps.map(([c,unit])=>({id:randomUUID(),app:randomUUID(),scope:c.id,kind:c.kind,reference:c.reference,quantity:1,unit,regular:unit}));
  const args=(lines,pick,total,tenders,checkout=randomUUID(),draft=randomUUID())=>({
    checkout,draft,values:[organization,checkout,member,draft,booked,json(lines),json(pick.map(i=>({line_id:lines[i].id,entitlement_id:right(lines[i].scope)}))),total,json(tenders)],
  });
  const hold=(db,plan)=>q(db,"select package_component_hold($1,$2,$3,$4,$5,$6,$7,$8,$9) result",plan.values);
  const post=(checkout,evidence)=>q(finance,"select package_component_finalize($1,$2) result",[checkout,json(evidence)]);
  const evidence=(plan,result,tenders)=>({state:"completed",draft:plan.draft,customer:booked,receipt:randomUUID(),number:"TEST:"+plan.checkout,paidAt:"2026-12-08T09:00:00Z",lines:result.lines,total:result.total,tenders});
  async function redeem(lines,pick,total,tenders){
    const p=args(lines,pick,total,tenders);
    const result=await hold(finance,p);
    assert.equal(result.state,"held");
    assert.deepEqual(await hold(second,p),result);
    assert.equal(await post(p.checkout,{state:"pending"}),"pending");
    const receipt=evidence(p,result,tenders);
    await assert.rejects(post(p.checkout,{...receipt,total:receipt.total+1}),/evidence_mismatch/);
    assert.equal(await post(p.checkout,receipt),"completed");
    assert.equal(await post(p.checkout,receipt),"completed");
    return {p,result};
  }
  await redeem(cart([[a,1800]]),[0],0,[]);
  await redeem(cart([[x,300]]),[0],0,[]);
  await redeem(cart([[a,1800],[x,300],[y,600]]),[0,1,2],0,[]);
  const history=()=>finance.query("select * from package_component_history($1,$2) where package_id=$3",[organization,member,packageId]);
  const details=await history();
  assert.deepEqual(Object.fromEntries(details.rows.map(r=>[r.name,Number(r.remaining)])),
    {"Main A":0,"Main B":1,"Add-on A":0,"Add-on B":0});
  assert.equal(details.rows.find(r=>r.catalog_id===addon1).uses.length,2);
  assert.equal((await finance.query("select * from package_component_history($1,$2)",[organization,randomUUID()])).rowCount,0);

  const lines=cart([[b,2000],[x,300]]);
  const cash=[{id:"fixture-cash",method:"CASH",amount:300}];
  const wrong=args(lines,[0,1],0,[]);
  assert.equal((await hold(second,wrong)).state,"rejected");
  const mixed=[{id:"cash",method:"CASH",amount:100},{id:"wallet",method:"STORED_VALUE",amount:200}];
  const one=args(lines,[0],300,mixed),two=args(lines,[0],300,cash);
  const outcomes=await Promise.all([hold(finance,one),hold(second,two)]);
  assert.deepEqual(outcomes.map(row=>row.state).sort(),["held","rejected"]);
  if(outcomes[0].state==="held") {
    await assert.rejects(post(one.checkout,evidence(one,outcomes[0],mixed)),/evidence_mismatch/);
  } else {
    assert.equal(await post(two.checkout,evidence(two,outcomes[1],cash)),"completed");
  }
  assert.equal(await q(finance,"select has_function_privilege('authenticated','public.package_component_finalize(uuid,jsonb)','execute') result"),false);
  console.log("PASS isolated component ledgers: atomic purchase and stale-quote rollback, independent main/add-ons, list and immutable snapshots, unpaid evidence, idempotence, cash fallback and concurrent last-session contention");
});

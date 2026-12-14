import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildTransactionWorkspaceRows, countTodayPaymentBreakdown, countTransactionSummary } from "./transactions-workspace-derived";
import { getProductionTransactionHistory, readHistoryPages, resolveHistoryScope } from "./production-transaction-history";

const today = "2026-12-09T02:00:00Z";
const location = {id:"db-location",app_id:"main",name:"主店"};
const customer = {id:"db-customer",app_id:"booking-customer",full_name:"測試會員",phone:"0900000000"};

function fixtureDb(tables: Record<string, object[]>) {
  const queries: unknown[][] = [];
  const db = {
    from(name: string) {
      let result = tables[name] ?? [];
      const chain = {
        select: () => chain,
        eq: (column: string, value: unknown) => { queries.push([name,"eq",column,value]); return chain; },
        in: (column: string, values: unknown[]) => {
          queries.push([name,"in",column,values]);
          if (name==="locations" && column==="app_id") result=result.filter(row=>values.includes((row as typeof location).app_id));
          return chain;
        },
        not: () => chain, like: () => chain, order: () => chain,
        single: async () => ({data:result[0],error:null}),
        range: async (from:number,to:number)=>({data:result.slice(from,to+1),error:null}),
        then: (accept:(v:{data:object[];error:null})=>void) => Promise.resolve({data:result,error:null}).then(accept),
      };
      return chain;
    },
  } as unknown as SupabaseClient;
  return {db,queries};
}

function receipt(id:string, app:string, payments: object[], type = "SERVICE", status="COMPLETED") {
  return {id,app_id:app,location_id:location.id,customer_id:customer.id,checkout_draft_id:"draft-id",
    transaction_number: `RC-${id}`,status,currency:"TWD",subtotal_minor:1200,discount_total_minor:200,total_minor:1000,
    created_by_staff_id:"staff",completed_at:today,customer,draft:{app_id:"shared-draft"},
    items:[{id:`line-${id}`,type,name_snapshot:"療程",quantity:1,unit_price_minor:1200,line_subtotal_minor:1200,
      discount_amount_minor:200,line_total_minor:1000,sort_order:1}],payments};
}
const tender = (method:string, amount:number) => ({id:method,method,amount_minor:amount,paid_at:today});

describe("official transaction history",()=>{
  it("uses both ledgers, suppresses proven wallet mirrors only, and preserves the original refund receipt",async()=>{
    const b=fixtureDb({organizations:[{id:"B"}], locations:[location],
      transactions:[receipt("booking","booking-app",[tender("CASH",400),tender("STORED_VALUE",600)])]});
    const pack=receipt("package","finance-app",[tender("CARD",1000)],"PACKAGE_PURCHASE");
    pack.draft.app_id="package-sale-1";
    const f=fixtureDb({organizations:[{id:"F"}], locations:[location],transactions:[
      receipt("mirror","stx-shared-draft",[tender("STORED_VALUE",600)]), pack,
      receipt("void","void-app",[tender("CASH",900)],"PRODUCT","VOIDED"),
    ],stored_value_ledger_entries:[
      {id:"topup",created_at:today,type:"TOP_UP",reason:"MANUAL_RECEIPT:CASH",amount_delta_minor:500,
       location_id:location.id, customer_id:customer.id,customer},
      {transaction_id:"mirror",effect_key:"booking-checkout:shared-draft",amount_delta_minor:-600},
    ],package_component_checkouts:[{receipt:"booking",booking_draft:"draft-id",lines:[{saving:200}],uses:[{units:2}]}]});
    const scopes = await Promise.all([resolveHistoryScope(b.db,"shop",["main"]),resolveHistoryScope(f.db,"shop",["main"])]);
    const result=await getProductionTransactionHistory("shop",scopes[0],scopes[1]);
    expect(result.transactions.map(row=>row.transactionNumber)).toEqual(["RC-booking","RC-package","RC-void","topup"]);
    expect(result.transactions[1].financePackageRefund).toBe(true);
    expect(result.transactions[3].ledgerOnly).toBe(true);
    const rows=buildTransactionWorkspaceRows({...result,organizationId:"shop",customers:result.customers.map(customer=>({...customer,organizationId:"shop"}))});
    const now=new Date(today);
    const summary=countTransactionSummary(rows,now);
    expect(summary).toMatchObject({todayExternalInflowMinor:1900,monthExternalInflowMinor:1900,
      todayPackageSessions:2,todayStoredValueMinor:600,voidedCount:1,todayTransactionCount:3});
    expect(countTodayPaymentBreakdown(rows,now).nonCash.find(row=>row.method==="STORED_VALUE")).toMatchObject({amountMinor:600,count:1});
    expect(f.queries).toContainEqual(["transactions","in","location_id",["db-location"]]);
  });
  it("resolves Booking appointment uuid to app_id for settled matching",async()=>{
    const paid={...receipt("paid","paid-app",[tender("CASH",1440)]),appointment_id:"db-appointment",total_minor:1440};
    const b=fixtureDb({organizations:[{id:"B"}],locations:[location],transactions:[paid],
      appointments:[{id:"db-appointment",app_id:"apt-paid"}]});
    const f=fixtureDb({organizations:[{id:"F"}],locations:[location]});
    const scopes=await Promise.all([resolveHistoryScope(b.db,"shop",["main"]),resolveHistoryScope(f.db,"shop",["main"])]);
    const result=await getProductionTransactionHistory("shop",scopes[0],scopes[1]);
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0].appointmentId).toBe("db-appointment");
    expect(result.transactions[0].appointmentAppId).toBe("apt-paid");
    expect(b.queries).toContainEqual(["appointments","in","id",["db-appointment"]]);
  });
  it("does not query transaction data outside a restricted employee's branches",async()=>{
    const f=fixtureDb({organizations:[{id:"F"}],locations:[location]});
    const scope=await resolveHistoryScope(f.db,"shop",["other"]);
    expect((await getProductionTransactionHistory("shop",scope,scope)).transactions).toEqual([]);
    expect(f.queries.some(q=>q[0]==="transactions")).toBe(false);
  });
  it("fails on a later failed page instead of returning a misleading partial report",async()=>{
    await expect(readHistoryPages(async from=>from ? {data:null,error:new Error("read failed")} : {data:[1,2],error:null},2)).rejects.toThrow("read failed");
  });
});

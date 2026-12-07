// @vitest-environment node
import { expect, it, vi } from "vitest";
import { draftRule, evaluateRule, parseRule } from "./qualification";
import { POST } from "@/app/api/staff/special-activities/rules/route";
const fixture = vi.hoisted(() => ({auth:vi.fn(),from:vi.fn(),rpc:vi.fn()}));
vi.mock("@/lib/staff-auth/server",()=>({getAuthenticatedStaffMembership:fixture.auth}));
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>({from:fixture.from,rpc:fixture.rpc})}));
vi.mock("@/lib/course-cms/access",()=>({courseBookingCatalog:()=>({from:fixture.from}),COURSE_BOOKING_ORG:"booking"}));
const id="a1234567-1234-4234-8234-123456789012";
const rule={...draftRule,conditions:[{kind:"product",value:id},{kind:"single_spend",value:"1000"}]};
it("evaluates AND/OR and preserves unknown evidence",()=>{
  const config=parseRule(rule,{product:[{id,name:"fixture"}]});
  expect(config).not.toBeNull();
  expect(evaluateRule(config!,[true,true])).toBe(true);
  expect(evaluateRule(config!,[true,null])).toBeNull();
  expect(evaluateRule(config!,[false,null])).toBe(false);
  expect(evaluateRule({...config!,logic:"OR"},[true,null])).toBe(true);
  expect(evaluateRule({...config!,logic:"OR"},[false,null])).toBeNull();
});
it("rejects forged catalog IDs, unsupported catalogs and inconsistent limits",()=>{
  expect(parseRule(rule,{})).toBeNull();
  expect(parseRule({...draftRule,conditions:[{kind:"top_up",value:id}]},{})).toBeNull();
  expect(parseRule({...draftRule,monthlyCap:2},{})).toBeNull();
});
it("reads settled transaction evidence and refuses voided or incomplete transactions without writing",async()=>{
  fixture.auth.mockResolvedValue({status:"ok",membership:{id:"manager",role:"MANAGER",isActive:true}});
  let tx={status:"COMPLETED",customer_id:id,total_minor:100000,currency:"TWD",completed_at:"2026-12-04",voided_at:null as string|null};
  fixture.from.mockImplementation((table:string)=>{
    const tables:Record<string,unknown[]>={products:[{id,name:"fixture"}],services:[],package_definitions:[],customers:[],transaction_items:[{type:"PRODUCT",reference_id:id}]};
    const query={select:()=>query,eq:()=>query,order:()=>query,limit:async()=>({data:tables[table]}),maybeSingle:async()=>({data:tx})};
    return query;
  });
  const origin="https://fixture.test";
  const request=()=>new Request(origin+"/api/staff/special-activities/rules",{method:"POST",headers:{origin},
    body:JSON.stringify({id,version:0,action:"checkout",transactionId:id,configuration:rule})});
  expect((await (await POST(request())).json()).matched).toBe(true);
  tx={...tx,voided_at:"2026-12-04"};
  expect((await (await POST(request())).json()).eligibleTransaction).toBe(false);
  tx={...tx,voided_at:null,status:"DRAFT"};
  expect((await (await POST(request())).json()).eligibleTransaction).toBe(false);
  expect(fixture.rpc).not.toHaveBeenCalled();
});

it("resolves an inactive product app ID without letting the caller select an arbitrary receipt key",()=>{
 const options={product:[{id,name:"下架商品",reference:"historical-bag",active:false}]};
 const config=parseRule({...draftRule,mode:"automatic",conditions:[{kind:"product",value:"historical-bag",reference:"forged"}]},options,true);
 expect(config?.conditions).toEqual([{kind:"product",value:id,reference:"historical-bag"}]);
 expect(config?.checkoutActive).toBe(true);
 expect(parseRule({...draftRule,mode:"all_members",conditions:[{kind:"line_member",value:""}]},options,true)?.checkoutActive).toBe(false);
 expect(parseRule({...draftRule,mode:"all_members",conditions:[{kind:"product",value:id}]},options,true)).toBeNull();
});

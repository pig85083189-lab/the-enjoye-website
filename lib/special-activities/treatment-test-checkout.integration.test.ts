// @vitest-environment node
import { expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/staff/commerce/course-bag-test/route";

const fake=vi.hoisted(()=>({rpc:vi.fn(),auth:vi.fn(),data:new Map<string,unknown>()}));
vi.mock("@/lib/staff-auth/server",()=>({getAuthenticatedStaffMembership:fake.auth}));
const clients=vi.hoisted(()=>{
  const build=(name:string)=>({from:(table:string)=>{
    const response=()=>({data:fake.data.get(name+":"+table)??[],error:null});
    const query={select:()=>query,eq:()=>query,or:()=>query,order:()=>query,limit:()=>query,
      maybeSingle:async()=>response(),then:(resolve:(v:unknown)=>void)=>resolve(response())};
    return query;
  },rpc:fake.rpc});
  return {build};
});
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>clients.build("finance")}));
vi.mock("@/lib/supabase/server",()=>({createClient:async()=>clients.build("booking")}));
vi.mock("@/lib/supabase/admin",()=>({createServiceRoleClient:()=>clients.build("booking-admin")}));

it("uses the selected draft identity and quote, rejects changed terms and only simulates payment",async()=>{
  const mainLine="643f145c-f581-4032-8774-8c700c5e33a6";
  const course="5f915847-d724-44b9-b07e-06f94b1ef813",other="1f394965-143c-4c0d-a24c-74ba09ecd90b",hash="a".repeat(64);
  fake.auth.mockResolvedValue({status:"ok",membership:{role:"MANAGER",isActive:true,id:"manager"}});
  fake.data.set("booking:checkout_drafts",{id:"db-draft",customer_id:"booking-person",status:"OPEN",updated_at:"v1",currency:"TWD",discount_total_minor:0});
  fake.data.set("booking:checkout_items",[
    {id:mainLine,type:"SERVICE",reference_id:course,quantity:1,unit_price_minor:2000,line_total_minor:2000,discount_amount_minor:0},
    {id:"addon",type:"CUSTOM",reference_id:"booking-addon:1",quantity:1,unit_price_minor:300,line_total_minor:300,discount_amount_minor:0},
  ]);
  fake.data.set("booking:services",{id:course,name:"課程"});
  fake.data.set("finance:course_bag_award_drafts",{courses:[{id:course}]});
  fake.data.set("booking-admin:member_line_customer_links",[{customer_id:"booking-person",line_subject_hash:hash,verified_at:"yes"}]);
  fake.data.set("finance:member_line_customer_links",[{customer_id:other,line_subject_hash:hash,verified_at:"yes"}]);
  fake.data.set("booking-admin:customers",{id:"booking-person",status:"ACTIVE"});
  fake.rpc.mockResolvedValueOnce({data:[{id:course,price:1140,redeemedAt:null}]});
  const address="https://example.com/api/staff/commerce/course-bag-test";
  const quoted=await GET(new Request(address+"?draft=draft-1"));
  const data=await quoted.json();
  expect(data).toMatchObject({available:true,courses:[{name:"課程",regular:2000,eligible:true}],extra:300});
  const req=(quote:string,selections=[{lineId:mainLine,award:course}])=>new Request(address,{method:"POST",headers:{origin:"https://example.com"},
    body:JSON.stringify({draft:"draft-1",quote,selections,requestId:other,simulationConfirmed:true,member:course,extra:1})});
  expect((await POST(req("stale"))).status).toBe(409);
  expect((await POST(req(data.quote,[{lineId:mainLine,award:course},{lineId:mainLine,award:other}]))).status).toBe(409);
  expect(fake.rpc).toHaveBeenCalledTimes(1);
  fake.rpc.mockResolvedValueOnce({data:{total:1440}});
  const paid=await POST(req(data.quote));
  expect(await paid.json()).toEqual({simulated:true,receipt:{total:1440}});
  expect(fake.rpc).toHaveBeenLastCalledWith("course_bag_test_checkout_pay_batch",expect.objectContaining({
    p_member:other,p_lines:[{lineId:mainLine,courseId:course,name:"課程",regular:2000,award:course}],p_extra:300,
  }));
  fake.auth.mockResolvedValue({status:"ok",membership:{role:"STAFF",isActive:true}});
  expect((await POST(req(data.quote))).status).toBe(403);
});

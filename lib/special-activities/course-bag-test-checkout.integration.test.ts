// @vitest-environment node
import { expect, it, vi } from "vitest";
import { POST } from "@/app/api/staff/special-activities/course-bag-test-checkout/route";

const fixture=vi.hoisted(()=>({auth:vi.fn(),rpc:vi.fn(),lookup:vi.fn()}));
vi.mock("@/lib/staff-auth/server",()=>({getAuthenticatedStaffMembership:fixture.auth}));
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>({rpc:fixture.rpc})}));
vi.mock("@/lib/course-cms/access",()=>({
  COURSE_BOOKING_ORG:"booking-org",
  courseBookingCatalog:()=>({from:()=>{
    const chain={select:()=>chain,eq:()=>chain,maybeSingle:fixture.lookup};
    return chain;
  }}),
}));

it("requires supervisor, same origin and attestation, and uses the server catalog price",async()=>{
  const id="5f915847-d724-44b9-b07e-06f94b1ef813";
  const body={member:id,course:id,award:id,requestId:id,extra:300,regular:1,simulationConfirmed:true};
  const request=(data:object,origin="https://example.com")=>new Request("https://example.com/api/staff",{
    method:"POST",headers:{origin},body:JSON.stringify(data),
  });
  fixture.auth.mockResolvedValue({status:"ok",membership:{role:"STAFF",isActive:true,id:"staff"}});
  expect((await POST(request(body))).status).toBe(403);
  fixture.auth.mockResolvedValue({status:"ok",membership:{role:"MANAGER",isActive:true,id:"manager"}});
  expect((await POST(request(body,"https://other.example"))).status).toBe(403);
  expect((await POST(request({...body,simulationConfirmed:false}))).status).toBe(400);
  expect(fixture.rpc).not.toHaveBeenCalled();
  fixture.lookup.mockResolvedValue({data:{name:"課程",price_minor:2000}});
  fixture.rpc.mockResolvedValueOnce({data:{total:1440}});
  const paid=await POST(request(body));
  expect(await paid.json()).toEqual({simulated:true,receipt:{total:1440}});
  expect(fixture.rpc).toHaveBeenCalledWith("course_bag_test_checkout_pay",expect.objectContaining({
    p_regular:2000,p_actor:"manager",p_extra:300,p_request:id,
  }));
  fixture.rpc.mockResolvedValueOnce({error:{message:"course_bag_test_award_used"}});
  expect((await POST(request({...body,requestId:"1f394965-143c-4c0d-a24c-74ba09ecd90b"}))).status).toBe(409);
});

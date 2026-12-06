// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const clients = vi.hoisted(() => ({
  bookingRpc: vi.fn(),
  financeRpc: vi.fn(),
  adminRpc: vi.fn(),
  membership: vi.fn(),
  first: vi.fn(),
}));

const draft = "eff12f89-383e-44c4-b8aa-91ab66f04d1f";
const checkout = "c407da9a-d405-44a4-a95b-fb88f9284bf3";
const customer = "0aadae63-8f6e-4348-9c57-cef4633c092f";
const receipt = "6eafa01d-914b-4703-a9be-6b185a8d354a";

function table(data: object) {
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({data}) };
  return query;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => table({id:draft,customer_id:customer,location_id:"location-db"}),
    rpc: clients.bookingRpc,
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createServiceRoleClient: () => ({
    from: () => table({app_id:"location-app"}),
    rpc: clients.adminRpc,
  }),
}));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({rpc:clients.financeRpc}),
}));
vi.mock("@/lib/staff-auth/server", () => ({
  getAuthenticatedStaffMembership: clients.membership,
  getServerStaffAuthUser: vi.fn(),
}));
vi.mock("@/lib/commerce/course-bag-first-settlement", () => ({
  settleFirstCourseBagCheckout:clients.first,
}));
vi.mock("@/lib/commerce/commerce-remote-write-flag", () => ({
  isCommerceRemoteWritePilotEnabled: () => true,
}));
vi.mock("@/lib/persistence/commerce-mapping", () => ({
  commerceBundleFromRemoteJson: (bundle: unknown) => bundle,
}));

function settle(courseBag?: object) {
  return POST(new Request("https://checkout.test/api/staff/commerce/checkout", {
    method:"POST",
    headers:{origin:"https://checkout.test","content-type":"application/json"},
    body:JSON.stringify({action:"settle",draftId:"draft-app",expectedUpdatedAt:"2026-12-06T00:00:00Z",courseBag}),
  }));
}

describe("enrolled course bag checkout recovery", () => {
  let evidence: Record<string, unknown>;
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("COURSE_BAG_FORMAL_RECOVERY_ENABLED","true");
    clients.membership.mockResolvedValue({status:"ok",membership:{
      isActive:true,role:"MANAGER",locationIds:["location-app"],
    }});
    evidence = {state:"confirmed",checkoutId:checkout,bookingDraftId:draft,
      bookingCustomerId:customer,receiptId:receipt,amount:3979,completedAt:"2026-12-06T00:00:00Z"};
    clients.adminRpc.mockImplementation(async name => {
      if(name==="course_bag_find_checkout_enrollment") return {data:checkout};
      if(name==="course_bag_read_booking_payment_evidence") return {data:evidence};
      if(name==="course_bag_read_recovered_checkout") return {data:{transaction:{id:receipt,total:3979}}};
      throw new Error("Unexpected booking admin RPC: "+name);
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("retries recovery using the same receipt after the finance database fails", async () => {
    clients.financeRpc.mockResolvedValueOnce({error:{message:"temporarily unavailable"}})
      .mockResolvedValueOnce({data:receipt});
    const first = await settle(); expect(first.status, await first.text()).toBe(503);
    const retry=await settle();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({bundle:{transaction:{id:receipt,total:3979}}});
    expect(clients.financeRpc).toHaveBeenCalledTimes(2);
    expect(clients.financeRpc.mock.calls[0]).toEqual(clients.financeRpc.mock.calls[1]);
    expect(clients.bookingRpc).not.toHaveBeenCalled();
  });

  it("does not invoke first settlement again after its receipt was enrolled", async () => {
    vi.stubEnv("COURSE_BAG_FORMAL_SETTLEMENT_ENABLED","true");
    clients.adminRpc.mockImplementationOnce(async()=>({data:null}));
    clients.first.mockResolvedValue({status:200,checkoutId:checkout,draftId:draft});
    clients.financeRpc.mockResolvedValueOnce({error:{message:"offline"}})
      .mockResolvedValueOnce({data:receipt});
    const payload={checkoutId:checkout,selections:[{}]};
    expect((await settle(payload)).status).toBe(503);
    expect((await settle(payload)).status).toBe(200);
    expect(clients.first).toHaveBeenCalledTimes(1);
    expect(clients.bookingRpc).not.toHaveBeenCalled();
  });

  it("refuses a formal payment payload when settlement is disabled", async () => {
    vi.stubEnv("COURSE_BAG_FORMAL_SETTLEMENT_ENABLED","false");
    expect((await settle({checkoutId:checkout,selections:[{}]})).status).toBe(409);
    expect(clients.first).not.toHaveBeenCalled();
    expect(clients.bookingRpc).not.toHaveBeenCalled();
  });

  it("keeps unknown payment locked without invoking finance or settlement", async () => {
    evidence={state:"unknown",checkoutId:checkout};
    expect((await settle()).status).toBe(409);
    expect(clients.financeRpc).not.toHaveBeenCalled();
    expect(clients.bookingRpc).not.toHaveBeenCalled();
  });

  it("rejects recovery outside the actor's branch", async () => {
    clients.membership.mockResolvedValue({status:"ok",membership:{
      isActive:true,role:"MANAGER",locationIds:["other"],
    }});
    expect((await settle()).status).toBe(403);
    expect(clients.financeRpc).not.toHaveBeenCalled();
    expect(clients.bookingRpc).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const mocks=vi.hoisted(()=>({auth:vi.fn(),scope:vi.fn(),history:vi.fn()}));
vi.mock("@/lib/staff-auth/server",()=>({getAuthenticatedStaffMembership:mocks.auth}));
vi.mock("@/lib/supabase/admin",()=>({createServiceRoleClient:()=>({db:"booking"})}));
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>({db:"finance"})}));
vi.mock("@/lib/commerce/production-transaction-history",()=>({
  resolveHistoryScope:mocks.scope,getProductionTransactionHistory:mocks.history,
}));

const request = () => new Request("https://staff.example/api/staff/transactions?organizationId=shop");
beforeEach(()=>{vi.resetAllMocks();});

describe("official transaction read API",()=>{
  it("refuses a session from another organization before any service-role read",async()=>{
    mocks.auth.mockResolvedValue({status:"wrong_org",membership:null});
    expect((await GET(request())).status).toBe(403);
    expect(mocks.scope).not.toHaveBeenCalled();
  });
  it("scopes both stores to the active staff membership and returns real empty separately",async()=>{
    mocks.auth.mockResolvedValue({status:"ok",membership:{isActive:true,role:"ACCOUNTANT",locationIds:["branch-a"]}});
    mocks.scope.mockResolvedValue({});
    mocks.history.mockResolvedValue({transactions:[],customers:[],locations:[]});
    const result=await GET(request());
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.scope).toHaveBeenCalledWith({db:"booking"},"shop",["branch-a"]);
    expect(mocks.scope).toHaveBeenCalledWith({db:"finance"},"shop",["branch-a"]);
  });
  it("reports a failed read as unavailable instead of presenting an empty list",async()=>{
    mocks.auth.mockResolvedValue({status:"ok",membership:{isActive:true,role:"MANAGER",locationIds:[]}});
    mocks.scope.mockRejectedValue({code:"PGRST200"});
    const response=await GET(request());
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("transactions");
  });
});

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/staff/products/receipts/route";

const api = vi.hoisted(() => ({ auth: vi.fn(), from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/staff-auth/server", () => ({ getAuthenticatedStaffMembership: api.auth }));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({ from: api.from, rpc: api.rpc }),
}));
const origin = "https://example.com";
const uuid = "643f145c-f581-4032-8774-8c700c5e33a6";
const request = (body: object) => new Request(origin + "/staff/products/receipts", {
  method: "POST", headers: { origin }, body: JSON.stringify({ organizationId: "studio", ...body }),
});

function query(data: unknown) {
  const chain = {
    select: vi.fn(), eq: vi.fn(), ilike: vi.fn(), order: vi.fn(), limit: vi.fn(),
    maybeSingle: async () => ({ data, error: null }),
    then: (resolve: (value: object) => void) => resolve({ data, error: null }),
  };
  for (const step of [chain.select, chain.eq, chain.ilike, chain.order, chain.limit]) step.mockReturnValue(chain);
  return chain;
}

describe("product checkout staff routes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.auth.mockResolvedValue({ status: "ok", membership: { role: "STAFF", isActive: true, userId: "real" } });
    api.from.mockReturnValueOnce(query({ id: "org-uuid" }));
  });

  it("limits member search to active records in the staff organization", async () => {
    const members = query([{ id: uuid, full_name: "測試會員" }]);
    api.from.mockReturnValueOnce(members);
    const res = await GET(new Request(origin + "/api/staff/products/receipts?organizationId=studio&memberQuery=" + encodeURIComponent("測試")));
    expect(await res.json()).toEqual({ members: [{ id: uuid, name: "測試會員" }] });
    expect(members.eq).toHaveBeenCalledWith("organization_id", "org-uuid");
    expect(members.eq).toHaveBeenCalledWith("status", "ACTIVE");
    expect(members.limit).toHaveBeenCalledWith(20);
  });

  it("requires payment attestation and retains request ID across retries", async () => {
    const sale = { action: "settle", amountMinor: 500, requestId: uuid, customerId: uuid, locationId: "branch",
      method: "CASH", items: [{ productId: uuid, quantity: 1 }], actor: "forged" };
    expect((await POST(request(sale))).status).toBe(400);
    api.from.mockReturnValueOnce(query({ id: "org-uuid" })).mockReturnValueOnce(query({ id: "branch-uuid" }));
    api.rpc.mockResolvedValueOnce({ data: uuid });
    expect((await POST(request({ ...sale, paymentConfirmed: true }))).status).toBe(200);
    expect(api.rpc).toHaveBeenCalledWith("settle_standalone_product_checkout", expect.objectContaining({
      p_request: uuid, p_actor: "real", p_location: "branch-uuid",
    }));
  });

  it("blocks non-manager refund registration", async () => {
    const res = await POST(request({ action: "void", amountMinor: 500, transactionId: uuid,
      reason: "確認", refundConfirmed: true }));
    expect(res.status).toBe(403);
    expect(api.rpc).not.toHaveBeenCalled();
  });
});

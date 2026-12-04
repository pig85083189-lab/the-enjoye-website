// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/staff/products/route";

const api = vi.hoisted(() => ({
  membership: vi.fn(), from: vi.fn(), rpc: vi.fn(),
}));
vi.mock("@/lib/staff-auth/server", () => ({ getAuthenticatedStaffMembership: api.membership }));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({ from: api.from, rpc: api.rpc }),
}));

const origin = "https://example.com";
const productId = "643f145c-f581-4032-8774-8c700c5e33a6";
const post = (body: object, source = origin) => new Request(origin + "/api/staff/products", {
  method: "POST", headers: { origin: source }, body: JSON.stringify({ organizationId: "studio", ...body }),
});

function query(data: unknown) {
  const q = {
    select: vi.fn(), eq: vi.fn(), limit: vi.fn(), order: vi.fn(), insert: vi.fn(), update: vi.fn(),
    maybeSingle: vi.fn(async () => ({ data, error: null })),
    then: (resolve: (value: object) => void) => resolve({ data, error: null }),
  };
  for (const chain of [q.select, q.eq, q.limit, q.order, q.insert, q.update]) chain.mockReturnValue(q);
  return q;
}

describe("formal product management route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.membership.mockResolvedValue({ status: "ok", membership: { role: "MANAGER", userId: "verified-staff" } });
  });

  it("rejects foreign origins and blocks staff without management authority", async () => {
    expect((await POST(post({}, "https://other.example"))).status).toBe(403);
    expect(api.membership).not.toHaveBeenCalled();
    api.membership.mockResolvedValue({ status: "ok", membership: { role: "THERAPIST" } });
    expect((await POST(post({ action: "create" }))).status).toBe(403);
    expect(api.from).not.toHaveBeenCalled();
  });

  it("reads the formal organization catalog and maps stock branch IDs", async () => {
    const products = query([{ id: productId, name: "測試商品", price_minor: 500, tracks_inventory: false }]);
    const movements = query([{ id: "movement", location_id: "branch-uuid", product_id: productId, quantity_delta: 2 }]);
    api.from.mockReturnValueOnce(query({ id: "org-uuid" })).mockReturnValueOnce(products)
      .mockReturnValueOnce(query([{ id: "branch-uuid", app_id: "branch" }])).mockReturnValueOnce(movements);
    const result = await GET(new Request(origin + "/api/staff/products?organizationId=studio"));
    expect(await result.json()).toMatchObject({
      products: [{ id: productId, tracksInventory: false, priceMinor: 500 }],
      movements: [{ locationId: "branch", quantityDelta: 2 }],
    });
    expect(products.eq).toHaveBeenCalledWith("organization_id", "org-uuid");
    expect(movements.eq).toHaveBeenCalledWith("organization_id", "org-uuid");
  });

  it("scopes edits to the formal organization and supports disabling stock tracking", async () => {
    const products = query({ id: productId });
    api.from.mockReturnValueOnce(query({ id: "org-uuid" })).mockReturnValueOnce(products);
    const result = await POST(post({
      action: "edit", productId,
      product: { name: "活動商品", description: "", category: "", barcode: "", sku: "", priceMinor: 500,
        isActive: false, tracksInventory: false },
    }));
    expect(result.status).toBe(200);
    expect(products.update).toHaveBeenCalledWith(expect.objectContaining({ tracks_inventory: false, is_active: false }));
    expect(products.eq).toHaveBeenCalledWith("organization_id", "org-uuid");
    expect(products.eq).toHaveBeenCalledWith("id", productId);
  });

  it("passes a verified actor and location and one stable request key to the stock ledger", async () => {
    api.from.mockReturnValueOnce(query({ id: "org-uuid" })).mockReturnValueOnce(query({ id: "location-uuid" }));
    api.rpc.mockResolvedValue({ data: 4, error: null });
    const result = await POST(post({
      action: "stocktake", productId, locationId: "branch", quantity: 4, reason: "盤點",
      effectKey: "test-stocktake-request", actor: "forged-staff",
    }));
    expect(result.status).toBe(200);
    expect(api.rpc).toHaveBeenCalledWith("record_product_stock", expect.objectContaining({
      p_actor_id: "verified-staff", p_location_id: "location-uuid", p_organization_id: "org-uuid",
      p_effect_key: "test-stocktake-request",
    }));
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  membership: {
    status: "ok",
    membership: { role: "MANAGER", isActive: true, locationIds: ["loc-1"], userId: "staff-1" },
  } as { status: string; membership: { role: string; isActive: boolean; locationIds: string[]; userId: string } | null },
  touched: [] as string[],
  scopeArgs: [] as unknown[],
}));

vi.mock("@/lib/staff-auth/server", () => ({
  getAuthenticatedStaffMembership: async () => state.membership,
}));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  getBeautyOsFinanceConfigStatus: () => ({ configured: true, missing: [], keyRole: "service_role" }),
  createBeautyOsFinanceClient: () => ({
    from(table: string) {
      state.touched.push(table);
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "lt", "order"]) chain[m] = () => chain;
      chain.range = () => Promise.resolve({ data: [], error: null });
      return chain;
    },
  }),
}));
vi.mock("@/lib/commerce/production-transaction-history", () => ({
  resolveHistoryScope: async (_db: unknown, organizationId: string, allowed: readonly string[]) => {
    state.scopeArgs.push([organizationId, [...allowed]]);
    return {
      organizationId: "org-db",
      locations: [{ id: "loc-db-1", app_id: "loc-1", name: "主店" }],
      db: null,
    };
  },
}));

import { POST } from "./route";

function request(body: Record<string, unknown>) {
  return new Request("https://beauty.example/api/staff/finance/analytics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const valid = { organizationId: "org-the-enjoye", locationId: "loc-1", startYmd: "2026-12-01", endYmd: "2026-12-31" };

describe("finance analytics route permissions", () => {
  beforeEach(() => {
    state.membership = {
      status: "ok",
      membership: { role: "MANAGER", isActive: true, locationIds: ["loc-1"], userId: "staff-1" },
    };
    state.touched = [];
    state.scopeArgs = [];
  });

  it("allows MANAGER of the location and resolves app ids server-side", async () => {
    const response = await POST(request(valid));
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.period).toMatchObject({ startYmd: "2026-12-01", endYmd: "2026-12-31" });
    expect(json.appointments.availability).toBe("unavailable");
    expect(state.scopeArgs).toEqual([["org-the-enjoye", ["loc-1"]]]);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("rejects STAFF and other-location MANAGER before any table read", async () => {
    state.membership.membership!.role = "STAFF";
    expect((await POST(request(valid))).status).toBe(403);
    state.membership.membership!.role = "ACCOUNTANT";
    state.membership.membership!.locationIds = ["loc-2"];
    expect((await POST(request(valid))).status).toBe(403);
    expect(state.touched).toEqual([]);
    expect(state.scopeArgs).toEqual([]);
  });

  it("OWNER is not limited to membership locationIds", async () => {
    state.membership.membership!.role = "OWNER";
    state.membership.membership!.locationIds = [];
    expect((await POST(request(valid))).status).toBe(200);
    expect(state.scopeArgs).toEqual([["org-the-enjoye", []]]);
  });

  it("rejects invalid or over-long periods", async () => {
    expect((await POST(request({ ...valid, startYmd: "2026-02-30" }))).status).toBe(400);
    expect((await POST(request({ ...valid, startYmd: "2026-12-31", endYmd: "2026-12-01" }))).status).toBe(400);
    expect((await POST(request({ ...valid, startYmd: "2020-01-01", endYmd: "2026-12-31" }))).status).toBe(400);
    expect(state.touched).toEqual([]);
  });
});

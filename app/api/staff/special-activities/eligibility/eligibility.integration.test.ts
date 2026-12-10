import { expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const finance = vi.hoisted(() => vi.fn());
vi.mock("@/lib/staff-auth/server", () => ({ getAuthenticatedStaffMembership: auth }));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({ createBeautyOsFinanceClient: finance }));

import { GET, POST } from "./route";

const origin = "https://staff.example.test";
const endpoint = origin + "/api/staff/special-activities/eligibility";
const request = (overrides: object) => new Request(endpoint, {
  method: "POST", headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({
    customerId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", grantKey: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
    count: 1, reason: "隔離核發測試", ...overrides,
  }),
});

it("rejects direct grant calls for all three paid campaigns and test grants", async () => {
  for (const activityId of ["1f394965-143c-4c0d-a24c-74ba09ecd90b", "5dae009b-e979-4822-9d38-b282531e6e2b", "d2d3351d-116b-4e9c-983e-6d6a9b1684be"]) {
    expect((await POST(request({ activityId }))).status).toBe(403);
  }
  expect((await POST(request({ test: true, activityId: "cccccccc-cccc-4ccc-cccc-cccccccccccc" }))).status).toBe(403);
  expect(finance).not.toHaveBeenCalled();
});

it("rejects unauthorized access to the available manual campaigns list", async () => {
  auth.mockResolvedValue({ status: "ok", membership: { isActive: true, role: "BEAUTICIAN" } });
  expect((await GET(new Request(endpoint + "?manualActivities=1"))).status).toBe(403);
  expect(finance).not.toHaveBeenCalled();
});

// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { PATCH, POST } from "./route";

const fixture = vi.hoisted(() => ({
  auth: true,
  updates: [] as Record<string, unknown>[],
  current: null as Record<string, unknown> | null,
  frozen: true,
}));

vi.mock("@/lib/staff-auth/server", () => ({
  getAuthenticatedStaffMembership: async () => fixture.auth
    ? { status: "ok", membership: { isActive: true, role: "OWNER" } }
    : { status: "unauthenticated" },
}));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({
    from: () => {
      const query = {
        eq: () => query,
        neq: () => query,
        select: () => query,
        update: (values: Record<string, unknown>) => {
          fixture.updates.push(values);
          return query;
        },
        maybeSingle: async () => ({
          data: fixture.updates.at(-1) ?? fixture.current,
          error: null,
        }),
        limit: async () => ({ data: fixture.frozen ? [{ id: "existing-prize" }] : [], error: null }),
      };
      return query;
    },
  }),
}));

const activity = "e8530f97-244c-4b12-ba79-7309230ce9a7";
const path = (i: number) => `62bd49b6-a4c3-4da1-b53e-4746923685f1/00000000-0000-0000-0000-${String(i).padStart(12, "0")}.jpg`;
const draft = {
  title: "冬季活動",
  subtitle: "",
  button: "",
  prizes: "",
  rules: "草稿規則",
  color: "#8D1927",
  count: 9,
  columns: 3,
  cover: path(1),
};
function request(method: string, fields: object) {
  return new Request("https://example.test/api/staff/special-activities", {
    method,
    headers: { origin: "https://example.test", "Content-Type": "application/json" },
    body: JSON.stringify({ id: activity, updated_at: "version", ...fields }),
  });
}

beforeEach(() => {
  fixture.auth = true;
  fixture.frozen = true;
  fixture.updates.length = 0;
  fixture.current = null;
});

it("keeps existing single-cover designs and uses five seconds by default", async () => {
  expect((await POST(request("POST", { draft }))).status).toBe(200);
  expect(fixture.updates[0]).toMatchObject({ draft: { cover: path(1), coverSlides: [], coverSeconds: 5 } });
});

it("persists up to ten ordered slides and publishes them without changing frozen rules or draw flags", async () => {
  const coverSlides = Array.from({ length: 10 }, (_, i) => path(10 - i));
  expect((await POST(request("POST", { draft: { ...draft, coverSlides, coverSeconds: 7 } }))).status).toBe(200);
  const saved = fixture.updates.pop()!.draft;
  fixture.current = {
    status: "published", draft: saved,
    published_design: { title: "Previous", cover: path(99), rules: "正式規則", drawEnabled: true, prizePool: [{ name: "正式獎項" }] },
  };
  expect((await PATCH(request("PATCH", { status: "published" }))).status).toBe(200);
  expect(fixture.updates).toHaveLength(1);
  expect(fixture.updates[0]).toMatchObject({
    published_design: { title: "冬季活動", cover: path(1), coverSlides, coverSeconds: 7, rules: "正式規則", drawEnabled: true, prizePool: [{ name: "正式獎項" }] },
  });
});

it.each([
  { coverSlides: Array.from({ length: 11 }, (_, i) => path(i)) },
  { coverSlides: [path(1), path(1)] },
  { coverSlides: ["https://outside.example/slide.jpg"] },
  { coverSlides: [path(1).replace(".jpg", ".mp4")] },
  { coverSeconds: 0 },
  { coverSeconds: 2.5 },
  { coverSeconds: 61 },
])("rejects invalid media settings without writing", async overrides => {
  expect((await POST(request("POST", { draft: { ...draft, ...overrides } }))).status).toBe(400);
  expect(fixture.updates).toHaveLength(0);
});

it("rejects an unauthorized save and publish", async () => {
  fixture.auth = false;
  expect((await POST(request("POST", { draft }))).status).toBe(403);
  expect((await PATCH(request("PATCH", { status: "published" }))).status).toBe(403);
  expect(fixture.updates).toHaveLength(0);
});

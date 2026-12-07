// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const fixtures = vi.hoisted(() => ({
  role: "MANAGER",
  active: true,
  targets: [] as string[],
  missingMedia: false,
  row: null as Record<string, unknown> | null,
  lastTable: "",
  targetFilters: {} as Record<string, string>,
}));
vi.mock("@/lib/staff-auth/server", () => ({
  getAuthenticatedStaffMembership: async () => ({
    status: "ok", membership: { role: fixtures.role, isActive: fixtures.active },
  }),
}));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({
    storage: { from: (bucket: string) => ({
      createSignedUrls: async (paths: string[]) => ({
        data: paths.map(path => ({ path, signedUrl: fixtures.missingMedia || bucket !== "special-activity-media" ? null : "signed" })),
      }),
    }) },
    from: (table: string) => {
      fixtures.lastTable = table;
      const filters: Record<string, string> = {};
      let write: Record<string, unknown> | null = null;
      const apply = () => {
        if (write && (filters.revision === undefined || fixtures.row?.revision === filters.revision)) {
          if (filters.revision === undefined && fixtures.row) return { error: { code: "23505" } };
          fixtures.row = { ...fixtures.row, ...write };
        } else if (write) return { data: null };
        if (!fixtures.row) return { data: null };
        const { draft, revision, published_at } = fixtures.row;
        return { data: { draft, revision, published_at } };
      };
      const query = {
        select: () => query,
        eq: (key: string, value: string) => { filters[key] = value; return query; },
        in: async (_key: string, values: string[]) => {
          fixtures.targetFilters = filters;
          return { data: fixtures.targets.filter(id => values.includes(id)).map(id => ({ id })) };
        },
        insert: (value: Record<string, unknown>) => { write = value; return query; },
        update: (value: Record<string, unknown>) => { write = value; return query; },
        single: async () => apply(),
        maybeSingle: async () => apply(),
      };
      return query;
    },
  }),
}));

const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const target = "00000000-0000-0000-0000-000000000099";
const image = (index: number) => ({ path: `${org}/00000000-0000-0000-0000-${String(index).padStart(12, "0")}.jpg`, activityId: null });
const post = (changes: object = {}, origin = "https://example.test") => POST(new Request(
  "https://example.test/api/staff/special-activities/overview-carousel",
  { method: "POST", headers: { origin }, body: JSON.stringify({ action: "save", revision: null, seconds: 5, slides: [image(1)], ...changes }) },
));

beforeEach(() => {
  fixtures.role = "MANAGER";
  fixtures.active = true;
  fixtures.targets = [target];
  fixtures.missingMedia = false;
  fixtures.row = null;
  fixtures.lastTable = "";
  fixtures.targetFilters = {};
});

it("defaults to an empty five-second overview, publishes separately and preserves the published ordering during later saves", async () => {
  expect(await (await GET()).json()).toMatchObject({ draft: { slides: [], seconds: 5 }, revision: null });
  const slides = [image(2), { ...image(1), activityId: target }];
  const save = await (await post({ slides, seconds: 7 })).json();
  expect(fixtures.row?.published).toBeUndefined();
  expect(fixtures.targetFilters).toEqual({ organization_id: org, status: "published" });
  const published = await post({ action: "publish", slides, seconds: 7, revision: save.revision });
  expect(published.status).toBe(200);
  const next = await published.json();
  expect(fixtures.row?.published).toEqual({ slides, seconds: 7 });
  expect(fixtures.lastTable).toBe("special_activity_overview_carousels");
  expect((await post({ slides: [image(3)], revision: next.revision })).status).toBe(200);
  expect(fixtures.row?.published).toEqual({ slides, seconds: 7 });
  expect((await post({ revision: next.revision })).status).toBe(409);
  const clear = await post({ action: "publish", slides: [], revision: fixtures.row?.revision });
  expect(clear.status).toBe(200);
  expect(fixtures.row?.published).toEqual({ slides: [], seconds: 5 });
});

it("denies other roles, inactive users and cross-origin writes", async () => {
  fixtures.role = "STAFF";
  expect((await GET()).status).toBe(403);
  expect((await post()).status).toBe(403);
  fixtures.role = "OWNER";
  fixtures.active = false;
  expect((await post()).status).toBe(403);
  fixtures.active = true;
  expect((await post({}, "https://unrelated.test")).status).toBe(403);
  expect(fixtures.row).toBeNull();
});

it.each([
  { slides: Array.from({ length: 11 }, (_, i) => image(i)) },
  { slides: [image(1), image(1)] },
  { slides: [{ path: "https://external.test/image.jpg", activityId: null }] },
  { slides: [{ ...image(1), activityId: "https://external.test" }] },
  { seconds: 61 },
])("rejects invalid slide configuration", async input => {
  expect((await post(input)).status).toBe(400);
  expect(fixtures.row).toBeNull();
});

it("rejects unpublished or cross-organization targets and missing media at publish", async () => {
  fixtures.targets = [];
  expect((await post({ slides: [{ ...image(1), activityId: target }] })).status).toBe(400);
  fixtures.missingMedia = true;
  expect((await post({ action: "publish" })).status).toBe(400);
  expect(fixtures.row).toBeNull();
});

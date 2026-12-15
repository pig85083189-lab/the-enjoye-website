import { describe, expect, it } from "vitest";
import {
  costSubjectAppIdFor,
  costSubjectTypeForKind,
  costVersionKindLabel,
  filterCostCatalogItems,
  makeCostCatalogItem,
} from "./cost-catalog";
import {
  loadCostCatalog,
  type CostCatalogDb,
  type CostCatalogQueryBuilder,
} from "./cost-catalog-server";
import { parseSaveCostInput } from "./smart-settings";

describe("cost catalog subject mapping", () => {
  it("maps add-ons to CUSTOM with booking-addon reference (no ADDON type)", () => {
    expect(costSubjectTypeForKind("ADDON")).toBe("CUSTOM");
    expect(costSubjectAppIdFor("ADDON", "addon-1")).toBe("booking-addon:addon-1");
    const parsed = parseSaveCostInput({
      subjectType: costSubjectTypeForKind("ADDON"),
      subjectId: null,
      subjectAppId: costSubjectAppIdFor("ADDON", "addon-1"),
      nameSnapshot: "頭皮放鬆加購",
      unitCostMinor: 300,
      consumablesMinor: 50,
      effectiveFrom: "2026-12-15",
    });
    expect(parsed.subjectType).toBe("CUSTOM");
    expect(parsed.subjectAppId).toBe("booking-addon:addon-1");
  });

  it("keeps service app_id / product id / package id as subjectAppId", () => {
    expect(costSubjectAppIdFor("SERVICE", "svc-facial")).toBe("svc-facial");
    expect(costSubjectAppIdFor("PRODUCT", "prod-uuid")).toBe("prod-uuid");
    expect(costSubjectAppIdFor("PACKAGE", "pkg-uuid")).toBe("pkg-uuid");
    expect(costSubjectTypeForKind("SERVICE")).toBe("SERVICE");
    expect(costSubjectTypeForKind("PRODUCT")).toBe("PRODUCT");
    expect(costSubjectTypeForKind("PACKAGE")).toBe("PACKAGE");
  });

  it("labels saved CUSTOM add-on costs as 加購 and other CUSTOM as 其他", () => {
    expect(
      costVersionKindLabel({ subjectType: "CUSTOM", subjectAppId: "booking-addon:x" }),
    ).toBe("加購");
    expect(costVersionKindLabel({ subjectType: "CUSTOM", subjectAppId: "手打" })).toBe(
      "其他",
    );
    expect(costVersionKindLabel({ subjectType: "SERVICE", subjectAppId: "svc-1" })).toBe(
      "課程/療程",
    );
  });

  it("searches by name and code, case-insensitive", () => {
    const items = [
      makeCostCatalogItem({ kind: "PRODUCT", id: "p1", name: "精油", code: "OIL-01" })!,
      makeCostCatalogItem({ kind: "PRODUCT", id: "p2", name: "面膜", code: "MASK-02" })!,
    ];
    expect(filterCostCatalogItems(items, "oil").map((i) => i.id)).toEqual(["p1"]);
    expect(filterCostCatalogItems(items, "面").map((i) => i.id)).toEqual(["p2"]);
    expect(filterCostCatalogItems(items, "")).toHaveLength(2);
    expect(filterCostCatalogItems(items, "不存在")).toHaveLength(0);
  });

  it("drops rows without id or name (e.g. service without app_id)", () => {
    expect(makeCostCatalogItem({ kind: "SERVICE", id: "", name: "課程" })).toBeNull();
    expect(makeCostCatalogItem({ kind: "SERVICE", id: "svc-1", name: " " })).toBeNull();
  });
});

/** Minimal chainable fake recording eq filters per table. */
function fakeDb(
  tables: Record<string, Record<string, unknown>[] | { error: { message: string; code: string } }>,
  calls: Array<{ table: string; filters: Record<string, string> }> = [],
): CostCatalogDb {
  return {
    from(table: string) {
      return {
        select() {
          const filters: Record<string, string> = {};
          const builder: CostCatalogQueryBuilder = {
            eq(column, value) {
              filters[column] = value;
              return builder;
            },
            order: () => builder,
            limit: () => builder,
            then(resolve) {
              calls.push({ table, filters: { ...filters } });
              const rows = tables[table];
              if (!rows) {
                return Promise.resolve({
                  data: null,
                  error: { message: `table ${table} missing`, code: "PGRST205" },
                }).then(resolve);
              }
              if (!Array.isArray(rows)) {
                return Promise.resolve({ data: null, error: rows.error }).then(resolve);
              }
              const data = rows.filter((row) =>
                Object.entries(filters).every(([key, value]) => String(row[key]) === value),
              );
              return Promise.resolve({ data, error: null }).then(resolve);
            },
          };
          return builder;
        },
      };
    },
  };
}

const bookingTables = {
  organizations: [{ id: "org-db-1", app_id: "org-the-enjoye" }],
  services: [
    {
      id: "svc-db-1",
      app_id: "svc-facial",
      organization_id: "org-db-1",
      name: "臉部護理",
      price_minor: 1800,
      is_active: true,
    },
    {
      id: "svc-db-2",
      app_id: null,
      organization_id: "org-db-1",
      name: "無代碼課程",
      price_minor: 1000,
      is_active: true,
    },
    {
      id: "svc-db-3",
      app_id: "svc-other",
      organization_id: "org-db-2",
      name: "別店課程",
      price_minor: 1000,
      is_active: true,
    },
  ],
  booking_addons: [
    {
      id: "addon-1",
      organization_id: "org-db-1",
      name: "頭皮放鬆",
      price_twd: 500,
      is_active: true,
      sort_order: 1,
    },
  ],
};

const financeTables = {
  organizations: [{ id: "fin-org-1", app_id: "org-the-enjoye" }],
  products: [
    {
      id: "prod-1",
      organization_id: "fin-org-1",
      name: "精油",
      sku: "OIL-01",
      price_minor: 1200,
      is_active: true,
    },
  ],
  package_definitions: [
    {
      id: "pkg-1",
      organization_id: "fin-org-1",
      name: "臉部套票",
      session_count: 10,
      price_minor: 15000,
      is_active: true,
    },
  ],
};

describe("loadCostCatalog", () => {
  it("reads org-scoped services/addons from Booking and products/packages from Finance", async () => {
    const bookingCalls: Array<{ table: string; filters: Record<string, string> }> = [];
    const payload = await loadCostCatalog({
      organizationId: "org-the-enjoye",
      booking: fakeDb(bookingTables, bookingCalls),
      finance: fakeDb(financeTables),
    });
    expect(payload.availability).toBe("ready");
    // Other organization's service and the app_id-less service are excluded.
    expect(payload.sections.SERVICE.items.map((i) => i.subjectAppId)).toEqual([
      "svc-facial",
    ]);
    expect(payload.sections.SERVICE.items[0]).toMatchObject({
      name: "臉部護理",
      subjectType: "SERVICE",
      priceMinor: 1800,
    });
    expect(payload.sections.ADDON.items[0]).toMatchObject({
      name: "頭皮放鬆",
      subjectType: "CUSTOM",
      subjectAppId: "booking-addon:addon-1",
      priceMinor: 500,
    });
    expect(payload.sections.PRODUCT.items[0]).toMatchObject({
      name: "精油",
      code: "OIL-01",
      subjectType: "PRODUCT",
      subjectAppId: "prod-1",
    });
    expect(payload.sections.PACKAGE.items[0]).toMatchObject({
      name: "臉部套票",
      subjectType: "PACKAGE",
      subjectAppId: "pkg-1",
      unitsPerPackage: 10,
    });
    expect(
      bookingCalls
        .filter((call) => call.table === "services")
        .every((call) => call.filters.organization_id === "org-db-1"),
    ).toBe(true);
  });

  it("reports a failed section with its real reason, not as empty", async () => {
    const payload = await loadCostCatalog({
      organizationId: "org-the-enjoye",
      booking: fakeDb({
        ...bookingTables,
        booking_addons: { error: { message: "permission denied", code: "42501" } },
      }),
      finance: fakeDb(financeTables),
    });
    expect(payload.availability).toBe("ready");
    expect(payload.sections.ADDON.availability).toBe("unavailable");
    expect(payload.sections.ADDON.message).toContain("42501");
    expect(payload.sections.ADDON.message).toContain("permission denied");
    expect(payload.sections.SERVICE.availability).toBe("ready");
  });

  it("missing clients make only their sections unavailable", async () => {
    const payload = await loadCostCatalog({
      organizationId: "org-the-enjoye",
      booking: null,
      finance: fakeDb(financeTables),
    });
    expect(payload.sections.SERVICE.availability).toBe("unavailable");
    expect(payload.sections.ADDON.availability).toBe("unavailable");
    expect(payload.sections.PRODUCT.availability).toBe("ready");
  });

  it("unknown organization fails closed per database", async () => {
    const payload = await loadCostCatalog({
      organizationId: "org-unknown",
      booking: fakeDb(bookingTables),
      finance: fakeDb(financeTables),
    });
    expect(payload.availability).toBe("unavailable");
    for (const section of Object.values(payload.sections)) {
      expect(section.availability).toBe("unavailable");
      expect(section.items).toHaveLength(0);
      expect(section.message).toBeTruthy();
    }
  });
});

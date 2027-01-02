/**
 * Phase 4.7 — Navigation / IA resolve helpers (no full UI snapshots).
 */
import { describe, expect, it } from "vitest";
import {
  CANONICAL_CALENDAR_HREF,
  CANONICAL_FINANCE_REPORTS_HREF,
  LEGACY_APPOINTMENTS_HREF,
  LEGACY_REPORTS_HREF,
  MOBILE_MORE_HREF,
  NAVIGATION_ITEMS,
} from "@/lib/navigation/config";
import {
  getMobilePrimaryItems,
  getMobilePrimaryNavCount,
  getMoreHubItems,
  getVisibleNavigationItems,
  isNavItemVisibleForRole,
  resolveActiveNavId,
  shouldUseLeaveGuard,
} from "@/lib/navigation/resolve";
import {
  canAccessLocation,
  canAccessOrganization,
} from "@/lib/tenant/access";
import {
  LOC_ENJOYE_PRIMARY_ID,
  LOC_LUMIERE_PRIMARY_ID,
  ORG_ENJOYE_ID,
  ORG_LUMIERE_ID,
} from "@/lib/tenant/constants";
import {
  persistCurrentLocation,
  persistOrganizationId,
} from "@/lib/tenant/organization-store";

describe("active route resolution", () => {
  it("resolves today and customers", () => {
    expect(resolveActiveNavId("/staff/today")).toBe("today");
    expect(resolveActiveNavId("/staff/customers")).toBe("customers");
    expect(resolveActiveNavId("/staff/customers/demo-001")).toBe("customers");
  });

  it("maps legacy appointments to calendar canonical", () => {
    expect(LEGACY_APPOINTMENTS_HREF).toBe("/staff/appointments");
    expect(CANONICAL_CALENDAR_HREF).toBe("/staff/calendar");
    expect(resolveActiveNavId("/staff/appointments")).toBe("calendar");
    expect(resolveActiveNavId("/staff/calendar")).toBe("calendar");
  });

  it("treatments workspace activates treatments parent", () => {
    expect(resolveActiveNavId("/staff/treatments")).toBe("treatments");
    expect(resolveActiveNavId("/staff/treatments/new")).toBe("treatments");
    expect(resolveActiveNavId("/staff/treatments/treatment-seed-001")).toBe(
      "treatments",
    );
  });

  it("settings nested routes activate settings", () => {
    expect(resolveActiveNavId("/staff/settings")).toBe("settings");
    expect(resolveActiveNavId("/staff/settings/organization")).toBe("settings");
    expect(resolveActiveNavId("/staff/settings/locations")).toBe("settings");
    expect(resolveActiveNavId("/staff/settings/line")).toBe("settings");
  });

  it("LINE broadcast center is a system route for owners", () => {
    expect(resolveActiveNavId("/staff/line")).toBe("line");
    expect(isNavItemVisibleForRole(NAVIGATION_ITEMS.find((i) => i.id === "line")!, "OWNER")).toBe(
      true,
    );
    for (const role of ["MANAGER", "STAFF", "RECEPTIONIST", "ACCOUNTANT"] as const) {
      expect(isNavItemVisibleForRole(NAVIGATION_ITEMS.find((i) => i.id === "line")!, role)).toBe(
        false,
      );
    }
  });

  it("LINE automations is a distinct Owner-only route", () => {
    expect(resolveActiveNavId("/staff/line/automations")).toBe("line-automations");
    expect(resolveActiveNavId("/staff/line/automations/history")).toBe("line-automations");
    expect(resolveActiveNavId("/staff/line/automations/lab")).toBe("line-automations");
    expect(resolveActiveNavId("/staff/line")).toBe("line");
    expect(
      isNavItemVisibleForRole(NAVIGATION_ITEMS.find((i) => i.id === "line-automations")!, "OWNER"),
    ).toBe(true);
    for (const role of ["MANAGER", "STAFF", "RECEPTIONIST", "ACCOUNTANT"] as const) {
      expect(
        isNavItemVisibleForRole(NAVIGATION_ITEMS.find((i) => i.id === "line-automations")!, role),
      ).toBe(false);
    }
  });

  it("finance cluster is nested under sales and collapsed in More", () => {
    expect(resolveActiveNavId("/staff/finance")).toBe("finance");
    expect(resolveActiveNavId("/staff/finance/income")).toBe("finance-income");
    expect(resolveActiveNavId("/staff/finance/expenses")).toBe("finance-expenses");
    expect(resolveActiveNavId("/staff/finance/reports")).toBe("finance-reports");
    const more = getMoreHubItems("OWNER").map((item) => item.id);
    expect(more).toContain("finance");
    expect(more).not.toContain("finance-income");
    expect(getMobilePrimaryNavCount("OWNER")).toBeLessThanOrEqual(4);
  });

  it("has one canonical 營運報表 entry and maps the legacy route to it", () => {
    expect(LEGACY_REPORTS_HREF).toBe("/staff/reports");
    expect(CANONICAL_FINANCE_REPORTS_HREF).toBe("/staff/finance/reports");
    // No nav entry points at the legacy local-only report anymore.
    expect(NAVIGATION_ITEMS.some((i) => i.href === LEGACY_REPORTS_HREF)).toBe(false);
    const reportEntries = NAVIGATION_ITEMS.filter((i) => i.label === "營運報表");
    expect(reportEntries.map((i) => i.id)).toEqual(["finance-reports"]);
    expect(reportEntries[0].href).toBe(CANONICAL_FINANCE_REPORTS_HREF);
    expect(reportEntries[0].cluster).toBe("finance");
    // Finance four entries, in order.
    expect(
      NAVIGATION_ITEMS.filter((i) => i.cluster === "finance").map((i) => i.label),
    ).toEqual(["營運總覽", "收入紀錄", "支出記帳", "營運報表"]);
    // Legacy URL (bookmarks) highlights the canonical entry.
    expect(resolveActiveNavId("/staff/reports")).toBe("finance-reports");
    expect(resolveActiveNavId("/staff/reports/")).toBe("finance-reports");
    // STAFF / RECEPTIONIST never see whole-store finance reports.
    for (const role of ["STAFF", "RECEPTIONIST"] as const) {
      expect(getVisibleNavigationItems(role).map((i) => i.id)).not.toContain(
        "finance-reports",
      );
    }
    for (const role of ["OWNER", "MANAGER", "ACCOUNTANT"] as const) {
      expect(getVisibleNavigationItems(role).map((i) => i.id)).toContain(
        "finance-reports",
      );
    }
  });

  it("more hub resolves as more", () => {
    expect(resolveActiveNavId(MOBILE_MORE_HREF)).toBe("more");
  });
});

describe("mobile primary navigation", () => {
  it("keeps primary tabs ≤ 4 for STAFF", () => {
    expect(getMobilePrimaryNavCount("STAFF")).toBeLessThanOrEqual(4);
    expect(getMobilePrimaryItems("STAFF").map((i) => i.id)).toEqual([
      "today",
      "calendar",
      "customers",
    ]);
  });

  it("More hub excludes primary destinations", () => {
    const more = getMoreHubItems("STAFF");
    expect(more.some((i) => i.id === "today")).toBe(false);
    expect(more.some((i) => i.id === "checkout" || i.id === "treatments")).toBe(
      true,
    );
  });
});

describe("role-aware visibility", () => {
  it("hides Staff and Settings from STAFF role", () => {
    const ids = getVisibleNavigationItems("STAFF").map((i) => i.id);
    expect(ids).not.toContain("staff");
    expect(ids).not.toContain("settings");
    expect(ids).not.toContain("reports");
    expect(ids).not.toContain("finance-reports");
    expect(ids).not.toContain("line");
    expect(ids).not.toContain("line-automations");
    expect(ids).not.toContain("line-ai-customer-service");
  });

  it("shows Staff and Settings for OWNER", () => {
    const ids = getVisibleNavigationItems("OWNER").map((i) => i.id);
    expect(ids).toContain("staff");
    expect(ids).toContain("settings");
    expect(ids).not.toContain("reports");
    expect(ids).toContain("finance-reports");
    expect(ids).toContain("line");
    expect(ids).toContain("line-automations");
    expect(ids).toContain("line-ai-customer-service");
    expect(resolveActiveNavId("/staff/line/ai-customer-service")).toBe(
      "line-ai-customer-service",
    );
  });

  it("shows Staff to OWNER and MANAGER and hides it from other roles", () => {
    expect(getVisibleNavigationItems("OWNER").map((item) => item.id)).toContain("staff");
    expect(getVisibleNavigationItems("MANAGER").map((item) => item.id)).toContain("staff");
    for (const role of ["STAFF", "RECEPTIONIST", "ACCOUNTANT"] as const) {
      expect(getVisibleNavigationItems(role).map((item) => item.id)).not.toContain("staff");
    }
  });

  it("RECEPTIONIST can see checkout but not treatments list by role gate", () => {
    expect(isNavItemVisibleForRole(
      NAVIGATION_ITEMS.find((i) => i.id === "checkout")!,
      "RECEPTIONIST",
    )).toBe(true);
    expect(isNavItemVisibleForRole(
      NAVIGATION_ITEMS.find((i) => i.id === "treatments")!,
      "RECEPTIONIST",
    )).toBe(false);
  });
});

describe("leave guard helper", () => {
  it("flags treatment routes", () => {
    expect(shouldUseLeaveGuard("/staff/treatments/new")).toBe(true);
    expect(shouldUseLeaveGuard("/staff/today")).toBe(false);
  });
});

describe("org/location switch still fail-closed (4.5B regression)", () => {
  it("rejects cross-org location and unauthorized org", () => {
    expect(canAccessLocation(ORG_ENJOYE_ID, LOC_LUMIERE_PRIMARY_ID)).toBe(false);
    expect(persistCurrentLocation(ORG_ENJOYE_ID, LOC_LUMIERE_PRIMARY_ID)).toBe(
      false,
    );
    expect(canAccessOrganization("nobody", ORG_ENJOYE_ID)).toBe(false);
    expect(persistOrganizationId(ORG_LUMIERE_ID, "nobody")).toBe(false);
    expect(persistOrganizationId(ORG_ENJOYE_ID, "staff-001")).toBe(true);
    expect(persistCurrentLocation(ORG_ENJOYE_ID, LOC_ENJOYE_PRIMARY_ID)).toBe(
      true,
    );
  });
});

describe("catalog completeness", () => {
  it("has unique ids and hrefs", () => {
    const ids = NAVIGATION_ITEMS.map((i) => i.id);
    const hrefs = NAVIGATION_ITEMS.map((i) => i.href);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});

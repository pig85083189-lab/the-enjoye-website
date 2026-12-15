import { afterEach, describe, expect, it } from "vitest";
import { buildStaffProfileUpdate } from "@/lib/staff-auth/staff-profile-update";
import {
  hydrateRemoteMemberships,
  listMemberships,
  resetHydratedRemoteMembershipsForTests,
} from "@/lib/staff-auth/membership-query";
import { MEMBERSHIP_OVERRIDES_STORAGE_KEY } from "@/lib/tenant/constants";
import type { StaffMembership } from "@/types/saas";

const target: StaffMembership = {
  id: "mem-yixin",
  organizationId: "org-the-enjoye",
  userId: "staff-yixin",
  authUserId: "auth-yixin",
  email: "yixin@example.com",
  locationIds: ["loc-main"],
  role: "STAFF",
  displayName: "宜欣",
  phone: "0900000000",
  title: "美容師",
  isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

function build(patch: Parameters<typeof buildStaffProfileUpdate>[0]["patch"], actor = "mem-owner") {
  return buildStaffProfileUpdate({
    target,
    patch,
    actorMembershipId: actor,
    allowedLocationIds: ["loc-main", "loc-2"],
  });
}

describe("buildStaffProfileUpdate", () => {
  it("promotes STAFF to MANAGER for the cloud row (LINE list source)", () => {
    const result = build({ displayName: "宜欣", role: "MANAGER", locationIds: ["loc-main"] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.membership.role).toBe("MANAGER");
  });

  it("preserves identity fields so a profile edit cannot rebind login/org", () => {
    const result = build({ role: "ACCOUNTANT" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.membership.id).toBe(target.id);
      expect(result.membership.userId).toBe(target.userId);
      expect(result.membership.authUserId).toBe(target.authUserId);
      expect(result.membership.email).toBe(target.email);
      expect(result.membership.organizationId).toBe(target.organizationId);
      expect(result.membership.createdAt).toBe(target.createdAt);
    }
  });

  it("rejects blank name, unknown role, empty/foreign locations", () => {
    expect(build({ displayName: "  " }).ok).toBe(false);
    expect(build({ role: "BEAUTICIAN" as never }).ok).toBe(false);
    expect(build({ locationIds: [] }).ok).toBe(false);
    expect(build({ locationIds: ["loc-other-org"] }).ok).toBe(false);
  });

  it("blocks self demotion and self deactivation", () => {
    expect(build({ role: "STAFF" }, target.id).ok).toBe(true); // same role
    const owner = { ...target, role: "OWNER" as const };
    const demote = buildStaffProfileUpdate({
      target: owner,
      patch: { role: "MANAGER" },
      actorMembershipId: owner.id,
      allowedLocationIds: ["loc-main"],
    });
    expect(demote.ok).toBe(false);
    expect(build({ isActive: false }, target.id).ok).toBe(false);
  });

  it("allows deactivating another employee", () => {
    const result = build({ isActive: false });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.membership.isActive).toBe(false);
  });
});

describe("membership merge authority", () => {
  afterEach(() => {
    resetHydratedRemoteMembershipsForTests();
    localStorage.clear();
  });

  it("cloud role wins over a stale browser overlay (LINE list source)", () => {
    // Stale local-only edit left MANAGER in the overlay; cloud still STAFF.
    localStorage.setItem(
      MEMBERSHIP_OVERRIDES_STORAGE_KEY,
      JSON.stringify({ [target.id]: { ...target, role: "MANAGER", isActive: false } }),
    );
    hydrateRemoteMemberships([{ ...target, role: "STAFF", isActive: true }]);
    const row = listMemberships(target.organizationId).find((m) => m.id === target.id);
    expect(row?.role).toBe("STAFF");
    expect(row?.isActive).toBe(true);
  });

  it("after cloud promotion, employee page and LINE list agree on MANAGER", () => {
    localStorage.setItem(
      MEMBERSHIP_OVERRIDES_STORAGE_KEY,
      JSON.stringify({ [target.id]: { ...target, role: "STAFF" } }),
    );
    hydrateRemoteMemberships([{ ...target, role: "MANAGER" }]);
    const row = listMemberships(target.organizationId).find((m) => m.id === target.id);
    expect(row?.role).toBe("MANAGER");
  });
});

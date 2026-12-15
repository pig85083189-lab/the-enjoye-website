import type { StaffMembership, StaffRole } from "@/types/saas";

/**
 * Employee profile edits (name / role / locations / active) must land in the
 * cloud `staff_auth_memberships` row — the same row the LINE binding list and
 * manager-approval checks read. Writing only the browser overlay made the
 * employee page show the new role while LINE kept showing the old one.
 *
 * This pure helper merges a narrow patch onto the DB row, preserving every
 * identity field (id, userId, authUserId, email, phone, title, createdAt,
 * organizationId) so a profile edit can never rebind a login or move an
 * employee to another organization.
 */

export const STAFF_PROFILE_ROLES: readonly StaffRole[] = [
  "OWNER",
  "MANAGER",
  "STAFF",
  "RECEPTIONIST",
  "ACCOUNTANT",
];

export interface StaffProfilePatch {
  displayName?: string;
  role?: StaffRole;
  locationIds?: string[];
  isActive?: boolean;
}

export type StaffProfileUpdateResult =
  | { ok: true; membership: StaffMembership }
  | { ok: false; message: string };

export function buildStaffProfileUpdate(input: {
  target: StaffMembership;
  patch: StaffProfilePatch;
  /** Membership id of the acting manager/owner, for self-protection guards. */
  actorMembershipId: string;
  /** Location ids that belong to the target organization. */
  allowedLocationIds: readonly string[];
}): StaffProfileUpdateResult {
  const { target, patch } = input;

  const displayName =
    patch.displayName === undefined ? target.displayName : patch.displayName.trim();
  if (!displayName) return { ok: false, message: "員工姓名不可空白" };
  if (displayName.length > 60) return { ok: false, message: "員工姓名太長" };

  const role = patch.role ?? target.role;
  if (!STAFF_PROFILE_ROLES.includes(role)) {
    return { ok: false, message: "角色不正確，請重新選擇" };
  }

  const locationIds = patch.locationIds
    ? [...new Set(patch.locationIds.map((id) => id.trim()).filter(Boolean))]
    : [...target.locationIds];
  if (locationIds.length === 0) {
    return { ok: false, message: "請至少選擇一間分店" };
  }
  const allowed = new Set(input.allowedLocationIds);
  if (allowed.size > 0 && locationIds.some((id) => !allowed.has(id))) {
    return { ok: false, message: "分店不屬於目前店家" };
  }

  const isActive = patch.isActive ?? target.isActive;

  // Self-protection: an owner must not demote or deactivate their own row and
  // lock the store out of staff management / manager LINE approval.
  if (target.id === input.actorMembershipId) {
    if (role !== target.role) {
      return { ok: false, message: "無法變更自己目前登入帳號的角色" };
    }
    if (!isActive) {
      return { ok: false, message: "無法停用自己目前登入帳號" };
    }
  }

  return {
    ok: true,
    membership: {
      ...target,
      displayName,
      role,
      locationIds,
      isActive,
    },
  };
}

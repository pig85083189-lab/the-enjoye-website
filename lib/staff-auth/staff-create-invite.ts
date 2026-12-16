/**
 * Owner create → optional login invite. Operational Staff CREATE stays first.
 * Invite send remains fail-closed at the server action.
 */

import { isValidStaffEmail } from "@/lib/staff-auth/email";
import type { StaffOnboardingSubmitPath } from "@/lib/staff/staff-create-surface-derived";
import type { StaffRole } from "@/types/saas";

export function shouldOfferStaffCreateInvite(input: {
  actorRole: StaffRole | undefined;
  submitPath: StaffOnboardingSubmitPath;
}): boolean {
  return input.actorRole === "OWNER" && input.submitPath === "write";
}

export function defaultStaffCreateInviteChecked(input: {
  actorRole: StaffRole | undefined;
  submitPath: StaffOnboardingSubmitPath;
}): boolean {
  return shouldOfferStaffCreateInvite(input);
}

export function validateStaffCreateInviteSelection(input: {
  sendInvite: boolean;
  email: string;
}): string | null {
  if (!input.sendInvite) return null;
  if (!isValidStaffEmail(input.email)) {
    return "建立登入帳號需要有效的 Email";
  }
  return null;
}

export function formatStaffCreateInviteNotice(input: {
  invite: {
    ok: boolean;
    reason?: string;
    message: string;
  } | null;
}): string {
  if (!input.invite) return "員工已建立";
  if (input.invite.ok) {
    return `員工已建立，${input.invite.message}`;
  }
  if (input.invite.reason === "invite_send_closed") {
    return "員工已建立。登入帳號尚未開放建立。";
  }
  if (input.invite.reason === "pilot_disabled") {
    return "員工已建立。登入帳號建立功能尚未開啟。";
  }
  if (
    input.invite.reason === "conflict" &&
    /已經有登入帳號|已經綁定登入帳號|已接受登入邀請/.test(input.invite.message)
  ) {
    return "員工已建立，已可登入";
  }
  return `員工已建立。${input.invite.message}`;
}

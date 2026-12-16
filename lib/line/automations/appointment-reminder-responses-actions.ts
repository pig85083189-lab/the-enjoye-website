"use server";

import { getAuthenticatedStaffMembership, getServerStaffAuthUser } from "@/lib/staff-auth/server";
import { evaluateLineAutomationOwnerAccess } from "@/lib/line/automations/rules";
import {
  resolveVerifiedLineOrganizationId, type LineActor,
} from "@/lib/line/line-command";
import {
  listAppointmentReminderResponses,
  type AppointmentReminderResponseRow,
} from "@/lib/line/automations/appointment-reminder-confirm-server";

export async function loadAppointmentReminderResponses(
  organizationId: string,
): Promise<
  | { ok: true; rows: AppointmentReminderResponseRow[] }
  | { ok: false; message: string }
> {
  try {
    const user = await getServerStaffAuthUser();
    const resolved = await getAuthenticatedStaffMembership({ organizationId });
    const actor: LineActor = {
      authUserId: user?.id ?? null,
      role: resolved.status === "ok" ? resolved.membership.role : null,
      isActive: resolved.status === "ok" ? resolved.membership.isActive : false,
      organizationId: resolved.status === "ok" ? resolved.membership.organizationId : null,
      userId: resolved.status === "ok" ? resolved.membership.userId : null,
    };
    const verified = resolveVerifiedLineOrganizationId({
      requestedOrganizationId: organizationId, actor,
    });
    if (!verified.ok) return { ok: false, message: verified.message };
    const access = evaluateLineAutomationOwnerAccess({
      organizationId: verified.organizationId, actor,
    });
    if (!access.ok) return { ok: false, message: access.message };
    return listAppointmentReminderResponses(verified.organizationId);
  } catch {
    return { ok: false, message: "無法讀取預約提醒回覆" };
  }
}

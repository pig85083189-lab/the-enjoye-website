/**
 * Canonical appointment remote mapping.
 * Domain SoT is ScheduleAppointment (lib/appointments/store), not CRM snapshots.
 */

import type { CanonicalAppointmentStatus, ScheduleAppointment } from "@/lib/appointments/domain";
import { normalizeAppointmentStatus } from "@/lib/appointments/domain";
import type { CanonicalIdMapper } from "./identity-map";
import type { DbAppointment } from "./operational-rows";

export function mergeInternalNote(appointment: Pick<ScheduleAppointment, "internalNote" | "notes">): string | null {
  const direct = appointment.internalNote?.trim();
  if (direct) return direct;
  const fromNotes = (appointment.notes ?? []).map((item) => item.trim()).filter(Boolean).join("\n");
  return fromNotes || null;
}

export function notesFromInternalNote(internalNote: string | null): string[] {
  if (!internalNote) return [];
  return [internalNote];
}

export function assertAppointmentTimeRange(startAt: string, endAt: string): void {
  if (!(new Date(endAt).getTime() > new Date(startAt).getTime())) {
    throw new Error("endAt must be after startAt");
  }
}

/**
 * Appointment remote writes are impossible without mapped org / location / service.
 * CUSTOMER bookings also require a mapped customer. Never auto-create identities.
 */
export function assertMappedAppointmentDependencies(
  mapper: CanonicalIdMapper,
  organizationId: string,
  input: { locationId: string; customerId: string; serviceId: string },
): {
  organizationDbId: string;
  locationDbId: string;
  customerDbId: string;
  serviceDbId: string;
} {
  return {
    organizationDbId: mapper.resolveOrganizationDbId(organizationId),
    locationDbId: mapper.resolveLocationDbId(organizationId, input.locationId),
    customerDbId: mapper.resolveCustomerDbId(organizationId, input.customerId),
    serviceDbId: mapper.resolveServiceDbId(organizationId, input.serviceId),
  };
}

/** Walk-in once: map org/location/service only — never resolve or create a customer. */
export function assertMappedWalkInAppointmentDependencies(
  mapper: CanonicalIdMapper,
  organizationId: string,
  input: { locationId: string; serviceId: string },
): {
  organizationDbId: string;
  locationDbId: string;
  customerDbId: null;
  serviceDbId: string;
} {
  return {
    organizationDbId: mapper.resolveOrganizationDbId(organizationId),
    locationDbId: mapper.resolveLocationDbId(organizationId, input.locationId),
    customerDbId: null,
    serviceDbId: mapper.resolveServiceDbId(organizationId, input.serviceId),
  };
}

export function appointmentFromRemoteRow(
  organizationAppId: string,
  locationAppId: string,
  customerAppId: string | null,
  serviceAppId: string,
  row: DbAppointment,
): ScheduleAppointment {
  const status = normalizeAppointmentStatus(row.status);
  const origin =
    row.booking_origin === "WALK_IN_ONCE"
      ? ("WALK_IN_ONCE" as const)
      : ("CUSTOMER" as const);
  return {
    id: row.app_id,
    organizationId: organizationAppId,
    locationId: locationAppId,
    customerId: customerAppId ?? "",
    customerName: row.customer_name_snapshot ?? "",
    serviceId: serviceAppId,
    serviceName: row.service_name_snapshot ?? "",
    staffId: row.staff_id ?? "",
    staffName: row.staff_name_snapshot ?? "",
    startAt: row.starts_at,
    endAt: row.ends_at,
    durationMinutes: row.duration_minutes ?? 0,
    status,
    customerNote: row.customer_note ?? undefined,
    internalNote: row.internal_note ?? undefined,
    notes: notesFromInternalNote(row.internal_note),
    statusReason: row.status_reason ?? undefined,
    cancelledAt: row.cancelled_at ?? undefined,
    cancelledBy: row.cancelled_by ?? undefined,
    createdBy: row.created_by ?? undefined,
    createdAt: row.created_at,
    updatedBy: row.updated_by ?? undefined,
    updatedAt: row.updated_at,
    approvalStatus: row.approval_status ?? null,
    bookingOrigin: origin,
    guestContactPhone: row.guest_contact_phone ?? undefined,
  };
}

/** Columns safe to SELECT on every environment (before and after walk-in schema). */
export const REMOTE_APPOINTMENT_COLUMNS = [
  "id",
  "organization_id",
  "location_id",
  "customer_id",
  "service_id",
  "staff_id",
  "app_id",
  "starts_at",
  "ends_at",
  "duration_minutes",
  "status",
  "customer_note",
  "internal_note",
  "customer_name_snapshot",
  "service_name_snapshot",
  "staff_name_snapshot",
  "status_reason",
  "cancelled_at",
  "cancelled_by",
  "created_by",
  "updated_by",
  "created_at",
  "updated_at",
] as const;

/**
 * Read-only extra column, present only after the booking-approval SQL runs.
 * Never part of an insert/update payload; readers must fall back to
 * REMOTE_APPOINTMENT_COLUMNS when it does not exist yet.
 */
export const REMOTE_APPOINTMENT_APPROVAL_COLUMNS = ["approval_status"] as const;

/** Extra insert columns used only when the walk-in staging schema is present. */
export const REMOTE_APPOINTMENT_WALKIN_COLUMNS = [
  "booking_origin",
  "guest_contact_phone",
] as const;

export function remoteAppointmentPayload(row: DbAppointment): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const column of REMOTE_APPOINTMENT_COLUMNS) {
    payload[column] = row[column];
  }
  for (const column of REMOTE_APPOINTMENT_WALKIN_COLUMNS) {
    const value = row[column];
    if (value !== undefined) {
      payload[column] = value;
    }
  }
  if ("remainingSessions" in payload || "notes" in payload) {
    throw new Error("appointment remote payload leaked domain-only fields");
  }
  return payload;
}

/** Never SET these on a remote Appointment UPDATE. */
export const APPOINTMENT_MUTATE_FORBIDDEN_COLUMNS = [
  "id",
  "app_id",
  "organization_id",
  "customer_id",
  "created_at",
  "created_by",
  "updated_at",
] as const;

export const APPOINTMENT_MUTATE_PATCH_COLUMNS = [
  "location_id",
  "service_id",
  "staff_id",
  "starts_at",
  "ends_at",
  "duration_minutes",
  "status",
  "customer_note",
  "internal_note",
  "customer_name_snapshot",
  "service_name_snapshot",
  "staff_name_snapshot",
  "status_reason",
  "cancelled_at",
  "cancelled_by",
  "updated_by",
] as const;

export function sanitizeAppointmentMutatePatch(
  patch: Record<string, unknown>,
): Record<string, unknown> {
  if ("remainingSessions" in patch || "notes" in patch) {
    throw new Error("appointment mutate payload leaked domain-only fields");
  }
  if ("customer_id" in patch) {
    throw new Error("Appointment customer_id is immutable");
  }
  const sanitized: Record<string, unknown> = {};
  for (const column of APPOINTMENT_MUTATE_PATCH_COLUMNS) {
    if (column in patch) {
      sanitized[column] = patch[column];
    }
  }
  for (const column of APPOINTMENT_MUTATE_FORBIDDEN_COLUMNS) {
    if (column in sanitized) {
      throw new Error(`Appointment mutate cannot set ${column}`);
    }
  }
  return sanitized;
}

export function toRemoteAppointmentStatus(
  status: CanonicalAppointmentStatus,
): CanonicalAppointmentStatus {
  return status;
}

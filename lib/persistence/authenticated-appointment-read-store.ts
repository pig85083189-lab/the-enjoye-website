/**
 * Authenticated, RLS-bound appointment table access for the Phase 1C-5C /
 * 1C-5D / 1C-5E read pilots. Uses the publishable/session client only.
 * Writes are refused.
 */

import type {
  IdentityQueryBuilder,
  IdentitySupabaseClient,
} from "./authenticated-identity-catalog";
import {
  REMOTE_APPOINTMENT_APPROVAL_COLUMNS,
  REMOTE_APPOINTMENT_COLUMNS,
} from "./appointment-mapping";
import type { AppointmentTableStore, DbAppointment } from "./operational-rows";

export const APPOINTMENT_REMOTE_READ_ONLY_MESSAGE =
  "Phase 1C-5C Appointment remote path is read-only";

export class AppointmentRemoteReadOnlyError extends Error {
  constructor(message = APPOINTMENT_REMOTE_READ_ONLY_MESSAGE) {
    super(message);
    this.name = "AppointmentRemoteReadOnlyError";
  }
}

const APPOINTMENT_SELECT = REMOTE_APPOINTMENT_COLUMNS.join(",");
const APPOINTMENT_SELECT_WITH_APPROVAL = [
  ...REMOTE_APPOINTMENT_COLUMNS,
  ...REMOTE_APPOINTMENT_APPROVAL_COLUMNS,
].join(",");

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function dbAppointmentFromUnknown(row: Record<string, unknown>): DbAppointment {
  const id = asString(row.id);
  const organization_id = asString(row.organization_id);
  const location_id = asString(row.location_id);
  const customer_id = asNullableString(row.customer_id);
  const service_id = asString(row.service_id);
  // Member bookings created by the atomic RPC may have no legacy app_id.
  // Use the immutable DB UUID as a deterministic read-only calendar identity.
  const app_id = asString(row.app_id) || id;
  const starts_at = asString(row.starts_at);
  const ends_at = asString(row.ends_at);
  const status = asString(row.status);
  const created_at = asString(row.created_at);
  const updated_at = asString(row.updated_at);
  const booking_origin =
    asNullableString(row.booking_origin) ??
    (customer_id ? "CUSTOMER" : "WALK_IN_ONCE");
  const guest_contact_phone = asNullableString(row.guest_contact_phone);
  const customer_name_snapshot = asNullableString(row.customer_name_snapshot);
  if (
    !id ||
    !organization_id ||
    !location_id ||
    !service_id ||
    !app_id ||
    !starts_at ||
    !ends_at ||
    !status ||
    !created_at ||
    !updated_at
  ) {
    throw new Error("Remote appointment row is missing required identity columns");
  }
  if (!customer_id) {
    if (booking_origin !== "WALK_IN_ONCE" || !customer_name_snapshot?.trim()) {
      throw new Error("Remote walk-in appointment requires guest name snapshot");
    }
  }
  return {
    id,
    organization_id,
    location_id,
    customer_id,
    service_id,
    staff_id: asNullableString(row.staff_id),
    app_id,
    starts_at,
    ends_at,
    duration_minutes: asNullableNumber(row.duration_minutes),
    status,
    customer_note: asNullableString(row.customer_note),
    internal_note: asNullableString(row.internal_note),
    customer_name_snapshot,
    service_name_snapshot: asNullableString(row.service_name_snapshot),
    staff_name_snapshot: asNullableString(row.staff_name_snapshot),
    status_reason: asNullableString(row.status_reason),
    cancelled_at: asNullableString(row.cancelled_at),
    cancelled_by: asNullableString(row.cancelled_by),
    created_by: asNullableString(row.created_by),
    updated_by: asNullableString(row.updated_by),
    created_at,
    updated_at,
    approval_status: asNullableString(row.approval_status),
    booking_origin,
    guest_contact_phone,
  };
}

async function readAppointmentRows(
  client: IdentitySupabaseClient,
  apply: (builder: IdentityQueryBuilder) => IdentityQueryBuilder,
): Promise<DbAppointment[]> {
  let result = await apply(
    client.from("appointments").select(APPOINTMENT_SELECT_WITH_APPROVAL),
  );
  if (result.error && result.error.message.includes("approval_status")) {
    // Booking-approval SQL not run yet: approval_status does not exist.
    // Fall back to the base columns; approval display stays absent rather
    // than failing the whole calendar or pretending approval state is known.
    result = await apply(client.from("appointments").select(APPOINTMENT_SELECT));
  }
  if (result.error) {
    throw new Error(result.error.message);
  }
  return (result.data ?? []).map((row) =>
    dbAppointmentFromUnknown(row as Record<string, unknown>),
  );
}

export class AuthenticatedAppointmentReadStore implements AppointmentTableStore {
  constructor(private readonly client: IdentitySupabaseClient) {}

  insertAppointment(): never {
    throw new AppointmentRemoteReadOnlyError();
  }

  async listAppointments(organizationDbId: string): Promise<DbAppointment[]> {
    return readAppointmentRows(this.client, (builder) =>
      builder.eq("organization_id", organizationDbId),
    );
  }

  async listAppointmentsByCustomer(
    organizationDbId: string,
    customerDbId: string,
  ): Promise<DbAppointment[]> {
    return readAppointmentRows(this.client, (builder) =>
      builder.eq("organization_id", organizationDbId).eq("customer_id", customerDbId),
    );
  }

  async listAppointmentsByLocationAndRange(input: {
    organizationDbId: string;
    locationDbId: string;
    startsAt: string;
    endsAt: string;
  }): Promise<DbAppointment[]> {
    return readAppointmentRows(this.client, (builder) =>
      builder
        .eq("organization_id", input.organizationDbId)
        .eq("location_id", input.locationDbId)
        .lt("starts_at", input.endsAt)
        .gt("ends_at", input.startsAt),
    );
  }

  async getAppointmentByAppId(
    organizationDbId: string,
    appId: string,
  ): Promise<DbAppointment | undefined> {
    const rows = await readAppointmentRows(this.client, (builder) =>
      builder.eq("organization_id", organizationDbId).eq("app_id", appId),
    );
    return rows[0];
  }

  async getAppointmentByDbId(dbId: string): Promise<DbAppointment | undefined> {
    const rows = await readAppointmentRows(this.client, (builder) => builder.eq("id", dbId));
    return rows[0];
  }

  updateAppointment(): never {
    throw new AppointmentRemoteReadOnlyError();
  }
}

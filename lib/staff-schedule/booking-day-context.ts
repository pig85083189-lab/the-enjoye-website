/**
 * Server-side loader for one staff member's booking day (Booking database,
 * service role). Shared by /api/staff/no-overtime and the staff
 * multi-service booking route so display, marking and submit validation
 * read the same truth. The member site reads the same tables/RPC helper.
 *
 * Fail-closed: any read error throws, except the no-overtime table not
 * existing yet (SQL not run) which reports `noOvertimeReady: false` and no
 * marker — marking is then blocked, default-open booking still applies.
 */
import type { BookingDayContext } from "./booking-rules";
import { taipeiClock } from "./booking-rules";
import { normalizeOvertimeSticker, type OvertimeStickerId } from "./overtime";

// Minimal structural type for the service-role client used here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AdminClient = any;

export interface NoOvertimeMarker {
  id: string;
  staffId: string;
  staffMembershipId: string;
  date: string;
  cutoffTime: string | null;
  sticker: OvertimeStickerId;
}

export interface BookingDayState {
  context: BookingDayContext;
  working: { isWorking: boolean; startTime: string; endTime: string } | null;
  onLeave: boolean;
  noOvertimeReady: boolean;
  marker: NoOvertimeMarker | null;
}

export function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    (/booking_staff_no_overtime|staff_no_overtime_/i.test(error.message ?? "") &&
      /does not exist|not find|schema cache/i.test(error.message ?? ""))
  );
}

function dayRange(date: string): { startIso: string; endIso: string } {
  const startIso = new Date(`${date}T00:00:00+08:00`).toISOString();
  const endIso = new Date(Date.parse(startIso) + 86400000).toISOString();
  return { startIso, endIso };
}

export async function loadNoOvertimeMarkers(
  admin: AdminClient,
  organizationId: string,
  locationId: string,
  from: string,
  to: string,
  staffId?: string,
): Promise<{ ready: boolean; markers: NoOvertimeMarker[] }> {
  let query = admin
    .from("booking_staff_no_overtime_days")
    .select("id,staff_id,staff_membership_id,work_date,cutoff_time,sticker")
    .eq("organization_id", organizationId)
    .eq("location_id", locationId)
    .eq("status", "active")
    .gte("work_date", from)
    .lte("work_date", to)
    .order("work_date", { ascending: true })
    .limit(501);
  if (staffId) query = query.eq("staff_id", staffId);
  const { data, error } = await query;
  if (error) {
    if (isMissingTableError(error)) return { ready: false, markers: [] };
    throw new Error("NO_OVERTIME_READ_FAILED");
  }
  if ((data?.length ?? 0) > 500) throw new Error("NO_OVERTIME_RESULT_LIMIT");
  return {
    ready: true,
    markers: (data ?? []).map((row: Record<string, unknown>) => ({
      id: String(row.id),
      staffId: String(row.staff_id),
      staffMembershipId: String(row.staff_membership_id),
      date: String(row.work_date).slice(0, 10),
      cutoffTime: row.cutoff_time ? String(row.cutoff_time).slice(0, 5) : null,
      sticker: normalizeOvertimeSticker(row.sticker),
    })),
  };
}

export async function loadBookingDayState(
  admin: AdminClient,
  input: { organizationId: string; locationId: string; staffId: string; date: string },
): Promise<BookingDayState> {
  const { organizationId, locationId, staffId, date } = input;
  const { startIso, endIso } = dayRange(date);
  const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay();

  const [shift, membership, timeOff, breaks, recurring, appointments, markers] =
    await Promise.all([
      admin
        .from("booking_staff_working_hours")
        .select("start_time,end_time,is_working")
        .eq("organization_id", organizationId)
        .eq("location_id", locationId)
        .eq("staff_id", staffId)
        .eq("day_of_week", dayOfWeek)
        .limit(2),
      admin
        .from("staff_auth_memberships")
        .select("id")
        .eq("organization_id", organizationId)
        .eq("user_id", staffId)
        .eq("is_active", true)
        .limit(2),
      admin
        .from("booking_staff_time_off")
        .select("id")
        .eq("organization_id", organizationId)
        .eq("location_id", locationId)
        .eq("staff_id", staffId)
        .in("status", ["APPROVED", "PENDING", "approved", "pending"])
        .lt("start_at", endIso)
        .gt("end_at", startIso)
        .limit(2),
      admin
        .from("booking_staff_breaks")
        .select("starts_at,ends_at")
        .eq("organization_id", organizationId)
        .eq("location_id", locationId)
        .eq("staff_id", staffId)
        .lt("starts_at", endIso)
        .gt("ends_at", startIso)
        .limit(50),
      admin
        .from("booking_staff_recurring_breaks")
        .select("start_time,end_time,effective_from,effective_to")
        .eq("organization_id", organizationId)
        .eq("location_id", locationId)
        .eq("staff_id", staffId)
        .lte("effective_from", date)
        .or(`effective_to.is.null,effective_to.gte.${date}`)
        .limit(2),
      // Same staff member across stores still cannot double-book; filter by
      // staff + time like staff_overtime_cancel_v1 does. No customer data.
      admin
        .from("appointments")
        .select("id,starts_at,ends_at,status")
        .eq("staff_id", staffId)
        .lt("starts_at", endIso)
        .gt("ends_at", new Date(Date.parse(startIso) - 86400000).toISOString())
        .limit(200),
      loadNoOvertimeMarkers(admin, organizationId, locationId, date, date, staffId),
    ]);

  if (shift.error || membership.error || timeOff.error || breaks.error || recurring.error || appointments.error) {
    throw new Error("BOOKING_DAY_READ_FAILED");
  }

  const working =
    shift.data?.length === 1
      ? {
          isWorking: Boolean(shift.data[0].is_working),
          startTime: String(shift.data[0].start_time ?? "").slice(0, 5),
          endTime: String(shift.data[0].end_time ?? "").slice(0, 5),
        }
      : null;

  let onLeave = (timeOff.data?.length ?? 0) > 0;
  const membershipId = membership.data?.length === 1 ? membership.data[0].id : null;
  if (!onLeave && membershipId) {
    const leave = await admin
      .from("staff_leave_requests")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("location_id", locationId)
      .eq("staff_membership_id", membershipId)
      .in("status", ["approved", "pending"])
      .lt("starts_at", endIso)
      .gt("ends_at", startIso)
      .limit(2);
    if (leave.error) throw new Error("BOOKING_DAY_READ_FAILED");
    onLeave = (leave.data?.length ?? 0) > 0;
  }

  const breakWindows = [
    ...(breaks.data ?? []).map((row: { starts_at: string; ends_at: string }) => ({
      start: taipeiClock(row.starts_at),
      end: taipeiClock(row.ends_at),
    })),
    ...(recurring.data ?? []).map((row: { start_time: string; end_time: string }) => ({
      start: String(row.start_time).slice(0, 5),
      end: String(row.end_time).slice(0, 5),
    })),
  ];

  const marker = markers.markers[0] ?? null;
  return {
    working,
    onLeave,
    noOvertimeReady: markers.ready,
    marker,
    context: {
      date,
      working,
      onLeave,
      noOvertime: Boolean(marker),
      noOvertimeCutoffTime: marker?.cutoffTime ?? null,
      breaks: breakWindows,
      existing: (appointments.data ?? []).map(
        (row: { id: string; starts_at: string; ends_at: string; status: string }) => ({
          id: String(row.id),
          startsAt: row.starts_at,
          endsAt: row.ends_at,
          status: String(row.status),
        }),
      ),
    },
  };
}

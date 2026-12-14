import type { ScheduleAppointment } from "@/lib/appointments/domain";
import { listMemberships } from "@/lib/tenant/organization-store";
import {
  AVAILABILITY_REASON_LABEL,
  dayOfWeekLocal,
  type AvailabilityReasonCode,
  type AvailabilityResult,
} from "./domain";
import { evaluateBookingRules, taipeiClock, taipeiDate } from "./booking-rules";
import { canReceiveAppointments, staffCanPerformService } from "./capability";
import { blocksMemberBookingForLeave } from "./leave-booking-policy";
import type { OvertimeWindow } from "./overtime";
import {
  getWorkingHoursForDay,
  listBookableStaff,
  listBreaks,
  listTimeOff,
} from "./store";

export interface AvailabilityQuery {
  organizationId: string;
  locationId: string;
  staffId: string;
  startAt: string;
  endAt: string;
  /** Exclude this appointment when editing */
  ignoreAppointmentId?: string;
  serviceId?: string;
  /**
   * Existing appointments for conflict checks.
   * Caller supplies to avoid circular imports with appointment store.
   */
  appointments: ScheduleAppointment[];
  /**
   * @deprecated Opened overtime windows no longer exist; ignored so stale
   * callers cannot open a leave day. Working days are open 10:00–20:30 by
   * default (see booking-rules.ts).
   */
  overtimeWindows?: Array<Pick<OvertimeWindow, "startsAt" | "endsAt">>;
  /** Staff marked no-overtime （不加班） for this date. */
  noOvertime?: boolean;
  noOvertimeCutoffTime?: string | null;
}

/**
 * Statuses that block staff availability (occupy the slot).
 * CANCELLED / NO_SHOW do not block.
 * DRAFT counts as a hold (documented product choice).
 * COMPLETED is historical occupancy — still overlaps if times collide in prototype.
 */
const BLOCKING_STATUSES = new Set([
  "DRAFT",
  "BOOKED",
  "CONFIRMED",
  "ARRIVED",
  "IN_SERVICE",
  "COMPLETED",
]);

export function getStaffAvailability(query: AvailabilityQuery): AvailabilityResult {
  const {
    organizationId,
    locationId,
    staffId,
    startAt,
    endAt,
    ignoreAppointmentId,
    serviceId,
    appointments: allAppointments,
  } = query;

  const reasons: AvailabilityReasonCode[] = [];
  const details: string[] = [];
  let conflictingAppointmentId: string | undefined;

  const membership = listMemberships(organizationId).find((m) => m.userId === staffId);
  if (!membership || !membership.isActive) {
    return {
      available: false,
      reasons: ["STAFF_NOT_FOUND"],
      details: [AVAILABILITY_REASON_LABEL.STAFF_NOT_FOUND],
    };
  }
  if (!canReceiveAppointments(membership)) {
    reasons.push("NOT_BOOKABLE");
    details.push(AVAILABILITY_REASON_LABEL.NOT_BOOKABLE);
  }
  if (membership.locationIds.length > 0 && !membership.locationIds.includes(locationId)) {
    reasons.push("LOCATION_DENIED");
    details.push(AVAILABILITY_REASON_LABEL.LOCATION_DENIED);
  }
  if (serviceId && !staffCanPerformService(organizationId, staffId, serviceId)) {
    reasons.push("NOT_BOOKABLE");
    details.push("美容師尚未具備此服務能力");
  }

  // Booking rules (2026-12-14): working day 10:00–20:30 by default,
  // last start 19:00, course + 30-minute buffer by 20:30 / no-overtime
  // cutoff, day off / leave fully unbookable, buffer protected both ways.
  const dow = dayOfWeekLocal(startAt);
  const hours = getWorkingHoursForDay(organizationId, locationId, staffId, dow);
  const dayStart = new Date(startAt);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(startAt);
  dayEnd.setHours(23, 59, 59, 999);
  const breaks = listBreaks(organizationId, {
    locationId,
    staffId,
    from: dayStart,
    to: dayEnd,
  });
  const offs = listTimeOff(organizationId, {
    locationId,
    staffId,
    from: dayStart,
    to: dayEnd,
  }).filter((item) => blocksMemberBookingForLeave(item.status));
  const appointments = allAppointments.filter(
    (item) =>
      item.organizationId === organizationId &&
      item.staffId === staffId &&
      BLOCKING_STATUSES.has(item.status),
  );
  const result = evaluateBookingRules(
    {
      date: taipeiDate(startAt),
      working: hours
        ? { isWorking: hours.isWorking, startTime: hours.startTime, endTime: hours.endTime }
        : null,
      onLeave: offs.length > 0,
      noOvertime: Boolean(query.noOvertime),
      noOvertimeCutoffTime: query.noOvertimeCutoffTime ?? null,
      breaks: breaks.map((br) => ({
        start: taipeiClock(br.startAt),
        end: taipeiClock(br.endAt),
      })),
      existing: appointments.map((item) => ({
        id: item.id,
        startsAt: item.startAt,
        endsAt: item.endAt,
        status: item.status,
      })),
      ignoreAppointmentId,
    },
    startAt,
    endAt,
  );
  for (const code of result.codes) {
    reasons.push(
      code === "DAY_OFF_OR_LEAVE"
        ? "TIME_OFF"
        : code === "BREAK_CONFLICT"
          ? "BREAK"
          : code === "BUFFER_CONFLICT"
            ? "APPOINTMENT_CONFLICT"
            : "OUTSIDE_WORKING_HOURS",
    );
  }
  details.push(...result.messages.map((message) => `${membership.displayName}：${message}`));
  if (result.codes.includes("BUFFER_CONFLICT")) {
    const hit = appointments.find((item) => item.id !== ignoreAppointmentId);
    if (hit) conflictingAppointmentId = hit.id;
  }

  const uniqueReasons = Array.from(new Set(reasons));
  return {
    available: uniqueReasons.length === 0,
    reasons: uniqueReasons,
    details,
    conflictingAppointmentId,
  };
}


export function findAvailableStaff(input: {
  organizationId: string;
  locationId: string;
  startAt: string;
  endAt: string;
  serviceId?: string;
  ignoreAppointmentId?: string;
  appointments: ScheduleAppointment[];
  /** @deprecated Ignored; opened overtime windows no longer exist. */
  overtimeWindowsByStaff?: Record<string, Array<Pick<OvertimeWindow, "startsAt" | "endsAt">>>;
  /** No-overtime markers keyed by staffId. */
  noOvertimeByStaff?: Record<string, boolean>;
}): Array<{ staffId: string; displayName: string; role: string }> {
  const staff = listBookableStaff(input.organizationId, input.locationId);
  return staff
    .filter((m) => {
      const result = getStaffAvailability({
        organizationId: input.organizationId,
        locationId: input.locationId,
        staffId: m.userId,
        startAt: input.startAt,
        endAt: input.endAt,
        serviceId: input.serviceId,
        ignoreAppointmentId: input.ignoreAppointmentId,
        appointments: input.appointments,
        noOvertime: Boolean(input.noOvertimeByStaff?.[m.userId]),
      });
      return result.available;
    })
    .map((m) => ({
      staffId: m.userId,
      displayName: m.displayName,
      role: m.role,
    }));
}

export function describeAvailability(result: AvailabilityResult): string {
  if (result.available) return "此時段可預約";
  if (result.details.length > 0) return result.details.join("；");
  return result.reasons.map((r) => AVAILABILITY_REASON_LABEL[r]).join("；");
}

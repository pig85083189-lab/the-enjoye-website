/**
 * Booking rules (2026-12-14 inversion, shared truth with the Booking SQL
 * helper `booking_rules_assert_v1` and the member site):
 *
 * - Working day: bookable 10:00–20:30 by default. Overtime after the normal
 *   shift end is open by default; staff only mark "no overtime"
 *   （不加班） to close the evening segment for that date.
 * - Day off / leave day: nothing is bookable and overtime cannot be opened.
 * - Last start 19:00. Course + 30-minute buffer must end by 20:30
 *   (longer courses must start earlier).
 * - Every appointment occupies course + 30-minute buffer/consultation:
 *   a 60-minute course at 10:00 means the next start is 11:30 at earliest,
 *   and a new appointment's buffer may not run into the next appointment.
 * - No-overtime cutoff: the normal shift end, capped at 20:30. Course +
 *   buffer must end by the cutoff. If the shift already ends at/after
 *   20:30 the marker closes nothing extra (normal shift is not shortened;
 *   last start stays 19:00) — the UI says so plainly.
 * - Shift start later than 10:00 still applies (start = max(10:00, shift
 *   start)); a shift starting before 10:00 does not open earlier bookings.
 *
 * Pure helpers only; nothing here touches the database.
 */

export const BOOKING_OPEN_TIME = "10:00";
export const BOOKING_LAST_START_TIME = "19:00";
export const BOOKING_CLOSE_TIME = "20:30";
export const BOOKING_BUFFER_MINUTES = 30;
export const NO_OVERTIME_LAST_START_TIME = "17:00";
export const NO_OVERTIME_CLOSE_TIME = "19:00";

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isClockTime(value: string): boolean {
  return CLOCK.test(value);
}

export function clockMinutes(clock: string): number {
  const [h, m] = clock.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function minutesClock(total: number): string {
  const clamped = Math.max(0, Math.min(total, 23 * 60 + 59));
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
}

/** Taipei HH:mm for an ISO timestamp. */
export function taipeiClock(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Taipei",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

/** Taipei YYYY-MM-DD for an ISO timestamp. */
export function taipeiDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

/**
 * Minutes from Taipei midnight for an ISO timestamp, relative to the
 * appointment's Taipei date. An end past midnight returns > 1440 so the
 * 20:30 close check still fires instead of wrapping around.
 */
export function taipeiMinutesOnDate(iso: string, dateYmd: string): number {
  const dayStart = Date.parse(`${dateYmd}T00:00:00+08:00`);
  const ms = Date.parse(iso);
  if (!Number.isFinite(dayStart) || !Number.isFinite(ms)) return Number.NaN;
  return Math.round((ms - dayStart) / 60000);
}

/**
 * No-overtime cutoff for a shift end: course + buffer must finish by then.
 * Returns null when the shift already runs to/past close (marker is a
 * no-op for bookability) or the shift end is unusable.
 */
export function noOvertimeCutoff(shiftEndTime: string | null | undefined): string {
  if (!shiftEndTime || !isClockTime(shiftEndTime)) return NO_OVERTIME_CLOSE_TIME;
  return clockMinutes(shiftEndTime) < clockMinutes(NO_OVERTIME_CLOSE_TIME) ? shiftEndTime : NO_OVERTIME_CLOSE_TIME;
}

export type BookingRuleCode =
  | "INVALID_RANGE"
  | "DAY_OFF_OR_LEAVE"
  | "BEFORE_OPEN"
  | "AFTER_LAST_START"
  | "END_AFTER_CLOSE"
  | "NO_OVERTIME_EVENING"
  | "BREAK_CONFLICT"
  | "BUFFER_CONFLICT";

export const BOOKING_RULE_MESSAGE: Record<BookingRuleCode, string> = {
  INVALID_RANGE: "結束時間必須晚於開始時間，請重新選擇。",
  DAY_OFF_OR_LEAVE: "這天是休假日，整天不可預約，也不能加班。請改選其他日期或美容師。",
  BEFORE_OPEN: `上班日 ${BOOKING_OPEN_TIME} 開始接客，請選 ${BOOKING_OPEN_TIME} 之後的時間。`,
  AFTER_LAST_START: `最後接客 ${BOOKING_LAST_START_TIME}，預約最晚 ${BOOKING_LAST_START_TIME} 開始，請改選較早的時間。`,
  END_AFTER_CLOSE: `課程加 ${BOOKING_BUFFER_MINUTES} 分鐘緩衝要在 ${BOOKING_CLOSE_TIME} 前結束，請改選較早的時間或較短的課程。`,
  NO_OVERTIME_EVENING: "這位美容師這天已標記不加班，晚間時段不可預約，請改選較早的時間或其他美容師。",
  BREAK_CONFLICT: "課程或後續緩衝與美容師休息時間重疊，請改選時間。",
  BUFFER_CONFLICT: `與其他預約太接近：每筆預約後要留 ${BOOKING_BUFFER_MINUTES} 分鐘緩衝，請改選時間。`,
};

export interface BookingDayContext {
  /** Taipei date YYYY-MM-DD of the appointment start. */
  date: string;
  /** Working-hours row for that weekday; null = no row (treated as day off). */
  working: { isWorking: boolean; startTime: string; endTime: string } | null;
  /** Approved/pending leave overlapping that date. */
  onLeave: boolean;
  /** Staff marked no-overtime for that date. */
  noOvertime: boolean;
  /** Stored cutoff HH:mm when marked; computed from shift end when omitted. */
  noOvertimeCutoffTime?: string | null;
  /** Breaks that date (Taipei HH:mm), recurring breaks included by caller. */
  breaks?: Array<{ start: string; end: string }>;
  /** Existing appointments for the same staff member (ISO timestamps). */
  existing?: Array<{ id?: string; startsAt: string; endsAt: string; status: string }>;
  ignoreAppointmentId?: string;
}

export interface BookingRuleResult {
  ok: boolean;
  codes: BookingRuleCode[];
  messages: string[];
  /** Effective bookable window for display, when it is a working day. */
  window: { start: string; lastStart: string; close: string } | null;
}

const INACTIVE = new Set(["CANCELLED", "NO_SHOW"]);

/**
 * Evaluate one proposed appointment [startAt, endAt) (ISO) against the
 * booking rules. Occupied time is [start, end + buffer) for conflicts with
 * breaks and with other appointments' occupied time, so the buffer is
 * protected in both directions.
 */
export function evaluateBookingRules(
  context: BookingDayContext,
  startAt: string,
  endAt: string,
): BookingRuleResult {
  const codes: BookingRuleCode[] = [];
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { ok: false, codes: ["INVALID_RANGE"], messages: [BOOKING_RULE_MESSAGE.INVALID_RANGE], window: null };
  }
  const startMin = taipeiMinutesOnDate(startAt, context.date);
  const endMin = taipeiMinutesOnDate(endAt, context.date);
  const occupiedEndMin = endMin + BOOKING_BUFFER_MINUTES;

  const working = context.working;
  const isWorkingDay = Boolean(working?.isWorking) && !context.onLeave;
  if (!isWorkingDay) {
    codes.push("DAY_OFF_OR_LEAVE");
    return { ok: false, codes, messages: codes.map((c) => BOOKING_RULE_MESSAGE[c]), window: null };
  }

  const shiftStartMin =
    working && isClockTime(working.startTime) ? clockMinutes(working.startTime) : 0;
  const openMin = Math.max(clockMinutes(BOOKING_OPEN_TIME), shiftStartMin);
  const cutoff = context.noOvertime
    ? context.noOvertimeCutoffTime && isClockTime(context.noOvertimeCutoffTime)
      ? (clockMinutes(context.noOvertimeCutoffTime) < clockMinutes(NO_OVERTIME_CLOSE_TIME) ? context.noOvertimeCutoffTime : NO_OVERTIME_CLOSE_TIME)
      : noOvertimeCutoff(working?.endTime)
    : null;
  const closeMin = cutoff ? clockMinutes(cutoff) : clockMinutes(BOOKING_CLOSE_TIME);
  const lastStart = context.noOvertime ? NO_OVERTIME_LAST_START_TIME : BOOKING_LAST_START_TIME;
  const window = {
    start: minutesClock(openMin),
    lastStart,
    close: minutesClock(closeMin),
  };

  if (startMin < openMin) codes.push("BEFORE_OPEN");
  if (context.noOvertime && startMin > clockMinutes(NO_OVERTIME_LAST_START_TIME)) codes.push("NO_OVERTIME_EVENING");
  else if (startMin > clockMinutes(BOOKING_LAST_START_TIME)) codes.push("AFTER_LAST_START");
  if (occupiedEndMin > clockMinutes(BOOKING_CLOSE_TIME)) codes.push("END_AFTER_CLOSE");
  if (cutoff && occupiedEndMin > clockMinutes(cutoff)) codes.push("NO_OVERTIME_EVENING");

  for (const br of context.breaks ?? []) {
    if (!isClockTime(br.start) || !isClockTime(br.end)) continue;
    if (startMin < clockMinutes(br.end) && clockMinutes(br.start) < occupiedEndMin) {
      codes.push("BREAK_CONFLICT");
      break;
    }
  }

  for (const other of context.existing ?? []) {
    if (INACTIVE.has(other.status)) continue;
    if (context.ignoreAppointmentId && other.id === context.ignoreAppointmentId) continue;
    const otherStart = taipeiMinutesOnDate(other.startsAt, context.date);
    const otherEnd = taipeiMinutesOnDate(other.endsAt, context.date);
    if (!Number.isFinite(otherStart) || !Number.isFinite(otherEnd) || otherEnd <= otherStart) continue;
    // Occupied vs occupied: protects the existing buffer before this start
    // and this buffer before the next appointment.
    if (startMin < otherEnd + BOOKING_BUFFER_MINUTES && otherStart < occupiedEndMin) {
      codes.push("BUFFER_CONFLICT");
      break;
    }
  }

  const unique = [...new Set(codes)];
  return {
    ok: unique.length === 0,
    codes: unique,
    messages: unique.map((c) => BOOKING_RULE_MESSAGE[c]),
    window,
  };
}

/**
 * Marking no-overtime is blocked while a live appointment's occupied time
 * (course + buffer) reaches into the closed evening segment
 * (cutoff, 20:30]. Appointments entirely after close (legacy data) do not
 * block the marker. Returns the blocking appointments.
 */
export function noOvertimeBlockedBy<T extends { startsAt: string; endsAt: string; status: string }>(
  date: string,
  cutoffTime: string | null,
  appointments: T[],
): T[] {
  if (!cutoffTime || !isClockTime(cutoffTime)) return [];
  const cutoffMin = clockMinutes(cutoffTime);
  const closeMin = clockMinutes(BOOKING_CLOSE_TIME);
  if (cutoffMin >= closeMin) return [];
  return appointments.filter((appointment) => {
    if (INACTIVE.has(appointment.status)) return false;
    const startMin = taipeiMinutesOnDate(appointment.startsAt, date);
    const endMin = taipeiMinutesOnDate(appointment.endsAt, date);
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin)) return false;
    return startMin < closeMin && endMin + BOOKING_BUFFER_MINUTES > cutoffMin;
  });
}

export const NO_OVERTIME_BLOCKED_MESSAGE =
  "這天晚間已經有客人預約（或緩衝會進入晚間），不能標記不加班。請先聯絡客人改時間或取消預約，再回來標記。";

export const NO_OVERTIME_NOT_READY_MESSAGE =
  "不加班標記功能尚未啟用（資料庫還沒建立不加班標記表）。請管理員先在 Booking 資料庫執行不加班 SQL；執行前無法標記，晚間仍依預設開放。";

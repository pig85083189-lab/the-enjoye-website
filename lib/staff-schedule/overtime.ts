/**
 * Staff overtime open slots （加班開放時段） — pure helpers.
 *
 * A staff member normally finishes at a fixed time. When they can stay late
 * (or come in on a day off), they open one extra window for that date; only
 * that window becomes bookable after hours. Windows are stored in the Booking
 * database table `booking_staff_overtime_slots` (see
 * supabase/booking_staff_overtime_slots.review.sql) and read through
 * /api/staff/my-overtime. Nothing here touches the database.
 */

export interface OvertimeWindow {
  id?: string;
  staffId: string;
  /** Taipei calendar date, YYYY-MM-DD */
  date: string;
  /** HH:mm (Taipei) */
  start: string;
  /** HH:mm (Taipei), same day, after start */
  end: string;
  startsAt?: string;
  endsAt?: string;
  staffDisplayName?: string;
  sticker?: OvertimeStickerId;
}

export const OVERTIME_STICKERS = [
  { id: "alarm", label: "鬧鐘", src: "/stickers/overtime/overtime-1.svg" },
  { id: "bear-work", label: "白熊工作", src: "/stickers/overtime/overtime-2.svg" },
  { id: "capybara", label: "水豚休息", src: "/stickers/overtime/overtime-3.svg" },
  { id: "bear-lie", label: "白熊躺", src: "/stickers/overtime/overtime-4.svg" },
  { id: "overtime-green", label: "加班黃綠", src: "/stickers/overtime/overtime-5.svg" },
  { id: "overtime-cat", label: "加班貓咪", src: "/stickers/overtime/overtime-6.svg" },
  { id: "overtime-pink", label: "加班粉紅", src: "/stickers/overtime/overtime-7.svg" },
] as const;
export type OvertimeStickerId = (typeof OVERTIME_STICKERS)[number]["id"];
export const DEFAULT_OVERTIME_STICKER: OvertimeStickerId = "alarm";
const LEGACY_OVERTIME_STICKER_IDS: Record<string, OvertimeStickerId> = {
  "alarm-clock": "alarm",
  "white-bear-work": "bear-work",
  "capybara-rest": "capybara",
  "white-bear-lying": "bear-lie",
  star: "alarm",
};
export function normalizeOvertimeSticker(value: unknown): OvertimeStickerId {
  // Sticker ids must match the Booking check constraint values
  // (alarm/bear-work/capybara/bear-lie/overtime-green/overtime-cat/overtime-pink).
  // Older ids map to the same image instead of falling back to the alarm.
  if (typeof value === "string" && value in LEGACY_OVERTIME_STICKER_IDS) {
    return LEGACY_OVERTIME_STICKER_IDS[value];
  }
  return OVERTIME_STICKERS.some((item) => item.id === value)
    ? (value as OvertimeStickerId)
    : DEFAULT_OVERTIME_STICKER;
}
export function overtimeStickerImage(value: unknown) {
  const id = normalizeOvertimeSticker(value);
  return OVERTIME_STICKERS.find((item) => item.id === id) ?? OVERTIME_STICKERS[0];
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isClock(value: string): boolean {
  return CLOCK.test(value);
}

export function clockToMinutes(clock: string): number {
  const [h, m] = clock.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function minutesToClock(total: number): string {
  const clamped = Math.max(0, Math.min(total, 23 * 60 + 59));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Default overtime window for a date: starts when the normal shift ends and
 * runs two hours. On a day off / leave day (no working window) it defaults
 * to 18:00–20:00 so the staff member only adjusts, never starts blank.
 */
export function defaultOvertimeWindow(workingEndTime: string | null | undefined): {
  start: string;
  end: string;
} {
  if (workingEndTime && isClock(workingEndTime)) {
    const start = clockToMinutes(workingEndTime);
    return { start: minutesToClock(start), end: minutesToClock(start + 120) };
  }
  return { start: "18:00", end: "20:00" };
}

export type OvertimeValidationError =
  | "INVALID_DATE"
  | "INVALID_TIME"
  | "END_NOT_AFTER_START"
  | "TOO_LONG"
  | "START_BEFORE_SHIFT_END"
  | "OVERLAP_EXISTING";

export const OVERTIME_ERROR_LABEL: Record<OvertimeValidationError, string> = {
  INVALID_DATE: "日期格式不正確，請重新選擇日期。",
  INVALID_TIME: "時間格式不正確，請重新選擇開始與結束時間。",
  END_NOT_AFTER_START: "加班結束時間必須晚於開始時間。",
  TOO_LONG: "一次加班開放最多 8 小時，請縮短時段。",
  START_BEFORE_SHIFT_END:
    "加班時段要從下班時間之後開始；上班時間內本來就可以預約，不用另外開放。",
  OVERLAP_EXISTING: "這段時間已經開放加班了，請調整時間或先取消原來的加班。",
};

export const MAX_OVERTIME_MINUTES = 8 * 60;

/**
 * Validate one proposed window.
 * - `workingEndTime`: that weekday's shift end when the staff member is
 *   working that day and is not on full-day leave; otherwise null (day off /
 *   leave day may open any time).
 * - `existing`: the same staff member's other active windows that date.
 */
export function validateOvertimeWindow(input: {
  date: string;
  start: string;
  end: string;
  workingEndTime?: string | null;
  existing?: Array<Pick<OvertimeWindow, "start" | "end">>;
}): OvertimeValidationError | null {
  if (!DATE.test(input.date)) return "INVALID_DATE";
  if (!isClock(input.start) || !isClock(input.end)) return "INVALID_TIME";
  const start = clockToMinutes(input.start);
  const end = clockToMinutes(input.end);
  if (end <= start) return "END_NOT_AFTER_START";
  if (end - start > MAX_OVERTIME_MINUTES) return "TOO_LONG";
  if (
    input.workingEndTime &&
    isClock(input.workingEndTime) &&
    start < clockToMinutes(input.workingEndTime)
  ) {
    return "START_BEFORE_SHIFT_END";
  }
  for (const other of input.existing ?? []) {
    if (!isClock(other.start) || !isClock(other.end)) continue;
    if (start < clockToMinutes(other.end) && clockToMinutes(other.start) < end) {
      return "OVERLAP_EXISTING";
    }
  }
  return null;
}

/** True when [startAt, endAt) fits completely inside one overtime window. */
export function isWithinOvertime(
  windows: Array<Pick<OvertimeWindow, "startsAt" | "endsAt">> | undefined,
  startAt: string,
  endAt: string,
): boolean {
  if (!windows?.length) return false;
  const start = Date.parse(startAt);
  const end = Date.parse(endAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false;
  return windows.some((window) => {
    if (!window.startsAt || !window.endsAt) return false;
    const windowStart = Date.parse(window.startsAt);
    const windowEnd = Date.parse(window.endsAt);
    return (
      Number.isFinite(windowStart) &&
      Number.isFinite(windowEnd) &&
      windowStart <= start &&
      end <= windowEnd
    );
  });
}

/**
 * Cancelling overtime is blocked while a live appointment overlaps the
 * window — the appointment must be moved or cancelled first. Cancelled /
 * no-show appointments never block.
 */
export function overtimeCancelBlockedByAppointment(
  window: Pick<OvertimeWindow, "startsAt" | "endsAt">,
  appointments: Array<{ startsAt: string; endsAt: string; status: string }>,
): boolean {
  if (!window.startsAt || !window.endsAt) return false;
  const start = Date.parse(window.startsAt);
  const end = Date.parse(window.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return appointments.some((appointment) => {
    if (["CANCELLED", "NO_SHOW"].includes(appointment.status)) return false;
    const apptStart = Date.parse(appointment.startsAt);
    const apptEnd = Date.parse(appointment.endsAt);
    return (
      Number.isFinite(apptStart) &&
      Number.isFinite(apptEnd) &&
      apptStart < end &&
      start < apptEnd
    );
  });
}

export const OVERTIME_CANCEL_BLOCKED_MESSAGE =
  "這段加班時間已經有客人預約，不能直接取消加班。請先聯絡客人改時間或取消預約，再回來取消加班。";

export const OVERTIME_NOT_READY_MESSAGE =
  "加班開放功能尚未啟用（資料庫還沒建立加班時段表）。請管理員先在 Booking 資料庫執行加班 SQL，執行前無法儲存加班，也不會開放任何時段。";

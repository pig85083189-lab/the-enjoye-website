/**
 * Staff overtime stickers + legacy overtime-window helpers.
 *
 * Rules inverted 2026-12-14 (see booking-rules.ts): working days are open
 * 10:00–20:30 by default and staff mark no-overtime （不加班） to close the
 * evening. Opened overtime windows no longer exist — day-off/leave days
 * cannot be opened — so the window helpers below are deprecated and fail
 * closed. Stickers are reused for the no-overtime marker.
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
 * @deprecated Overtime windows are no longer opened. Kept only so stale
 * imports fail closed instead of crashing; do not use for new UI.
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
  | "OVERTIME_DEPRECATED"
  | "INVALID_DATE"
  | "INVALID_TIME"
  | "END_NOT_AFTER_START"
  | "TOO_LONG"
  | "START_BEFORE_SHIFT_END"
  | "OVERLAP_EXISTING";

export const OVERTIME_ERROR_LABEL: Record<OvertimeValidationError, string> = {
  OVERTIME_DEPRECATED:
    "加班不用另外開放：上班日 10:00–20:30 預設可預約；不加班時請標記「不加班」。休假日整天不可預約，也不能加班。",
  INVALID_DATE: "日期格式不正確，請重新選擇日期。",
  INVALID_TIME: "時間格式不正確，請重新選擇開始與結束時間。",
  END_NOT_AFTER_START: "結束時間必須晚於開始時間。",
  TOO_LONG: "時段太長，請縮短。",
  START_BEFORE_SHIFT_END: "上班時間內本來就可以預約，不用另外開放。",
  OVERLAP_EXISTING: "這段時間已經有設定了，請調整時間。",
};

export const MAX_OVERTIME_MINUTES = 8 * 60;

/**
 * @deprecated Opening overtime windows no longer exists (2026-12-14
 * inversion); always rejects so stale callers fail closed.
 */
export function validateOvertimeWindow(input: {
  date: string;
  start: string;
  end: string;
  workingEndTime?: string | null;
  existing?: Array<Pick<OvertimeWindow, "start" | "end">>;
}): OvertimeValidationError | null {
  void input;
  return "OVERTIME_DEPRECATED";
}

/** @deprecated Opened windows no longer make anything bookable. */
export function isWithinOvertime(
  windows: Array<Pick<OvertimeWindow, "startsAt" | "endsAt">> | undefined,
  startAt: string,
  endAt: string,
): boolean {
  void windows;
  void startAt;
  void endAt;
  return false;
}

/**
 * Legacy helper: a live appointment overlapping a window blocks cancelling
 * that legacy window. Cancelled / no-show appointments never block.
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
  "這天晚間已經有客人預約，不能標記不加班。請先聯絡客人改時間或取消預約，再回來標記。";

export const OVERTIME_NOT_READY_MESSAGE =
  "不加班標記功能尚未啟用（資料庫還沒建立不加班標記表）。請管理員先在 Booking 資料庫執行不加班 SQL；執行前無法標記，晚間仍依預設開放。";

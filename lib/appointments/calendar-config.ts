/**
 * Shared calendar grid hours. Bookable window is 10:00–20:30 (last start
 * 19:00, course + 30-minute buffer by 20:30; see booking-rules.ts); the
 * grid runs to 21:00 so the 20:30 buffer end stays visible. Staff working
 * hours are a separate entity and decide day-off / no-overtime cutoff.
 */
export const CALENDAR_DAY_START_HOUR = 10;
export const CALENDAR_DAY_END_HOUR = 21;
export const DEFAULT_SERVICE_DURATION_MINUTES = 60;
/** Scheduling grid resolution */
export const CALENDAR_SLOT_MINUTES = 30;
/**
 * Pixel height per 30-minute slot.
 * Measured from the Beauty OS Day View reference (1536×1024):
 * now-line 13:24 sits ~268px below the 09:00 grid line → ~30.5px / 30 min.
 */
export const CALENDAR_SLOT_PX = 30;

import { describe, expect, it } from "vitest";
import {
  evaluateBookingRules,
  noOvertimeBlockedBy,
  noOvertimeCutoff,
  type BookingDayContext,
} from "./booking-rules";

const DATE = "2026-12-20"; // Sunday; weekday is caller-resolved via working row
const at = (hm: string) => `${DATE}T${hm}:00+08:00`;

function ctx(overrides: Partial<BookingDayContext> = {}): BookingDayContext {
  return {
    date: DATE,
    working: { isWorking: true, startTime: "10:00", endTime: "18:00" },
    onLeave: false,
    noOvertime: false,
    ...overrides,
  };
}

describe("booking rules inversion", () => {
  it("working day defaults open 10:00-20:30 including after shift end", () => {
    expect(evaluateBookingRules(ctx(), at("10:00"), at("11:00")).ok).toBe(true);
    // 19:00 last start, 60-minute course + buffer ends exactly 20:30.
    expect(evaluateBookingRules(ctx(), at("19:00"), at("20:00")).ok).toBe(true);
    expect(evaluateBookingRules(ctx(), at("18:30"), at("19:30")).ok).toBe(true);
  });

  it("rejects before 10:00, after 19:00 start, and buffer past 20:30", () => {
    expect(evaluateBookingRules(ctx(), at("09:30"), at("10:30")).codes).toContain("BEFORE_OPEN");
    expect(evaluateBookingRules(ctx(), at("19:30"), at("20:00")).codes).toContain("AFTER_LAST_START");
    // Long course starting 18:30: 90 min + buffer = 20:30 ok, 120 min not.
    expect(evaluateBookingRules(ctx(), at("18:30"), at("20:00")).ok).toBe(true);
    expect(evaluateBookingRules(ctx(), at("18:30"), at("20:30")).codes).toContain("END_AFTER_CLOSE");
    expect(evaluateBookingRules(ctx(), at("19:00"), at("20:30")).codes).toContain("END_AFTER_CLOSE");
  });

  it("later shift start still applies; earlier shift start does not open before 10:00", () => {
    const late = ctx({ working: { isWorking: true, startTime: "13:00", endTime: "18:00" } });
    expect(evaluateBookingRules(late, at("10:00"), at("11:00")).codes).toContain("BEFORE_OPEN");
    expect(evaluateBookingRules(late, at("13:00"), at("14:00")).ok).toBe(true);
    const early = ctx({ working: { isWorking: true, startTime: "09:00", endTime: "18:00" } });
    expect(evaluateBookingRules(early, at("09:30"), at("10:30")).codes).toContain("BEFORE_OPEN");
  });

  it("day off and leave day are fully unbookable", () => {
    const off = ctx({ working: { isWorking: false, startTime: "10:00", endTime: "18:00" } });
    expect(evaluateBookingRules(off, at("10:00"), at("11:00")).codes).toEqual(["DAY_OFF_OR_LEAVE"]);
    expect(evaluateBookingRules(ctx({ working: null }), at("10:00"), at("11:00")).codes).toEqual(["DAY_OFF_OR_LEAVE"]);
    expect(evaluateBookingRules(ctx({ onLeave: true }), at("19:00"), at("20:00")).codes).toEqual(["DAY_OFF_OR_LEAVE"]);
  });

  it("no-overtime closes the evening segment at shift end (course + buffer)", () => {
    const marked = ctx({ noOvertime: true }); // shift end 18:00
    expect(evaluateBookingRules(marked, at("16:30"), at("17:30")).ok).toBe(true); // +buffer 18:00
    expect(evaluateBookingRules(marked, at("17:00"), at("18:00")).codes).toContain("NO_OVERTIME_EVENING");
    expect(evaluateBookingRules(marked, at("18:00"), at("19:00")).codes).toContain("NO_OVERTIME_EVENING");
    expect(marked && evaluateBookingRules(marked, at("10:00"), at("11:00")).window).toEqual({
      start: "10:00", lastStart: "19:00", close: "18:00",
    });
  });

  it("shift ending at/after 20:30: marker closes nothing extra", () => {
    expect(noOvertimeCutoff("18:00")).toBe("18:00");
    expect(noOvertimeCutoff("20:30")).toBeNull();
    expect(noOvertimeCutoff("21:00")).toBeNull();
    const marked = ctx({
      noOvertime: true,
      working: { isWorking: true, startTime: "10:00", endTime: "21:00" },
    });
    expect(evaluateBookingRules(marked, at("19:00"), at("20:00")).ok).toBe(true);
  });

  it("30-minute buffer is protected in both directions", () => {
    const existing = [{ id: "a", startsAt: at("10:00"), endsAt: at("11:00"), status: "BOOKED" }];
    // 60-minute course at 10:00 -> next earliest 11:30.
    expect(evaluateBookingRules(ctx({ existing }), at("11:00"), at("12:00")).codes).toContain("BUFFER_CONFLICT");
    expect(evaluateBookingRules(ctx({ existing }), at("11:30"), at("12:30")).ok).toBe(true);
    // New buffer may not run into the next appointment.
    const next = [{ id: "b", startsAt: at("12:00"), endsAt: at("13:00"), status: "BOOKED" }];
    expect(evaluateBookingRules(ctx({ existing: next }), at("11:00"), at("12:00")).codes).toContain("BUFFER_CONFLICT");
  });

  it("buffer touching exactly is allowed; cancelled appointments do not block", () => {
    const next = [{ id: "b", startsAt: at("12:00"), endsAt: at("13:00"), status: "BOOKED" }];
    // 10:00-11:00 + buffer to 11:30, before 12:00 start: ok.
    expect(evaluateBookingRules(ctx({ existing: next }), at("10:00"), at("11:00")).ok).toBe(true);
    // 10:30-11:30 + buffer ends exactly 12:00: occupied [10:30,12:00) vs [12:00,13:30) no overlap.
    expect(evaluateBookingRules(ctx({ existing: next }), at("10:30"), at("11:30")).ok).toBe(true);
    const cancelled = [{ id: "c", startsAt: at("10:00"), endsAt: at("11:00"), status: "CANCELLED" }];
    expect(evaluateBookingRules(ctx({ existing: cancelled }), at("10:00"), at("11:00")).ok).toBe(true);
    const noShow = [{ id: "d", startsAt: at("10:00"), endsAt: at("11:00"), status: "NO_SHOW" }];
    expect(evaluateBookingRules(ctx({ existing: noShow }), at("10:30"), at("11:30")).ok).toBe(true);
  });

  it("breaks block course and buffer", () => {
    const breaks = [{ start: "12:00", end: "13:00" }];
    expect(evaluateBookingRules(ctx({ breaks }), at("11:00"), at("12:00")).codes).toContain("BREAK_CONFLICT"); // buffer into break
    expect(evaluateBookingRules(ctx({ breaks }), at("10:30"), at("11:30")).ok).toBe(true); // buffer ends 12:00 exact
    expect(evaluateBookingRules(ctx({ breaks }), at("13:00"), at("14:00")).ok).toBe(true);
  });

  it("marking no-overtime is blocked by evening appointments incl. buffer", () => {
    const evening = [{ startsAt: at("17:00"), endsAt: at("18:00"), status: "BOOKED" }];
    expect(noOvertimeBlockedBy(DATE, "18:00", evening)).toHaveLength(1); // buffer 18:30 into evening
    const daytime = [{ startsAt: at("16:30"), endsAt: at("17:30"), status: "BOOKED" }];
    expect(noOvertimeBlockedBy(DATE, "18:00", daytime)).toHaveLength(0); // buffer ends 18:00 exact
    const cancelled = [{ startsAt: at("19:00"), endsAt: at("20:00"), status: "CANCELLED" }];
    expect(noOvertimeBlockedBy(DATE, "18:00", cancelled)).toHaveLength(0);
    const legacyLate = [{ startsAt: at("21:00"), endsAt: at("22:00"), status: "BOOKED" }];
    expect(noOvertimeBlockedBy(DATE, "18:00", legacyLate)).toHaveLength(0);
    expect(noOvertimeBlockedBy(DATE, null, evening)).toHaveLength(0);
  });
});

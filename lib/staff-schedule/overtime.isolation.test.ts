import { describe, expect, it } from "vitest";
import {
  defaultOvertimeWindow,
  isWithinOvertime,
  overtimeCancelBlockedByAppointment,
  normalizeOvertimeSticker,
  overtimeStickerImage,
  validateOvertimeWindow,
} from "./overtime";

describe("staff overtime open slots", () => {
  it("image sticker defaults to alarm clock and old emoji ids fall back", () => {
    expect(normalizeOvertimeSticker("overtime-cat")).toBe("overtime-cat");
    expect(normalizeOvertimeSticker("white-bear-work")).toBe("bear-work");
    expect(normalizeOvertimeSticker("bear-work")).toBe("bear-work");
    expect(normalizeOvertimeSticker("moon")).toBe("alarm");
    expect(normalizeOvertimeSticker("unknown")).toBe("alarm");
    expect(normalizeOvertimeSticker(undefined)).toBe("alarm");
    expect(overtimeStickerImage("overtime-pink")).toMatchObject({
      label: "加班粉紅",
      src: "/stickers/overtime/overtime-7.svg",
    });
    expect(overtimeStickerImage(null).src).toBe("/stickers/overtime/overtime-1.svg");
  });
  it("defaults to two hours after shift end, or 18:00-20:00 on a day off", () => {
    expect(defaultOvertimeWindow("18:00")).toEqual({ start: "18:00", end: "20:00" });
    expect(defaultOvertimeWindow("21:00")).toEqual({ start: "21:00", end: "23:00" });
    expect(defaultOvertimeWindow(null)).toEqual({ start: "18:00", end: "20:00" });
  });

  it("rejects end before start and windows longer than 8 hours", () => {
    expect(
      validateOvertimeWindow({ date: "2026-12-20", start: "20:00", end: "18:00" }),
    ).toBe("END_NOT_AFTER_START");
    expect(
      validateOvertimeWindow({ date: "2026-12-20", start: "09:00", end: "18:00" }),
    ).toBe("TOO_LONG");
  });

  it("on a working day overtime must start at or after shift end", () => {
    expect(
      validateOvertimeWindow({
        date: "2026-12-20",
        start: "17:00",
        end: "20:00",
        workingEndTime: "18:00",
      }),
    ).toBe("START_BEFORE_SHIFT_END");
    expect(
      validateOvertimeWindow({
        date: "2026-12-20",
        start: "18:00",
        end: "20:00",
        workingEndTime: "18:00",
      }),
    ).toBeNull();
  });

  it("on a leave day any reasonable window is allowed", () => {
    expect(
      validateOvertimeWindow({
        date: "2026-12-20",
        start: "10:00",
        end: "12:00",
        workingEndTime: null,
      }),
    ).toBeNull();
  });

  it("rejects overlapping an existing overtime window", () => {
    expect(
      validateOvertimeWindow({
        date: "2026-12-20",
        start: "19:00",
        end: "21:00",
        existing: [{ start: "18:00", end: "20:00" }],
      }),
    ).toBe("OVERLAP_EXISTING");
    expect(
      validateOvertimeWindow({
        date: "2026-12-20",
        start: "20:00",
        end: "21:00",
        existing: [{ start: "18:00", end: "20:00" }],
      }),
    ).toBeNull();
  });

  it("only appointments fully inside the window count as overtime-bookable", () => {
    const windows = [
      { startsAt: "2026-12-20T10:00:00.000Z", endsAt: "2026-12-20T12:00:00.000Z" },
    ];
    // 19:00-20:00 Taipei = 11:00-12:00 UTC, inside 18:00-20:00 Taipei window.
    expect(isWithinOvertime(windows, "2026-12-20T11:00:00.000Z", "2026-12-20T12:00:00.000Z")).toBe(true);
    // Ends after the window closes.
    expect(isWithinOvertime(windows, "2026-12-20T11:30:00.000Z", "2026-12-20T12:30:00.000Z")).toBe(false);
    // No window opened: after-hours stays unbookable.
    expect(isWithinOvertime([], "2026-12-20T11:00:00.000Z", "2026-12-20T12:00:00.000Z")).toBe(false);
    expect(isWithinOvertime(undefined, "2026-12-20T11:00:00.000Z", "2026-12-20T12:00:00.000Z")).toBe(false);
  });

  it("cancelling overtime is blocked by a live appointment, not a cancelled one", () => {
    const window = { startsAt: "2026-12-20T10:00:00.000Z", endsAt: "2026-12-20T12:00:00.000Z" };
    expect(
      overtimeCancelBlockedByAppointment(window, [
        { startsAt: "2026-12-20T11:00:00.000Z", endsAt: "2026-12-20T12:00:00.000Z", status: "BOOKED" },
      ]),
    ).toBe(true);
    expect(
      overtimeCancelBlockedByAppointment(window, [
        { startsAt: "2026-12-20T11:00:00.000Z", endsAt: "2026-12-20T12:00:00.000Z", status: "CANCELLED" },
      ]),
    ).toBe(false);
    expect(
      overtimeCancelBlockedByAppointment(window, [
        { startsAt: "2026-12-20T08:00:00.000Z", endsAt: "2026-12-20T09:00:00.000Z", status: "BOOKED" },
      ]),
    ).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  isWithinOvertime,
  normalizeOvertimeSticker,
  overtimeStickerImage,
  validateOvertimeWindow,
} from "./overtime";

describe("staff overtime stickers (reused for no-overtime marker)", () => {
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

  it("opening overtime windows is deprecated and fails closed", () => {
    expect(
      validateOvertimeWindow({ date: "2026-12-20", start: "18:00", end: "20:00", workingEndTime: "18:00" }),
    ).toBe("OVERTIME_DEPRECATED");
    expect(
      validateOvertimeWindow({ date: "2026-12-20", start: "10:00", end: "12:00", workingEndTime: null }),
    ).toBe("OVERTIME_DEPRECATED");
    expect(
      isWithinOvertime(
        [{ startsAt: "2026-12-20T10:00:00.000Z", endsAt: "2026-12-20T12:00:00.000Z" }],
        "2026-12-20T11:00:00.000Z",
        "2026-12-20T12:00:00.000Z",
      ),
    ).toBe(false);
  });
});

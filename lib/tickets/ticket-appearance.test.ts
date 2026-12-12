import { describe, expect, it } from "vitest";
import {
  appearanceExamples,
  defaultAppearance,
  normalizeAppearance,
  validateAppearance,
} from "./ticket-appearance";

describe("activity appearance", () => {
  it("defaults differ by game type and validate", () => {
    for (const gameType of ["buy_bag_draw", "wheel", "scratch", "direct"] as const) {
      expect(validateAppearance(defaultAppearance(gameType))).toBeNull();
    }
    expect(defaultAppearance("wheel").buttonText).toBe("開始轉盤");
  });

  it("examples validate and carry no cover image", () => {
    for (const example of appearanceExamples) {
      expect(validateAppearance(example.appearance)).toBeNull();
      expect(example.appearance.coverUrl).toBe("");
      expect(example.appearance.coverPath).toBe("");
    }
  });

  it("normalize fills missing fields and drops bad colors", () => {
    const normalized = normalizeAppearance(
      { primaryColor: "red", gameStyle: { wheelColors: ["#ffffff"] } },
      "scratch",
    );
    expect(normalized.primaryColor).toBe(defaultAppearance("scratch").primaryColor);
    expect(normalized.gameStyle.wheelColors.length).toBeGreaterThanOrEqual(2);
    expect(normalized.buttonText).toBe("刮開刮刮樂");
    expect(normalizeAppearance(null)).toEqual(defaultAppearance("buy_bag_draw"));
  });

  it("rejects non-https cover and bad paths", () => {
    const base = defaultAppearance("buy_bag_draw");
    expect(validateAppearance({ ...base, coverUrl: "http://example.com/a.png" })).toContain("https");
    expect(validateAppearance({ ...base, coverUrl: "https://example.com/a.png" })).toBeNull();
    expect(validateAppearance({ ...base, coverPath: "../secret.png" })).toContain("路徑");
  });
});

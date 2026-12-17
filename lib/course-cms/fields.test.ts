import { describe, expect, it } from "vitest";
import { validateOptionalCourseFields } from "./fields";

describe("validateOptionalCourseFields", () => {
  it("accepts empty strings and stores them as null", () => {
    const result = validateOptionalCourseFields({
      category: "",
      coverUrl: "",
      seoTitle: "",
      seoDescription: "",
      keywords: "",
      ogImage: "",
      canonicalUrl: "",
    });
    expect(result).toEqual({
      values: {
        category: null,
        coverUrl: null,
        seoTitle: null,
        seoDescription: null,
        keywords: null,
        ogImage: null,
        canonicalUrl: null,
      },
    });
  });

  it("accepts missing and null fields", () => {
    const result = validateOptionalCourseFields({ ogImage: null });
    expect("values" in result && result.values.ogImage).toBeNull();
    expect("values" in result && result.values.category).toBeNull();
  });

  it("accepts normal values unchanged", () => {
    const result = validateOptionalCourseFields({
      category: "身體療程",
      ogImage: "https://example.com/og.jpg",
      keywords: "臍燭暖養,艾草溫敷",
    });
    expect("values" in result && result.values.category).toBe("身體療程");
    expect("values" in result && result.values.ogImage).toBe(
      "https://example.com/og.jpg",
    );
    expect("values" in result && result.values.keywords).toBe(
      "臍燭暖養,艾草溫敷",
    );
  });

  it("rejects an over-long value and names the field", () => {
    const result = validateOptionalCourseFields({
      ogImage: "x".repeat(501),
    });
    expect(result).toEqual({ error: "OG 圖片網址超出長度限制" });
  });

  it("allows keywords up to 1500 characters", () => {
    const ok = validateOptionalCourseFields({ keywords: "x".repeat(1500) });
    expect("values" in ok).toBe(true);
    const tooLong = validateOptionalCourseFields({
      keywords: "x".repeat(1501),
    });
    expect(tooLong).toEqual({ error: "目標關鍵字超出長度限制" });
  });
});

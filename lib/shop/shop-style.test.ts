import { describe, expect, it } from "vitest";
import { withPriceListStoreName } from "../finance/price-list-store-name";
import {
  DEFAULT_SHOP_STYLE,
  SHOP_STYLE_COLOR_PRESETS,
  SHOP_STYLE_EMOJI_OPTIONS,
  effectiveShopStyle,
  hasShopStyle,
  normalizeShopStyle,
  readShopStyle,
  withShopStyle,
} from "./shop-style";

describe("shop style", () => {
  it("defaults when unset", () => {
    expect(effectiveShopStyle(null)).toEqual(DEFAULT_SHOP_STYLE);
    expect(effectiveShopStyle({})).toEqual(DEFAULT_SHOP_STYLE);
    expect(effectiveShopStyle({ shopStyle: "nope" })).toEqual(DEFAULT_SHOP_STYLE);
    expect(readShopStyle({})).toBeNull();
    expect(hasShopStyle({ shopStyle: {} })).toBe(true);
  });

  it("default subtitle does not hard-code a free-shipping amount", () => {
    expect(DEFAULT_SHOP_STYLE.bannerSubtitle).not.toMatch(/\d/);
  });

  it("merges a partial style over the defaults", () => {
    const style = normalizeShopStyle({
      bannerTitle: " 母親節特惠 ",
      bannerColor: "#5C7F66",
      categoryIcons: { 精油: "🪷" },
    });
    expect(style.bannerTitle).toBe("母親節特惠");
    expect(style.bannerColor).toBe("#5c7f66");
    expect(style.bannerSubtitle).toBe(DEFAULT_SHOP_STYLE.bannerSubtitle);
    expect(style.categoryIcons["精油"]).toBe("🪷");
    expect(style.categoryIcons["保養"]).toBe(DEFAULT_SHOP_STYLE.categoryIcons["保養"]);
  });

  it("falls back per field on invalid values", () => {
    const style = normalizeShopStyle({
      bannerTitle: "題".repeat(31),
      bannerColor: "red",
      promo1Color: "#12345",
      categoryIcons: { 福袋: "<script>", 新品: 42 },
    });
    expect(style.bannerTitle).toBe(DEFAULT_SHOP_STYLE.bannerTitle);
    expect(style.bannerColor).toBe(DEFAULT_SHOP_STYLE.bannerColor);
    expect(style.promo1Color).toBe(DEFAULT_SHOP_STYLE.promo1Color);
    expect(style.categoryIcons["福袋"]).toBe(DEFAULT_SHOP_STYLE.categoryIcons["福袋"]);
    expect(style.categoryIcons["新品"]).toBe(DEFAULT_SHOP_STYLE.categoryIcons["新品"]);
  });

  it("offers at least 12 emoji options and presets covering the defaults", () => {
    expect(SHOP_STYLE_EMOJI_OPTIONS.length).toBeGreaterThanOrEqual(12);
    const hexes = SHOP_STYLE_COLOR_PRESETS.map((preset) => preset.hex);
    expect(hexes).toContain(DEFAULT_SHOP_STYLE.bannerColor);
    expect(hexes).toContain(DEFAULT_SHOP_STYLE.promo1Color);
    expect(hexes).toContain(DEFAULT_SHOP_STYLE.promo2Color);
    for (const icon of Object.values(DEFAULT_SHOP_STYLE.categoryIcons)) {
      expect(SHOP_STYLE_EMOJI_OPTIONS).toContain(icon);
    }
  });

  it("saving shopStyle preserves priceListStoreName and other keys", () => {
    const before = { priceListStoreName: "悅享美學", other: 1 };
    const after = withShopStyle(before, {
      ...DEFAULT_SHOP_STYLE,
      bannerTitle: "週年慶",
    });
    expect(after.priceListStoreName).toBe("悅享美學");
    expect(after.other).toBe(1);
    expect(readShopStyle(after)?.bannerTitle).toBe("週年慶");
  });

  it("saving priceListStoreName preserves shopStyle", () => {
    const before = withShopStyle({}, { ...DEFAULT_SHOP_STYLE, bannerTitle: "週年慶" });
    const after = withPriceListStoreName(before, "悅享美學");
    expect(after.priceListStoreName).toBe("悅享美學");
    expect(readShopStyle(after)?.bannerTitle).toBe("週年慶");
    const cleared = withPriceListStoreName(after, "   ");
    expect(cleared.priceListStoreName).toBeUndefined();
    expect(readShopStyle(cleared)?.bannerTitle).toBe("週年慶");
  });

  it("回復預設 removes only the shopStyle key", () => {
    const before = withShopStyle(
      { priceListStoreName: "悅享美學" },
      { ...DEFAULT_SHOP_STYLE, bannerTitle: "週年慶" },
    );
    const after = withShopStyle(before, null);
    expect(after).toEqual({ priceListStoreName: "悅享美學" });
    expect(effectiveShopStyle(after)).toEqual(DEFAULT_SHOP_STYLE);
  });
});

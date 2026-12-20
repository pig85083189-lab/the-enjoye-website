import { describe, expect, it } from "vitest";
import { withPriceListStoreName } from "../finance/price-list-store-name";
import {
  DEFAULT_SHOP_CATEGORIES,
  DEFAULT_SHOP_STYLE,
  SHOP_STYLE_COLOR_PRESETS,
  SHOP_STYLE_EMOJI_OPTIONS,
  effectiveShopStyle,
  hasShopStyle,
  isValidShopBannerImageUrl,
  isValidShopBannerLinkUrl,
  defaultShopCategoryIcon,
  deriveAutoShopCategories,
  mergeProductCategories,
  normalizeShopStyle,
  readShopStyle,
  resolveShopBannerImageUrl,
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

  it("defaults banners to empty and categories to the five defaults", () => {
    const style = effectiveShopStyle(null);
    expect(style.banners).toEqual([]);
    expect(style.categories).toEqual(DEFAULT_SHOP_CATEGORIES);
    expect(style.categories.map((category) => category.name)).toEqual([
      "精油",
      "保養",
      "福袋",
      "沐浴",
      "新品",
    ]);
    // Old style objects (pre banners/categories) gain the defaults.
    const old = normalizeShopStyle({ bannerTitle: "週年慶" });
    expect(old.banners).toEqual([]);
    expect(old.categories).toEqual(DEFAULT_SHOP_CATEGORIES);
  });

  it("keeps banner order and link, drops invalid banners and links", () => {
    const style = normalizeShopStyle({
      banners: [
        {
          id: "a",
          imageUrl:
            "https://the-enjoye-website.vercel.app/api/public/shop-banner-image?path=x",
          linkUrl: "/member/shop",
        },
        { id: "b", imageUrl: "javascript:alert(1)", linkUrl: "https://x.example" },
        { imageUrl: "https://cdn.example/banner.jpg", linkUrl: "//evil.example" },
        { id: "a", imageUrl: "https://cdn.example/two.jpg", linkUrl: "活動頁" },
        "nope",
      ],
    });
    expect(style.banners).toHaveLength(3);
    expect(style.banners[0]).toMatchObject({ id: "a", linkUrl: "/member/shop" });
    expect(style.banners[1].linkUrl).toBe("");
    expect(style.banners[2].linkUrl).toBe("");
    expect(new Set(style.banners.map((banner) => banner.id)).size).toBe(3);
    expect(isValidShopBannerImageUrl("data:image/png;base64,xx")).toBe(false);
    expect(isValidShopBannerLinkUrl("")).toBe(true);
    expect(isValidShopBannerLinkUrl("/member/shop?category=精油")).toBe(true);
    expect(isValidShopBannerLinkUrl("javascript:alert(1)")).toBe(false);
  });

  it("normalizes categories: order, hidden, dedupe, bad values fall back", () => {
    const style = normalizeShopStyle({
      categories: [
        { id: "c1", name: " 精油 ", icon: "🪷", visible: true },
        { id: "c2", name: "禮盒", icon: "<b>", visible: false },
        { id: "c3", name: "精油", icon: "🌿", visible: true },
        { id: "c4", name: "", icon: "🌿", visible: true },
        { name: "保養" },
      ],
    });
    expect(style.categories.map((category) => category.name)).toEqual([
      "精油",
      "禮盒",
      "保養",
    ]);
    expect(style.categories[1]).toMatchObject({ icon: "✨", visible: false });
    expect(style.categories[2].visible).toBe(true);
    // Legacy categoryIcons stay in step with managed categories.
    expect(style.categoryIcons["精油"]).toBe("🪷");
    // Explicitly stored empty = no manual overrides (auto categories
    // from products still show); missing/invalid still gains defaults.
    expect(normalizeShopStyle({ categories: [] }).categories).toEqual([]);
    expect(normalizeShopStyle({ categories: "nope" }).categories).toEqual(
      DEFAULT_SHOP_CATEGORIES,
    );
  });

  it("legacy categoryIcons seed the default categories", () => {
    const style = normalizeShopStyle({ categoryIcons: { 精油: "🪷" } });
    expect(style.categories[0]).toMatchObject({ name: "精油", icon: "🪷" });
  });

  it("merges existing product categories without losing or duplicating", () => {
    const merged = mergeProductCategories(DEFAULT_SHOP_CATEGORIES, [
      "精油",
      "臉部保養",
      null,
      "",
      "臉部保養",
      undefined,
    ]);
    expect(merged.map((category) => category.name)).toEqual([
      "精油",
      "保養",
      "福袋",
      "沐浴",
      "新品",
      "臉部保養",
    ]);
    expect(merged.at(-1)).toMatchObject({ visible: true, icon: "🧴" });
  });

  it("auto categories come only from shop-visible product categories", () => {
    const auto = deriveAutoShopCategories(
      ["精油", "", null, "香氛", "精油", "  保養 ", undefined],
      [
        { id: "m1", name: "保養", icon: "🪷", visible: true },
        { id: "m2", name: "沐浴", icon: "🛁", visible: true },
        { id: "m3", name: "香氛", icon: "🕯️", visible: false },
      ],
    );
    // Manual order first for covered names, then first appearance;
    // 沐浴 has no product so it never shows; hidden stays hidden.
    expect(auto.map((c) => [c.name, c.icon, c.visible])).toEqual([
      ["保養", "🪷", true],
      ["香氛", "🕯️", false],
      ["精油", "🌿", true],
    ]);
    expect(deriveAutoShopCategories([], DEFAULT_SHOP_CATEGORIES)).toEqual([]);
    expect(deriveAutoShopCategories(["", null])).toEqual([]);
  });

  it("auto icons map known categories and default others to 🛍️", () => {
    expect(defaultShopCategoryIcon("精油")).toBe("🌿");
    expect(defaultShopCategoryIcon("保養")).toBe("🧴");
    expect(defaultShopCategoryIcon("福袋")).toBe("🎁");
    expect(defaultShopCategoryIcon("沐浴")).toBe("🛁");
    expect(defaultShopCategoryIcon("新品")).toBe("✨");
    expect(defaultShopCategoryIcon("臉部保養")).toBe("🧴");
    expect(defaultShopCategoryIcon("香氛蠟燭")).toBe("🛍️");
    expect(deriveAutoShopCategories(["香氛蠟燭"])[0].icon).toBe("🛍️");
  });

  it("rewrites uploaded banner images onto the serving origin only", () => {
    expect(
      resolveShopBannerImageUrl(
        "https://old.example/api/public/shop-banner-image?path=a%2Fb.jpg",
        "https://backend.example",
      ),
    ).toBe("https://backend.example/api/public/shop-banner-image?path=a%2Fb.jpg");
    expect(
      resolveShopBannerImageUrl(
        "/api/public/shop-banner-image?path=a",
        "https://backend.example",
      ),
    ).toBe("https://backend.example/api/public/shop-banner-image?path=a");
    expect(
      resolveShopBannerImageUrl(
        "https://cdn.example/banner.jpg",
        "https://backend.example",
      ),
    ).toBe("https://cdn.example/banner.jpg");
  });

  it("saving banners/categories preserves priceListStoreName", () => {
    const before = { priceListStoreName: "悅享美學" };
    const after = withShopStyle(before, {
      ...DEFAULT_SHOP_STYLE,
      banners: [
        { id: "a", imageUrl: "https://cdn.example/banner.jpg", linkUrl: "" },
      ],
      categories: [
        { id: "c1", name: "精油", icon: "🌿", visible: true },
      ],
    });
    expect(after.priceListStoreName).toBe("悅享美學");
    expect(readShopStyle(after)?.banners).toHaveLength(1);
    expect(readShopStyle(after)?.categories.map((c) => c.name)).toEqual(["精油"]);
    const renamed = withPriceListStoreName(after, "新店名");
    expect(readShopStyle(renamed)?.banners).toHaveLength(1);
    expect(readShopStyle(renamed)?.categories).toHaveLength(1);
  });
});

import { describe, expect, it } from "vitest";
import { withPriceListStoreName } from "../finance/price-list-store-name";
import {
  DEFAULT_SHOP_ALL_ICON,
  DEFAULT_SHOP_CATEGORIES,
  DEFAULT_SHOP_STYLE,
  SHOP_STYLE_COLOR_PRESETS,
  SHOP_STYLE_EMOJI_OPTIONS,
  effectiveShopStyle,
  hasShopStyle,
  isValidShopBannerImageUrl,
  isValidShopBannerLinkUrl,
  isValidShopCategoryEmoji,
  isValidShopCategoryIconImageUrl,
  resolveShopCategoryIconImageUrl,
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

  it("offers a 36-48 emoji library and presets covering the defaults", () => {
    expect(SHOP_STYLE_EMOJI_OPTIONS.length).toBeGreaterThanOrEqual(36);
    expect(SHOP_STYLE_EMOJI_OPTIONS.length).toBeLessThanOrEqual(48);
    expect(new Set(SHOP_STYLE_EMOJI_OPTIONS).size).toBe(
      SHOP_STYLE_EMOJI_OPTIONS.length,
    );
    for (const emoji of SHOP_STYLE_EMOJI_OPTIONS) {
      expect(isValidShopCategoryEmoji(emoji)).toBe(true);
    }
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

  it("custom emoji must be a single emoji, never text", () => {
    expect(isValidShopCategoryEmoji("🦄")).toBe(true);
    expect(isValidShopCategoryEmoji("❤️")).toBe(true);
    expect(isValidShopCategoryEmoji("🧖‍♀️")).toBe(true);
    expect(isValidShopCategoryEmoji("精油")).toBe(false);
    expect(isValidShopCategoryEmoji("abc")).toBe(false);
    expect(isValidShopCategoryEmoji("🌿🌸")).toBe(false);
    expect(isValidShopCategoryEmoji("🌿 精油")).toBe(false);
    expect(isValidShopCategoryEmoji("1")).toBe(false);
    expect(isValidShopCategoryEmoji("")).toBe(false);
    expect(isValidShopCategoryEmoji("<b>")).toBe(false);
    const style = normalizeShopStyle({
      categories: [
        { id: "c1", name: "精油", icon: "🦄", visible: true },
        { id: "c2", name: "禮盒", icon: "精油福袋", visible: true },
      ],
    });
    expect(style.categories[0].icon).toBe("🦄");
    expect(style.categories[1].icon).toBe("✨");
  });

  it("iconImageUrl: kept when valid, cleared when invalid, carried to auto categories", () => {
    const iconUrl =
      "https://the-enjoye-website.vercel.app/api/public/shop-category-icon-image?path=org%2Fshop-category-icons%2Fx.png";
    const style = normalizeShopStyle({
      categories: [
        { id: "c1", name: "精油", icon: "🌿", iconImageUrl: iconUrl, visible: true },
        {
          id: "c2",
          name: "禮盒",
          icon: "🎁",
          iconImageUrl: "javascript:alert(1)",
          visible: true,
        },
        { id: "c3", name: "保養", icon: "🧴", visible: true },
      ],
    });
    expect(style.categories[0].iconImageUrl).toBe(iconUrl);
    expect(style.categories[1].iconImageUrl).toBe("");
    expect(style.categories[2].iconImageUrl).toBe("");
    expect(isValidShopCategoryIconImageUrl(iconUrl)).toBe(true);
    expect(
      isValidShopCategoryIconImageUrl(
        "/api/public/shop-category-icon-image?path=x",
      ),
    ).toBe(true);
    expect(isValidShopCategoryIconImageUrl("data:image/png;base64,xx")).toBe(false);
    expect(isValidShopCategoryIconImageUrl("")).toBe(false);
    // Auto categories carry the manual image; new product categories get "".
    const auto = deriveAutoShopCategories(["精油", "香氛"], style.categories);
    expect(auto[0]).toMatchObject({ name: "精油", icon: "🌿", iconImageUrl: iconUrl });
    expect(auto[1]).toMatchObject({ name: "香氛", iconImageUrl: "" });
    expect(
      mergeProductCategories(style.categories, ["香氛"]).at(-1)?.iconImageUrl,
    ).toBe("");
    // Defaults / reset carry empty iconImageUrl (emoji shows).
    expect(DEFAULT_SHOP_CATEGORIES.every((c) => c.iconImageUrl === "")).toBe(true);
    expect(
      resolveShopCategoryIconImageUrl(
        "https://old.example/api/public/shop-category-icon-image?path=a",
        "https://backend.example",
      ),
    ).toBe("https://backend.example/api/public/shop-category-icon-image?path=a");
    expect(resolveShopCategoryIconImageUrl("", "https://backend.example")).toBe("");
  });

  it("allIcon/allIconImageUrl: 「全部」 tile, empty = default, invalid clears", () => {
    expect(DEFAULT_SHOP_STYLE.allIcon).toBe("");
    expect(DEFAULT_SHOP_STYLE.allIconImageUrl).toBe("");
    expect(SHOP_STYLE_EMOJI_OPTIONS).toContain(DEFAULT_SHOP_ALL_ICON);
    const iconUrl =
      "https://the-enjoye-website.vercel.app/api/public/shop-category-icon-image?path=org%2Fshop-category-icons%2Fall.png";
    const style = normalizeShopStyle({
      allIcon: "🦄",
      allIconImageUrl: iconUrl,
    });
    expect(style.allIcon).toBe("🦄");
    expect(style.allIconImageUrl).toBe(iconUrl);
    // Text / multiple emoji / bad image URL clear to unset (member
    // site then shows the default 🛍️), never reaching the tile.
    const bad = normalizeShopStyle({
      allIcon: "全部商品",
      allIconImageUrl: "javascript:alert(1)",
    });
    expect(bad.allIcon).toBe("");
    expect(bad.allIconImageUrl).toBe("");
    expect(normalizeShopStyle({ allIcon: "🌿🌸" }).allIcon).toBe("");
    // Round-trips through the settings bag; 回復預設 clears both.
    const saved = withShopStyle(
      { priceListStoreName: "悅享美學" },
      { ...DEFAULT_SHOP_STYLE, allIcon: "🌸", allIconImageUrl: iconUrl },
    );
    expect(readShopStyle(saved)?.allIcon).toBe("🌸");
    expect(readShopStyle(saved)?.allIconImageUrl).toBe(iconUrl);
    expect(saved.priceListStoreName).toBe("悅享美學");
    const cleared = withShopStyle(saved, null);
    expect(effectiveShopStyle(cleared).allIcon).toBe("");
    expect(effectiveShopStyle(cleared).allIconImageUrl).toBe("");
    // Explicitly cleared fields stay cleared (not resurrected).
    const explicit = normalizeShopStyle({ allIcon: "", allIconImageUrl: "" });
    expect(explicit.allIcon).toBe("");
    expect(explicit.allIconImageUrl).toBe("");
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

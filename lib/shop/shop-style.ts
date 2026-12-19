/**
 * Member-shop （商城） appearance style shown on the member site shop home:
 * the activity banner, the two promo blocks （福袋專區 / 人氣熱銷） and the
 * category tile icons.
 *
 * Storage: the existing Finance `finance_settings.settings` jsonb bag on
 * the per-location settings row (organization row as fallback), under the
 * `shopStyle` key — the same mechanism as `priceListStoreName`
 * (lib/finance/price-list-store-name.ts). The smart-settings server route
 * passes the jsonb through unfiltered (size-capped only), so no new SQL
 * is needed. Each store keeps its own style; an unset value means the
 * defaults below. Saving shopStyle preserves every other settings key
 * (priceListStoreName included) and vice versa.
 *
 * Read contract for the member site:
 *   GET /api/public/shop-style?organizationId=<org app id>&locationId=<location app id>
 *   -> { shopStyle: ShopStyle, source: "location" | "organization" | "default" }
 * The member browser client connects to Booking while finance_settings
 * lives in Finance behind service_role, so the member site must read via
 * that public read-only endpoint, never the table directly.
 *
 * Note: the free-shipping threshold is NOT part of this style. It stays
 * in the delivery settings; the member site combines it with
 * bannerSubtitle when rendering, so the subtitle must not hard-code an
 * amount.
 */

export const SHOP_STYLE_KEY = "shopStyle";

export const SHOP_STYLE_CATEGORIES = ["精油", "保養", "福袋", "沐浴", "新品"] as const;
export type ShopStyleCategory = (typeof SHOP_STYLE_CATEGORIES)[number];

export interface ShopStyle {
  bannerTitle: string;
  bannerSubtitle: string;
  bannerColor: string;
  promo1Title: string;
  promo1Subtitle: string;
  promo1Color: string;
  promo2Title: string;
  promo2Subtitle: string;
  promo2Color: string;
  categoryIcons: Record<ShopStyleCategory, string>;
}

/** Defaults match what the member shop home shows today. */
export const DEFAULT_SHOP_STYLE: ShopStyle = {
  bannerTitle: "療癒購物季",
  bannerSubtitle: "優惠券現領現用",
  bannerColor: "#7a1f2b",
  promo1Title: "福袋專區",
  promo1Subtitle: "買福袋抽好禮",
  promo1Color: "#f7e3c8",
  promo2Title: "人氣熱銷",
  promo2Subtitle: "客人最愛回購",
  promo2Color: "#fbe9e4",
  categoryIcons: {
    精油: "🌿",
    保養: "🧴",
    福袋: "🎁",
    沐浴: "🛁",
    新品: "✨",
  },
};

/** Preset colour swatches offered in the backend; stored as hex. */
export const SHOP_STYLE_COLOR_PRESETS: Array<{ label: string; hex: string }> = [
  { label: "酒紅", hex: "#7a1f2b" },
  { label: "奶茶", hex: "#c9a27e" },
  { label: "粉紅", hex: "#fbe9e4" },
  { label: "蜜桃粉", hex: "#f6c9b8" },
  { label: "療癒綠", hex: "#5c7f66" },
  { label: "抹茶", hex: "#dbe8d4" },
  { label: "金色", hex: "#c9a227" },
  { label: "奶油金", hex: "#f7e3c8" },
  { label: "米白", hex: "#f8f1e8" },
  { label: "霧藍", hex: "#b9cdd6" },
];

/** Healing-themed emoji choices for the category tiles. */
export const SHOP_STYLE_EMOJI_OPTIONS: string[] = [
  "🌿",
  "🧴",
  "🎁",
  "🛁",
  "✨",
  "🌸",
  "🍃",
  "🕯️",
  "💆",
  "🧘",
  "🫧",
  "🌼",
  "🍯",
  "🪷",
  "🌙",
  "⭐",
  "🛍️",
  "💖",
];

export const SHOP_STYLE_TITLE_MAX_LENGTH = 30;
export const SHOP_STYLE_SUBTITLE_MAX_LENGTH = 60;

function normalizeText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || text.length > maxLength) return null;
  return text;
}

function normalizeColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : null;
}

function normalizeIcon(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const icon = value.trim();
  // One emoji (some are multi-codepoint); reject anything text-like.
  if (!icon || icon.length > 8 || /[\s<>]/.test(icon)) return null;
  return icon;
}

/**
 * Merge an unknown stored value over the defaults, field by field.
 * Invalid or missing fields fall back to their default, so a partial or
 * older shopStyle object never breaks the member shop home.
 */
export function normalizeShopStyle(value: unknown): ShopStyle {
  const raw =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const rawIcons =
    raw.categoryIcons &&
    typeof raw.categoryIcons === "object" &&
    !Array.isArray(raw.categoryIcons)
      ? (raw.categoryIcons as Record<string, unknown>)
      : {};
  const categoryIcons = { ...DEFAULT_SHOP_STYLE.categoryIcons };
  for (const category of SHOP_STYLE_CATEGORIES) {
    const icon = normalizeIcon(rawIcons[category]);
    if (icon) categoryIcons[category] = icon;
  }
  return {
    bannerTitle:
      normalizeText(raw.bannerTitle, SHOP_STYLE_TITLE_MAX_LENGTH) ??
      DEFAULT_SHOP_STYLE.bannerTitle,
    bannerSubtitle:
      normalizeText(raw.bannerSubtitle, SHOP_STYLE_SUBTITLE_MAX_LENGTH) ??
      DEFAULT_SHOP_STYLE.bannerSubtitle,
    bannerColor: normalizeColor(raw.bannerColor) ?? DEFAULT_SHOP_STYLE.bannerColor,
    promo1Title:
      normalizeText(raw.promo1Title, SHOP_STYLE_TITLE_MAX_LENGTH) ??
      DEFAULT_SHOP_STYLE.promo1Title,
    promo1Subtitle:
      normalizeText(raw.promo1Subtitle, SHOP_STYLE_SUBTITLE_MAX_LENGTH) ??
      DEFAULT_SHOP_STYLE.promo1Subtitle,
    promo1Color: normalizeColor(raw.promo1Color) ?? DEFAULT_SHOP_STYLE.promo1Color,
    promo2Title:
      normalizeText(raw.promo2Title, SHOP_STYLE_TITLE_MAX_LENGTH) ??
      DEFAULT_SHOP_STYLE.promo2Title,
    promo2Subtitle:
      normalizeText(raw.promo2Subtitle, SHOP_STYLE_SUBTITLE_MAX_LENGTH) ??
      DEFAULT_SHOP_STYLE.promo2Subtitle,
    promo2Color: normalizeColor(raw.promo2Color) ?? DEFAULT_SHOP_STYLE.promo2Color,
    categoryIcons,
  };
}

/** True when the settings bag carries a shopStyle object at all. */
export function hasShopStyle(
  settings: Record<string, unknown> | null | undefined,
): boolean {
  if (!settings || typeof settings !== "object") return false;
  const value = settings[SHOP_STYLE_KEY];
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/** The store's configured style (defaults merged in), or null when unset. */
export function readShopStyle(
  settings: Record<string, unknown> | null | undefined,
): ShopStyle | null {
  if (!hasShopStyle(settings)) return null;
  return normalizeShopStyle((settings as Record<string, unknown>)[SHOP_STYLE_KEY]);
}

/** Configured style, or the defaults when unset. */
export function effectiveShopStyle(
  settings: Record<string, unknown> | null | undefined,
): ShopStyle {
  return readShopStyle(settings) ?? normalizeShopStyle(null);
}

/**
 * New settings bag with the shop style set, preserving every other key
 * (priceListStoreName included). Passing null removes the key, which
 * restores the defaults （回復預設）.
 */
export function withShopStyle(
  settings: Record<string, unknown> | null | undefined,
  style: ShopStyle | null,
): Record<string, unknown> {
  const next = { ...(settings ?? {}) };
  if (style) next[SHOP_STYLE_KEY] = normalizeShopStyle(style);
  else delete next[SHOP_STYLE_KEY];
  return next;
}

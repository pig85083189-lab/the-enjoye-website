/**
 * Member-shop （商城） appearance style shown on the member site shop home:
 * the banner carousel images, the text activity banner (shown when there
 * are no banner images), the two promo blocks （福袋專區 / 人氣熱銷） and
 * the managed product categories (name / icon / order / visibility).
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
 *
 * Banners / categories contract (shared with the member site):
 *   banners:    [{ id, imageUrl, linkUrl }]   — array order is display order;
 *               linkUrl may be "" (no link), a site path ("/...") or a full
 *               http(s) URL. Uploaded images live in the existing Finance
 *               storage bucket `special-activity-media` under
 *               {organization_id}/shop-banners/... and imageUrl is the
 *               public proxy URL /api/public/shop-banner-image?path=...
 *               (absolute on this backend's origin when stored; the public
 *               endpoint rewrites it to its own origin).
 *   categories: [{ id, name, icon, iconImageUrl, visible }]  — array
 *               order is display
 *               order. `name` is the value stored on products.category.
 *               AUTO categories are primary: the public endpoint derives
 *               them from shop-visible products' category values (deduped,
 *               empty excluded), so listing a product with a category is
 *               enough — no manual category setup step. The stored
 *               categories are only advanced overrides (icon / order /
 *               hidden, plus rename/delete syncing products via
 *               /api/staff/shop/categories); a stored category with no
 *               shop-visible product is never shown to members, and a new
 *               product category is never blocked by the stored list.
 *               Icons auto-map （精油🌿 保養🧴 福袋🎁 沐浴🛁 新品✨, other
 *               🛍️); a manually stored icon wins over the auto icon.
 *               `icon` is a single emoji (library or custom); when
 *               `iconImageUrl` is non-empty the member site shows that
 *               image instead (uploaded icon, square transparent PNG
 *               recommended 256x256, stored in the same bucket under
 *               {organization_id}/shop-category-icons/... and served via
 *               /api/public/shop-category-icon-image?path=...). Empty
 *               iconImageUrl = use `icon`. Both fields are always present
 *               in normalized / public-endpoint categories.
 *   allIcon / allIconImageUrl: the member shop category row's fixed
 *               「全部」 tile (not a categories[] entry, so it needs its
 *               own fields for the backend to change it). `allIcon` is a
 *               single emoji or "" (unset); a non-empty
 *               `allIconImageUrl` (same upload bucket / proxy / rules as
 *               categories[].iconImageUrl) takes precedence. Both empty
 *               means the member site shows the default 🛍️. Both fields
 *               are always present in normalized / public-endpoint
 *               shopStyle (and mirrored at the endpoint's top level).
 */

export const SHOP_STYLE_KEY = "shopStyle";

export const SHOP_STYLE_CATEGORIES = ["精油", "保養", "福袋", "沐浴", "新品"] as const;
export type ShopStyleCategory = (typeof SHOP_STYLE_CATEGORIES)[number];

export interface ShopBanner {
  id: string;
  imageUrl: string;
  /** "" = no link; otherwise a site path ("/...") or a full http(s) URL. */
  linkUrl: string;
}

export interface ShopCategory {
  id: string;
  /** Stored verbatim on products.category. */
  name: string;
  /** Single emoji; shown when iconImageUrl is empty. */
  icon: string;
  /**
   * Uploaded icon image URL; "" (or absent in older stored data) means
   * use `icon`. Normalized/public categories always carry this field.
   */
  iconImageUrl?: string;
  visible: boolean;
}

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
  /** 「全部」 tile emoji; "" = unset, member site shows 🛍️. */
  allIcon: string;
  /** 「全部」 tile uploaded icon image URL; "" = use allIcon / default. */
  allIconImageUrl: string;
  categoryIcons: Record<ShopStyleCategory, string>;
  banners: ShopBanner[];
  categories: ShopCategory[];
}

/** Default managed categories; names/icons match the member shop tiles. */
export const DEFAULT_SHOP_CATEGORIES: ShopCategory[] = [
  { id: "cat-essential-oil", name: "精油", icon: "🌿", iconImageUrl: "", visible: true },
  { id: "cat-skincare", name: "保養", icon: "🧴", iconImageUrl: "", visible: true },
  { id: "cat-lucky-bag", name: "福袋", icon: "🎁", iconImageUrl: "", visible: true },
  { id: "cat-bath", name: "沐浴", icon: "🛁", iconImageUrl: "", visible: true },
  { id: "cat-new", name: "新品", icon: "✨", iconImageUrl: "", visible: true },
];

export const SHOP_BANNER_MAX_COUNT = 10;
export const SHOP_CATEGORY_MAX_COUNT = 30;
export const SHOP_CATEGORY_NAME_MAX_LENGTH = 20;
export const SHOP_BANNER_IMAGE_URL_MAX_LENGTH = 1000;
export const SHOP_CATEGORY_ICON_IMAGE_URL_MAX_LENGTH = 1000;
/** Uploaded category-icon size cap (bytes); icons are small artwork. */
export const SHOP_CATEGORY_ICON_MAX_BYTES = 1024 * 1024;
export const SHOP_BANNER_LINK_URL_MAX_LENGTH = 500;

/** Public proxy path serving an uploaded shop banner image. */
export const SHOP_BANNER_IMAGE_PATH = "/api/public/shop-banner-image";

/** Public proxy path serving an uploaded shop category icon image. */
export const SHOP_CATEGORY_ICON_IMAGE_PATH =
  "/api/public/shop-category-icon-image";

/** Emoji the member site shows for 「全部」 when allIcon is unset. */
export const DEFAULT_SHOP_ALL_ICON = "🛍️";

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
  allIcon: "",
  allIconImageUrl: "",
  categoryIcons: {
    精油: "🌿",
    保養: "🧴",
    福袋: "🎁",
    沐浴: "🛁",
    新品: "✨",
  },
  banners: [],
  categories: DEFAULT_SHOP_CATEGORIES.map((category) => ({ ...category })),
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

/** Healing/beauty emoji library for the category tiles (45 choices). */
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
  "🌺",
  "🌻",
  "🌷",
  "🪻",
  "🍀",
  "🌱",
  "🫒",
  "🥥",
  "🍋",
  "🍊",
  "🫐",
  "🍓",
  "🌹",
  "💐",
  "🧼",
  "💅",
  "💄",
  "🪞",
  "🎀",
  "💎",
  "🔮",
  "☀️",
  "🌈",
  "🦋",
  "🐚",
  "🧖",
  "🪮",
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

/**
 * A category icon must be exactly one emoji grapheme (ZWJ / skin-tone /
 * variation-selector sequences count as one). Plain text, CJK, digits,
 * multiple emoji and markup are rejected, so a custom-emoji field can
 * never smuggle a long label into the member shop tiles.
 */
export function isValidShopCategoryEmoji(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const icon = value.trim();
  if (!icon || icon.length > 16 || /[\s<>]/.test(icon)) return false;
  if (/[\p{L}\p{N}]/u.test(icon)) return false;
  if (!/\p{Extended_Pictographic}/u.test(icon)) return false;
  try {
    const segmenter = new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    });
    return [...segmenter.segment(icon)].length === 1;
  } catch {
    return icon.length <= 8;
  }
}

function normalizeIcon(value: unknown): string | null {
  if (!isValidShopCategoryEmoji(value)) return null;
  return value.trim();
}


function normalizeId(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const id = value.trim();
  if (!id || id.length > 64 || /[\s<>]/.test(id)) return fallback;
  return id;
}

/**
 * A banner image must be a full http(s) URL or this backend's public
 * banner-image proxy path. Anything else (javascript:, data:, bare text)
 * is rejected so a bad stored value never reaches the member site.
 */
export function isValidShopBannerImageUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = value.trim();
  if (!url || url.length > SHOP_BANNER_IMAGE_URL_MAX_LENGTH) return false;
  if (/[\s<>"]/.test(url)) return false;
  if (url.startsWith(`${SHOP_BANNER_IMAGE_PATH}?path=`)) return true;
  return /^https?:\/\/[^/\s]+/.test(url);
}

/**
 * A category icon image must be a full http(s) URL or this backend's
 * public category-icon proxy path (same rule as banner images).
 * Empty is handled by the caller (means "use the emoji").
 */
export function isValidShopCategoryIconImageUrl(
  value: unknown,
): value is string {
  if (typeof value !== "string") return false;
  const url = value.trim();
  if (!url || url.length > SHOP_CATEGORY_ICON_IMAGE_URL_MAX_LENGTH) {
    return false;
  }
  if (/[\s<>"]/.test(url)) return false;
  if (url.startsWith(`${SHOP_CATEGORY_ICON_IMAGE_PATH}?path=`)) return true;
  return /^https?:\/\/[^/\s]+/.test(url);
}

function normalizeIconImageUrl(value: unknown): string {
  return isValidShopCategoryIconImageUrl(value) ? value.trim() : "";
}

/** Banner link: empty, a site path ("/...", never "//...") or http(s). */
export function isValidShopBannerLinkUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = value.trim();
  if (!url) return true;
  if (url.length > SHOP_BANNER_LINK_URL_MAX_LENGTH) return false;
  if (/[\s<>"]/.test(url)) return false;
  if (url.startsWith("/")) return !url.startsWith("//");
  return /^https?:\/\/[^/\s]+/.test(url);
}

export function normalizeShopBanners(value: unknown): ShopBanner[] {
  if (!Array.isArray(value)) return [];
  const banners: ShopBanner[] = [];
  const seenIds = new Set<string>();
  for (const entry of value) {
    if (banners.length >= SHOP_BANNER_MAX_COUNT) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    if (!isValidShopBannerImageUrl(raw.imageUrl)) continue;
    let id = normalizeId(raw.id, `banner-${banners.length + 1}`);
    if (seenIds.has(id)) id = `${id}-${banners.length + 1}`;
    seenIds.add(id);
    banners.push({
      id,
      imageUrl: (raw.imageUrl as string).trim(),
      linkUrl: isValidShopBannerLinkUrl(raw.linkUrl)
        ? (raw.linkUrl as string).trim()
        : "",
    });
  }
  return banners;
}

export function normalizeShopCategories(
  value: unknown,
  categoryIcons: Record<ShopStyleCategory, string>,
): ShopCategory[] {
  const defaults = () =>
    DEFAULT_SHOP_CATEGORIES.map((category) => ({
      ...category,
      icon:
        categoryIcons[category.name as ShopStyleCategory] ?? category.icon,
    }));
  if (!Array.isArray(value)) return defaults();
  // An explicitly stored empty list means "no manual overrides" — auto
  // categories from products still show; do not resurrect the defaults.
  if (value.length === 0) return [];
  const categories: ShopCategory[] = [];
  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  for (const entry of value) {
    if (categories.length >= SHOP_CATEGORY_MAX_COUNT) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    const name =
      typeof raw.name === "string"
        ? raw.name.replace(/\s+/g, " ").trim()
        : "";
    if (!name || name.length > SHOP_CATEGORY_NAME_MAX_LENGTH) continue;
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    let id = normalizeId(raw.id, `cat-${name}`);
    if (seenIds.has(id)) id = `${id}-${categories.length + 1}`;
    seenIds.add(id);
    categories.push({
      id,
      name,
      icon: normalizeIcon(raw.icon) ?? "✨",
      iconImageUrl: normalizeIconImageUrl(raw.iconImageUrl),
      visible: raw.visible !== false,
    });
  }
  return categories;
}

/** Auto icon for a category name; manual stored icons override this. */
export function defaultShopCategoryIcon(name: string): string {
  const text = name.trim();
  for (const category of DEFAULT_SHOP_CATEGORIES) {
    if (text === category.name) return category.icon;
  }
  // e.g. 臉部保養 -> 🧴, 精油禮盒 -> 🌿 (first known keyword wins).
  for (const category of DEFAULT_SHOP_CATEGORIES) {
    if (text.includes(category.name)) return category.icon;
  }
  return "🛍️";
}

/**
 * Auto shop categories: deduped category values of shop-visible products
 * (pass them in display order, e.g. shop_sort then name), empty excluded.
 * Manual overrides only adjust icon / order / visibility for names that
 * actually have products — they never add an empty category and never
 * block a new product category. Manual order comes first for names it
 * covers; the rest keep first-appearance order.
 */
export function deriveAutoShopCategories(
  productCategoryNames: Iterable<string | null | undefined>,
  manualCategories: ShopCategory[] = [],
): ShopCategory[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const rawName of productCategoryNames) {
    const name = typeof rawName === "string" ? rawName.replace(/\s+/g, " ").trim() : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
    if (names.length >= SHOP_CATEGORY_MAX_COUNT) break;
  }
  const manualByName = new Map(manualCategories.map((c) => [c.name, c]));
  const ordered = [
    ...new Set([
      ...manualCategories.map((c) => c.name).filter((name) => seen.has(name)),
      ...names.filter((name) => !manualByName.has(name)),
    ]),
  ];
  const seenIds = new Set<string>();
  return ordered.map((name) => {
    const manual = manualByName.get(name);
    let id = manual?.id || `cat-${name}`;
    if (seenIds.has(id)) id = `${id}-${seenIds.size + 1}`;
    seenIds.add(id);
    return {
      id,
      name,
      icon: manual?.icon || defaultShopCategoryIcon(name),
      iconImageUrl: normalizeIconImageUrl(manual?.iconImageUrl),
      visible: manual ? manual.visible !== false : true,
    };
  });
}

/**
 * Append categories that existing products already use but that are not in
 * the managed list yet (visible, default icon), so no product silently
 * loses its category when category management is first opened or saved.
 */
export function mergeProductCategories(
  categories: ShopCategory[],
  productCategoryNames: Iterable<string | null | undefined>,
): ShopCategory[] {
  const merged = categories.map((category) => ({
    ...category,
    iconImageUrl: normalizeIconImageUrl(category.iconImageUrl),
  }));
  const seen = new Set(merged.map((category) => category.name));
  for (const rawName of productCategoryNames) {
    if (merged.length >= SHOP_CATEGORY_MAX_COUNT) break;
    const name = typeof rawName === "string" ? rawName.trim() : "";
    if (!name || name.length > SHOP_CATEGORY_NAME_MAX_LENGTH) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    merged.push({
      id: `cat-${name}`,
      name,
      icon: defaultShopCategoryIcon(name),
      iconImageUrl: "",
      visible: true,
    });
  }
  return merged;
}

/**
 * Point a stored banner imageUrl at the serving origin. Uploaded images
 * are stored as an absolute proxy URL on whatever backend origin the
 * upload happened on; the public endpoint rewrites the proxy path onto
 * its own origin so a domain change does not break saved banners.
 * External image URLs pass through unchanged.
 */
function resolveProxyImageUrl(
  imageUrl: string,
  origin: string,
  proxyPath: string,
): string {
  const proxyAt = imageUrl.indexOf(`${proxyPath}?path=`);
  if (proxyAt === 0) return `${origin}${imageUrl}`;
  if (proxyAt > 0 && /^https?:\/\/[^/]+$/.test(imageUrl.slice(0, proxyAt))) {
    return `${origin}${imageUrl.slice(proxyAt)}`;
  }
  return imageUrl;
}

export function resolveShopBannerImageUrl(
  imageUrl: string,
  origin: string,
): string {
  return resolveProxyImageUrl(imageUrl, origin, SHOP_BANNER_IMAGE_PATH);
}

/** Same origin rewrite for an uploaded category icon image URL. */
export function resolveShopCategoryIconImageUrl(
  imageUrl: string,
  origin: string,
): string {
  if (!imageUrl) return "";
  return resolveProxyImageUrl(
    imageUrl,
    origin,
    SHOP_CATEGORY_ICON_IMAGE_PATH,
  );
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
  const categories = normalizeShopCategories(raw.categories, categoryIcons);
  // Keep the legacy categoryIcons in step with managed categories so an
  // older member build still shows the icon the store picked.
  for (const category of categories) {
    if (
      (SHOP_STYLE_CATEGORIES as readonly string[]).includes(category.name)
    ) {
      categoryIcons[category.name as ShopStyleCategory] = category.icon;
    }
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
    // Invalid / missing 「全部」 icon values clear to unset (default 🛍️
    // on the member site) rather than smuggling text into the tile.
    allIcon: normalizeIcon(raw.allIcon) ?? "",
    allIconImageUrl: normalizeIconImageUrl(raw.allIconImageUrl),
    categoryIcons,
    banners: normalizeShopBanners(raw.banners),
    categories,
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

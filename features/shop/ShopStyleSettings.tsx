"use client";

/**
 * 商城樣式設定 (member-shop appearance) for the 商城訂單 page.
 *
 * Storage reuses the price-list store name mechanism exactly: the style
 * lives in the Finance `finance_settings.settings` jsonb under the
 * `shopStyle` key on the per-location row, read/written through
 * POST /api/staff/finance/settings (list / saveSettings) with
 * rowVersion optimistic locking. The whole current settings bag is
 * passed back with only shopStyle changed, so priceListStoreName and
 * every other key are preserved. Write permission is OWNER/MANAGER,
 * enforced server-side; this UI only surfaces it. No new SQL.
 *
 * Includes the banner carousel (banners: [{id,imageUrl,linkUrl}]) and
 * product categories. Categories are AUTO (derived from shop-visible
 * products' category values by /api/staff/shop/categories); the stored
 * categories here are only advanced overrides (icon/order/hidden) and
 * are never a required step — a category with no shop-visible product
 * is not shown to members. Banner uploads reuse the Finance storage
 * bucket `special-activity-media` via /api/staff/shop/banner-media.
 * Category icons: pick from the emoji library, type one custom emoji,
 * or upload an icon image (square transparent PNG 256x256 recommended,
 * 1 MB max) via /api/staff/shop/category-icon-media into the same
 * bucket under {org}/shop-category-icons/...; stored as
 * categories[].iconImageUrl ("" = use the emoji in categories[].icon).
 * Picking/typing an emoji clears the image; removing the image falls
 * back to the emoji. The fixed 「全部」 tile is not a categories[]
 * entry, so it gets the same controls at the top of category
 * management, stored as shopStyle.allIcon / shopStyle.allIconImageUrl
 * (both "" = member site shows the default 🛍️; 清除回復預設 clears
 * both, and 回復預設 removes the whole shopStyle). A
 * category name is the value on products.category, so on save,
 * renames/deletes are synced to products first via
 * /api/staff/shop/categories (rename moves products to the new name,
 * delete clears them to 未分類） — products never silently disappear.
 * The assignment list below sets a shop-visible product's category
 * (existing or a new name, which then auto-appears); price/stock/
 * visibility are never touched here.
 *
 * The member site reads the style from GET /api/public/shop-style.
 * With no banner images it shows the text banner. The free-shipping
 * threshold is not edited here — it stays in 配送設定 and the member
 * site combines it with the banner subtitle.
 */
import { useCallback, useEffect, useState } from "react";
import {
  fetchSmartSettings,
  newIdempotencyKey,
  postSmartSettingsAction,
} from "@/features/finance/smart/smart-client";
import type { SmartFinanceSettings } from "@/lib/finance/smart-metrics";
import {
  DEFAULT_SHOP_ALL_ICON,
  DEFAULT_SHOP_STYLE,
  SHOP_BANNER_MAX_COUNT,
  SHOP_CATEGORY_MAX_COUNT,
  SHOP_CATEGORY_NAME_MAX_LENGTH,
  SHOP_STYLE_COLOR_PRESETS,
  SHOP_STYLE_EMOJI_OPTIONS,
  SHOP_STYLE_SUBTITLE_MAX_LENGTH,
  SHOP_STYLE_TITLE_MAX_LENGTH,
  effectiveShopStyle,
  hasShopStyle,
  isValidShopBannerImageUrl,
  isValidShopCategoryEmoji,
  isValidShopCategoryIconImageUrl,
  isValidShopBannerLinkUrl,
  normalizeShopStyle,
  withShopStyle,
  type ShopBanner,
  type ShopCategory,
  type ShopStyle,
} from "@/lib/shop/shop-style";

const inputCls =
  "mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text bg-surface";
const btnCls =
  "inline-flex min-h-11 items-center justify-center rounded-full px-4 text-[13px] font-medium disabled:opacity-50";
const primaryBtn = `${btnCls} bg-[#7a1f2b] text-white`;
const outlineBtn = `${btnCls} border border-border bg-surface text-text`;
/** Draft/message key for the fixed 「全部」 tile (not a category id). */
const ALL_ICON_ID = "__all";
const smallBtn =
  "inline-flex min-h-11 items-center justify-center rounded-full border border-border bg-surface px-3 text-[12px] font-medium text-text disabled:opacity-50";

interface ShopProductRow {
  id: string;
  name: string;
  category: string;
  imageUrl: string;
}

/** White text on dark colours, dark text on light ones (preview only). */
function textOn(hex: string): string {
  const value = hex.replace("#", "");
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? "#5b2a32" : "#ffffff";
}

function moveItem<T>(items: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

function ColorSwatches({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (hex: string) => void;
}) {
  return (
    <div>
      <span className="text-[12px] text-secondary-text">{label}</span>
      <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label={label}>
        {SHOP_STYLE_COLOR_PRESETS.map((preset) => {
          const selected = value.toLowerCase() === preset.hex;
          return (
            <button
              key={preset.hex}
              type="button"
              disabled={disabled}
              aria-pressed={selected}
              aria-label={`${label}：${preset.label}`}
              title={preset.label}
              onClick={() => onChange(preset.hex)}
              className="flex min-h-11 items-center gap-1.5 rounded-full border px-2.5 text-[12px] text-text disabled:opacity-50"
              style={{
                borderColor: selected ? "#7a1f2b" : undefined,
                borderWidth: selected ? 2 : 1,
                background: "var(--surface, #fff)",
              }}
            >
              <span
                aria-hidden
                className="inline-block h-5 w-5 shrink-0 rounded-full border border-border"
                style={{ background: preset.hex }}
              />
              {preset.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ShopStyleSettings({
  organizationId,
  locationId,
  locationName,
  canManage,
}: {
  organizationId: string;
  locationId: string;
  locationName: string;
  canManage: boolean;
}) {
  const [current, setCurrent] = useState<SmartFinanceSettings | null>(null);
  const [configured, setConfigured] = useState(false);
  const [form, setForm] = useState<ShopStyle>(() => normalizeShopStyle(null));
  const [originalCategories, setOriginalCategories] = useState<ShopCategory[]>([]);
  const [products, setProducts] = useState<ShopProductRow[]>([]);
  const [autoCategoryIds, setAutoCategoryIds] = useState<Set<string>>(new Set());
  const [categoryOptions, setCategoryOptions] = useState<string[]>([]);
  const [catalogError, setCatalogError] = useState("");
  const [assignDraft, setAssignDraft] = useState<Record<string, string>>({});
  const [assignBusy, setAssignBusy] = useState<string | null>(null);
  const [assignMsg, setAssignMsg] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const [uploading, setUploading] = useState(false);
  const [iconUploadingId, setIconUploadingId] = useState<string | null>(null);
  const [iconMsg, setIconMsg] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const [customEmojiDraft, setCustomEmojiDraft] = useState<
    Record<string, string>
  >({});
  const [uploadMsg, setUploadMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [previewBanner, setPreviewBanner] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!canManage || !organizationId || !locationId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError("");
    const payload = await fetchSmartSettings({ organizationId, locationId });
    if (payload.availability !== "ready" || !payload.settings) {
      setLoading(false);
      setCurrent(null);
      setLoadError(payload.message || "商城樣式暫時讀取不到，未顯示假設定。");
      return;
    }
    const style = effectiveShopStyle(payload.settings.settings);
    // Auto categories (from shop-visible products) plus manual-only
    // overrides, so saving never drops an override and empty manual
    // categories are clearly marked as not shown to members.
    let categories: ShopCategory[] = [];
    let autoIds = new Set<string>();
    let options: string[] = [];
    let shopProducts: ShopProductRow[] = [];
    let nextCatalogError = "";
    try {
      const response = await fetch(
        `/api/staff/shop/categories?organizationId=${encodeURIComponent(organizationId)}&locationId=${encodeURIComponent(locationId)}`,
        { cache: "no-store" },
      );
      const data = (await response.json().catch(() => null)) as {
        categories?: ShopCategory[];
        autoCategories?: ShopCategory[];
        categoryOptions?: string[];
        products?: ShopProductRow[];
        error?: string;
      } | null;
      if (!response.ok || !data?.categories) {
        nextCatalogError =
          data?.error || "商品分類清單暫時讀取不到，分類管理與商品指派先不要儲存。";
      } else {
        categories = data.categories;
        autoIds = new Set((data.autoCategories ?? []).map((c) => c.id));
        options = data.categoryOptions ?? [];
        shopProducts = data.products ?? [];
      }
    } catch {
      nextCatalogError = "商品分類清單暫時讀取不到，分類管理與商品指派先不要儲存。";
    }
    setLoading(false);
    setCurrent(payload.settings);
    setConfigured(hasShopStyle(payload.settings.settings));
    setForm({ ...style, categories });
    setOriginalCategories(categories);
    setAutoCategoryIds(autoIds);
    setCategoryOptions(options);
    setProducts(shopProducts);
    setCatalogError(nextCatalogError);
    setAssignDraft({});
    setAssignMsg({});
    setPreviewBanner(0);
  }, [canManage, organizationId, locationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const disabled = busy || loading || !current;

  async function postCategoryAction(body: Record<string, unknown>): Promise<boolean> {
    try {
      const response = await fetch("/api/staff/shop/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * Sync category renames/deletes to products.category before saving the
   * style. Clears run first, then renames in an order where a rename
   * target is never another pending rename's source (A→B, B→C runs B→C
   * first), so products land in the right category. Every step is
   * idempotent, so retrying a failed save is safe.
   */
  async function syncCategoryChanges(): Promise<boolean> {
    const formById = new Map(form.categories.map((category) => [category.id, category]));
    for (const original of originalCategories) {
      if (!formById.has(original.id)) {
        if (!(await postCategoryAction({ action: "clear", name: original.name }))) {
          return false;
        }
      }
    }
    const renames = originalCategories
      .filter((original) => {
        const next = formById.get(original.id);
        return next && next.name.trim() !== original.name;
      })
      .map((original) => ({
        from: original.name,
        to: formById.get(original.id)!.name.trim(),
      }));
    const pending = [...renames];
    while (pending.length > 0) {
      const index = pending.findIndex(
        (rename) => !pending.some((other) => other !== rename && other.from === rename.to),
      );
      const [rename] = pending.splice(index === -1 ? 0 : index, 1);
      if (!(await postCategoryAction({ action: "rename", ...rename }))) {
        return false;
      }
    }
    return true;
  }

  async function save(style: ShopStyle | null, doneText: string): Promise<boolean> {
    if (!current) return false;
    setBusy(true);
    setMsg(null);
    const result = await postSmartSettingsAction({
      organizationId,
      locationId,
      action: "saveSettings",
      data: {
        scope: "location",
        currency: current.currency ?? "TWD",
        timezone: current.timezone ?? "Asia/Taipei",
        settings: withShopStyle(current.settings, style),
        cardFeeBps: current.cardFeeBps ?? null,
        targetBasis: current.targetBasis ?? "NET_RECEIPTS",
        monthCloseLockDay: current.monthCloseLockDay ?? null,
        recurringAutoPost: current.recurringAutoPost ?? false,
        rowVersion:
          current.source === "location" ? (current.rowVersion ?? null) : null,
      },
      idempotencyKey: newIdempotencyKey("saveShopStyle"),
    });
    setBusy(false);
    if (!result.ok) {
      setMsg({ ok: false, text: result.message });
      // rowVersion may have moved; re-read so the next save uses fresh data.
      void load();
      return false;
    }
    setMsg({ ok: true, text: doneText });
    await load();
    return true;
  }

  async function saveForm() {
    const titles: Array<[string, string]> = [
      ["橫幅標題", form.bannerTitle],
      ["活動塊 1 標題", form.promo1Title],
      ["活動塊 2 標題", form.promo2Title],
    ];
    const subtitles: Array<[string, string]> = [
      ["橫幅副標", form.bannerSubtitle],
      ["活動塊 1 副標", form.promo1Subtitle],
      ["活動塊 2 副標", form.promo2Subtitle],
    ];
    for (const [label, value] of titles) {
      if (!value.trim() || value.trim().length > SHOP_STYLE_TITLE_MAX_LENGTH) {
        setMsg({
          ok: false,
          text: `${label}請填 1–${SHOP_STYLE_TITLE_MAX_LENGTH} 個字，未儲存。`,
        });
        return;
      }
    }
    for (const [label, value] of subtitles) {
      if (!value.trim() || value.trim().length > SHOP_STYLE_SUBTITLE_MAX_LENGTH) {
        setMsg({
          ok: false,
          text: `${label}請填 1–${SHOP_STYLE_SUBTITLE_MAX_LENGTH} 個字，未儲存。`,
        });
        return;
      }
    }
    for (const [index, banner] of form.banners.entries()) {
      if (!isValidShopBannerImageUrl(banner.imageUrl)) {
        setMsg({
          ok: false,
          text: `第 ${index + 1} 張橫幅圖還沒上傳或圖片網址不正確，未儲存。`,
        });
        return;
      }
      if (!isValidShopBannerLinkUrl(banner.linkUrl)) {
        setMsg({
          ok: false,
          text: `第 ${index + 1} 張橫幅的連結不正確，請填站內路徑（/ 開頭）或完整網址（https:// 開頭），未儲存。`,
        });
        return;
      }
    }
    if (form.allIcon && !isValidShopCategoryEmoji(form.allIcon)) {
      setMsg({
        ok: false,
        text: "分類「全部」的圖示請選一個 emoji 或輸入單一 emoji（不要文字），未儲存。",
      });
      return;
    }
    if (
      form.allIconImageUrl &&
      !isValidShopCategoryIconImageUrl(form.allIconImageUrl)
    ) {
      setMsg({
        ok: false,
        text: "分類「全部」的圖示圖片不正確，請重新上傳或移除圖片，未儲存。",
      });
      return;
    }
    // Zero manual categories is fine: auto categories come from
    // shop-visible products and need no manual setup.
    const names = new Set<string>();
    for (const category of form.categories) {
      const name = category.name.trim();
      if (!name || name.length > SHOP_CATEGORY_NAME_MAX_LENGTH) {
        setMsg({
          ok: false,
          text: `分類名稱請填 1–${SHOP_CATEGORY_NAME_MAX_LENGTH} 個字，未儲存。`,
        });
        return;
      }
      if (names.has(name)) {
        setMsg({ ok: false, text: `分類名稱「${name}」重複，未儲存。` });
        return;
      }
      names.add(name);
      if (!isValidShopCategoryEmoji(category.icon)) {
        setMsg({
          ok: false,
          text: `分類「${name}」的圖示請選一個 emoji 或輸入單一 emoji（不要文字），未儲存。`,
        });
        return;
      }
      if (
        category.iconImageUrl &&
        !isValidShopCategoryIconImageUrl(category.iconImageUrl)
      ) {
        setMsg({
          ok: false,
          text: `分類「${name}」的圖示圖片不正確，請重新上傳或移除圖片，未儲存。`,
        });
        return;
      }
    }
    if (catalogError) {
      setMsg({ ok: false, text: `${catalogError}未儲存。` });
      return;
    }
    setBusy(true);
    setMsg(null);
    const synced = await syncCategoryChanges();
    setBusy(false);
    if (!synced) {
      setMsg({
        ok: false,
        text: "商品分類同步未完成，商城樣式未儲存；請稍後再按一次儲存（已同步的部分不會重複出錯）。",
      });
      return;
    }
    await save(
      normalizeShopStyle(form),
      "商城樣式已儲存，重新整理後仍會保留；會員站重新整理後更新",
    );
  }

  function resetToDefault() {
    if (
      !window.confirm(
        "確定回復預設商城樣式？自訂的橫幅圖、標題、顏色、「全部」與分類圖示（emoji 與上傳圖片）／排序／隱藏設定會清除（「全部」回復預設 🛍️）；商品本身的分類不會改，已上架商品的分類仍會自動顯示。",
      )
    ) {
      return;
    }
    void save(null, "已回復預設商城樣式；商品分類仍依已上架商品自動顯示，會員站重新整理後更新");
  }

  async function uploadBanners(files: FileList | null) {
    if (!files || files.length === 0) return;
    const room = SHOP_BANNER_MAX_COUNT - form.banners.length;
    if (room <= 0) {
      setUploadMsg({ ok: false, text: `橫幅圖最多 ${SHOP_BANNER_MAX_COUNT} 張，請先刪除不要的。` });
      return;
    }
    const selected = Array.from(files).slice(0, room);
    setUploading(true);
    setUploadMsg(null);
    const added: ShopBanner[] = [];
    let failed = 0;
    for (const file of selected) {
      try {
        const body = new FormData();
        body.set("organizationId", organizationId);
        body.set("file", file);
        const response = await fetch("/api/staff/shop/banner-media", {
          method: "POST",
          body,
        });
        const data = (await response.json().catch(() => null)) as {
          imageUrl?: string;
          error?: string;
        } | null;
        if (!response.ok || !data?.imageUrl) {
          failed += 1;
          setUploadMsg({
            ok: false,
            text: data?.error || "橫幅圖上傳失敗，請稍後再試。",
          });
          continue;
        }
        added.push({ id: crypto.randomUUID(), imageUrl: data.imageUrl, linkUrl: "" });
      } catch {
        failed += 1;
        setUploadMsg({ ok: false, text: "橫幅圖上傳失敗，請稍後再試。" });
      }
    }
    setUploading(false);
    if (added.length > 0) {
      setForm((prev) => ({
        ...prev,
        banners: [...prev.banners, ...added].slice(0, SHOP_BANNER_MAX_COUNT),
      }));
      if (failed === 0) {
        setUploadMsg({
          ok: true,
          text: `已上傳 ${added.length} 張，排好順序、填好連結後按下方「儲存商城樣式」。`,
        });
      }
    }
  }

  /** Upload one category-icon image (shared by categories and 「全部」). */
  async function uploadIconImage(
    file: File,
  ): Promise<{ imageUrl?: string; error?: string }> {
    try {
      const body = new FormData();
      body.set("organizationId", organizationId);
      body.set("file", file);
      const response = await fetch("/api/staff/shop/category-icon-media", {
        method: "POST",
        body,
      });
      const data = (await response.json().catch(() => null)) as {
        imageUrl?: string;
        error?: string;
      } | null;
      if (!response.ok || !data?.imageUrl) {
        return { error: data?.error || "圖示圖片上傳失敗，請稍後再試。" };
      }
      return { imageUrl: data.imageUrl };
    } catch {
      return { error: "圖示圖片上傳失敗，請稍後再試。" };
    }
  }

  async function uploadCategoryIcon(index: number, file: File | null) {
    if (!file) return;
    const category = form.categories[index];
    if (!category) return;
    setIconUploadingId(category.id);
    setIconMsg((prev) => {
      const next = { ...prev };
      delete next[category.id];
      return next;
    });
    const result = await uploadIconImage(file);
    if (!result.imageUrl) {
      setIconMsg((prev) => ({
        ...prev,
        [category.id]: {
          ok: false,
          text: result.error || "圖示圖片上傳失敗，請稍後再試。",
        },
      }));
    } else {
      setCategory(index, { iconImageUrl: result.imageUrl });
      setIconMsg((prev) => ({
        ...prev,
        [category.id]: {
          ok: true,
          text: "圖示圖片已上傳，按下方「儲存商城樣式」後會員站才會顯示。",
        },
      }));
    }
    setIconUploadingId(null);
  }

  function applyCustomEmoji(index: number) {
    const category = form.categories[index];
    if (!category) return;
    const draft = (customEmojiDraft[category.id] ?? "").trim();
    if (!isValidShopCategoryEmoji(draft)) {
      setIconMsg((prev) => ({
        ...prev,
        [category.id]: {
          ok: false,
          text: "請輸入單一 emoji（例如 🦄），不要文字或多個 emoji。",
        },
      }));
      return;
    }
    setCategory(index, { icon: draft, iconImageUrl: "" });
    setIconMsg((prev) => ({
      ...prev,
      [category.id]: {
        ok: true,
        text: `已改用 ${draft}，按下方「儲存商城樣式」後生效。`,
      },
    }));
  }

  async function uploadAllIcon(file: File | null) {
    if (!file) return;
    setIconUploadingId(ALL_ICON_ID);
    setIconMsg((prev) => {
      const next = { ...prev };
      delete next[ALL_ICON_ID];
      return next;
    });
    const result = await uploadIconImage(file);
    if (!result.imageUrl) {
      setIconMsg((prev) => ({
        ...prev,
        [ALL_ICON_ID]: {
          ok: false,
          text: result.error || "圖示圖片上傳失敗，請稍後再試。",
        },
      }));
    } else {
      set({ allIconImageUrl: result.imageUrl });
      setIconMsg((prev) => ({
        ...prev,
        [ALL_ICON_ID]: {
          ok: true,
          text: "「全部」圖示圖片已上傳，按下方「儲存商城樣式」後會員站才會顯示。",
        },
      }));
    }
    setIconUploadingId(null);
  }

  function applyAllCustomEmoji() {
    const draft = (customEmojiDraft[ALL_ICON_ID] ?? "").trim();
    if (!isValidShopCategoryEmoji(draft)) {
      setIconMsg((prev) => ({
        ...prev,
        [ALL_ICON_ID]: {
          ok: false,
          text: "請輸入單一 emoji（例如 🦄），不要文字或多個 emoji。",
        },
      }));
      return;
    }
    set({ allIcon: draft, allIconImageUrl: "" });
    setIconMsg((prev) => ({
      ...prev,
      [ALL_ICON_ID]: {
        ok: true,
        text: `「全部」已改用 ${draft}，按下方「儲存商城樣式」後生效。`,
      },
    }));
  }

  async function assignProductCategory(product: ShopProductRow) {
    const category = assignDraft[product.id] ?? product.category;
    setAssignBusy(product.id);
    const ok = await postCategoryAction({
      action: "assign",
      productId: product.id,
      category,
    });
    setAssignBusy(null);
    if (!ok) {
      setAssignMsg((prev) => ({
        ...prev,
        [product.id]: { ok: false, text: "儲存失敗，請稍後再試" },
      }));
      return;
    }
    setProducts((prev) =>
      prev.map((row) => (row.id === product.id ? { ...row, category } : row)),
    );
    if (category) {
      setCategoryOptions((prev) =>
        prev.includes(category) ? prev : [category, ...prev],
      );
    }
    setAssignMsg((prev) => ({
      ...prev,
      [product.id]: {
        ok: true,
        text: category
          ? `已儲存，「${category}」會自動出現在商城分類`
          : "已儲存，改為未分類",
      },
    }));
  }

  const set = (patch: Partial<ShopStyle>) => setForm((prev) => ({ ...prev, ...patch }));
  const setBanner = (index: number, patch: Partial<ShopBanner>) =>
    setForm((prev) => ({
      ...prev,
      banners: prev.banners.map((banner, i) =>
        i === index ? { ...banner, ...patch } : banner,
      ),
    }));
  const setCategory = (index: number, patch: Partial<ShopCategory>) =>
    setForm((prev) => ({
      ...prev,
      categories: prev.categories.map((category, i) =>
        i === index ? { ...category, ...patch } : category,
      ),
    }));

  if (!canManage) {
    return (
      <section className="mt-4 rounded-2xl border border-border bg-surface p-4">
        <h2 className="text-[15px] font-semibold text-text">商城樣式設定</h2>
        <p className="mt-2 text-[13px] text-secondary-text">
          商城樣式（橫幅圖、活動塊、商品分類）請店主／店長處理。
        </p>
      </section>
    );
  }

  const previewBanners = form.banners.filter((banner) =>
    isValidShopBannerImageUrl(banner.imageUrl),
  );
  const previewIndex = Math.min(previewBanner, Math.max(previewBanners.length - 1, 0));
  const visibleCategories = form.categories.filter(
    (category) => category.visible && autoCategoryIds.has(category.id),
  );

  return (
    <section className="mt-4 rounded-2xl border border-border bg-surface p-4">
      <h2 className="text-[15px] font-semibold text-text">商城樣式設定</h2>
      <p className="mt-1 text-[12px] leading-relaxed text-secondary-text">
        會員站商城首頁的橫幅輪播圖、兩個活動塊與商品分類，每家店各自設定
        {locationName ? `（目前分店：${locationName}）` : ""}。
        {configured ? "目前是自訂樣式。" : "目前未設定，顯示預設樣式。"}
        免運門檻不在這裡改，請到「配送設定」；會員站會把免運門檻跟橫幅副標一起顯示，副標不要寫金額。
      </p>

      {!locationId ? (
        <p className="mt-3 text-[13px] text-danger" role="alert">
          目前沒有選到分店，請先切換到要設定的分店再回來，未儲存任何設定。
        </p>
      ) : loading ? (
        <p className="mt-3 text-[13px] text-secondary-text">讀取中…</p>
      ) : loadError ? (
        <div className="mt-3">
          <p className="text-[13px] text-danger" role="alert">
            {loadError}
          </p>
          <button type="button" className={`${outlineBtn} mt-2`} onClick={() => void load()}>
            重新讀取
          </button>
        </div>
      ) : (
        <>
          {/* Live preview, mirroring the member shop home blocks. */}
          <div className="mt-4" aria-label="商城樣式預覽">
            {previewBanners.length > 0 ? (
              <div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewBanners[previewIndex].imageUrl}
                  alt="橫幅輪播圖預覽"
                  className="aspect-[16/9] w-full rounded-2xl object-cover"
                />
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {previewBanners.map((banner, index) => (
                    <button
                      key={banner.id}
                      type="button"
                      aria-label={`預覽第 ${index + 1} 張橫幅圖`}
                      aria-pressed={index === previewIndex}
                      onClick={() => setPreviewBanner(index)}
                      className="min-h-11 rounded-full border px-3 text-[12px] text-text"
                      style={{
                        borderColor: index === previewIndex ? "#7a1f2b" : undefined,
                        borderWidth: index === previewIndex ? 2 : 1,
                      }}
                    >
                      {index + 1}
                    </button>
                  ))}
                  <span className="text-[12px] text-secondary-text">
                    會員站會依順序輪播這 {previewBanners.length} 張
                    {previewBanners[previewIndex].linkUrl
                      ? `；這張點了會去 ${previewBanners[previewIndex].linkUrl}`
                      : "；這張沒有連結"}
                  </span>
                </div>
              </div>
            ) : (
              <div>
                <div
                  className="rounded-2xl px-4 py-4"
                  style={{ background: form.bannerColor, color: textOn(form.bannerColor) }}
                >
                  <strong className="block text-[20px]">{form.bannerTitle || "（橫幅標題）"}</strong>
                  <span className="mt-1 block text-[13px] opacity-90">
                    {form.bannerSubtitle || "（橫幅副標）"}
                  </span>
                </div>
                <p className="mt-1.5 text-[12px] text-secondary-text">
                  目前沒有橫幅圖，會員站顯示上面的文字橫幅；上傳橫幅圖後改顯示輪播圖。
                </p>
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5 text-center">
                <div className="min-w-16 flex-1 rounded-xl border border-border px-1 py-2 text-[12px] font-medium text-text">
                  {form.allIconImageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={form.allIconImageUrl}
                      alt=""
                      className="mx-auto block h-7 w-7 object-contain"
                    />
                  ) : (
                    <span aria-hidden className="block text-[20px]">
                      {form.allIcon || DEFAULT_SHOP_ALL_ICON}
                    </span>
                  )}
                  全部
                </div>
                {visibleCategories.map((category) => (
                  <div
                    key={category.id}
                    className="min-w-16 flex-1 rounded-xl border border-border px-1 py-2 text-[12px] font-medium text-text"
                  >
                    {category.iconImageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={category.iconImageUrl}
                        alt=""
                        className="mx-auto block h-7 w-7 object-contain"
                      />
                    ) : (
                      <span aria-hidden className="block text-[20px]">
                        {category.icon}
                      </span>
                    )}
                    {category.name || "（分類）"}
                  </div>
                ))}
            </div>
            {visibleCategories.length === 0 ? (
              <p className="mt-2 text-[12px] text-secondary-text">
                目前沒有已上架商品的分類，會員站只顯示「全部」，不顯示空分類。
              </p>
            ) : null}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <div
                className="rounded-2xl px-4 py-3"
                style={{ background: form.promo1Color, color: textOn(form.promo1Color) }}
              >
                <strong className="block text-[16px]">{form.promo1Title || "（活動塊 1）"}</strong>
                <span className="mt-0.5 block text-[12px] opacity-90">
                  {form.promo1Subtitle}
                </span>
              </div>
              <div
                className="rounded-2xl px-4 py-3"
                style={{ background: form.promo2Color, color: textOn(form.promo2Color) }}
              >
                <strong className="block text-[16px]">{form.promo2Title || "（活動塊 2）"}</strong>
                <span className="mt-0.5 block text-[12px] opacity-90">
                  {form.promo2Subtitle}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 grid gap-4">
            <fieldset className="grid gap-3">
              <legend className="text-[14px] font-semibold text-text">橫幅輪播圖</legend>
              <p className="text-[12px] leading-relaxed text-secondary-text">
                建議尺寸 1200×675（16:9），png／jpg／webp／gif，3 MB
                以內，最多 {SHOP_BANNER_MAX_COUNT} 張，依下方順序輪播。
                每張可填連結（選填）：站內路徑如 /member/shop 或完整網址。
                沒有圖時會員站顯示文字橫幅。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <label className={`${outlineBtn} cursor-pointer`}>
                  {uploading ? "上傳中…" : "上傳橫幅圖（可多選）"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    className="hidden"
                    disabled={disabled || uploading}
                    onChange={(event) => {
                      void uploadBanners(event.target.files);
                      event.target.value = "";
                    }}
                  />
                </label>
                <button
                  type="button"
                  className={outlineBtn}
                  disabled={disabled || form.banners.length >= SHOP_BANNER_MAX_COUNT}
                  onClick={() =>
                    set({
                      banners: [
                        ...form.banners,
                        { id: crypto.randomUUID(), imageUrl: "", linkUrl: "" },
                      ],
                    })
                  }
                >
                  用圖片網址新增
                </button>
                {uploadMsg ? (
                  <span
                    className={`text-[13px] ${uploadMsg.ok ? "text-[#5C7F66]" : "text-danger"}`}
                    role={uploadMsg.ok ? undefined : "alert"}
                  >
                    {uploadMsg.text}
                  </span>
                ) : null}
              </div>
              {form.banners.map((banner, index) => (
                <div
                  key={banner.id}
                  className="grid gap-2 rounded-2xl border border-border p-3"
                >
                  <div className="flex items-center gap-3">
                    {isValidShopBannerImageUrl(banner.imageUrl) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={banner.imageUrl}
                        alt={`第 ${index + 1} 張橫幅圖`}
                        className="aspect-[16/9] w-28 shrink-0 rounded-xl object-cover"
                      />
                    ) : (
                      <span className="flex aspect-[16/9] w-28 shrink-0 items-center justify-center rounded-xl border border-dashed border-border text-[12px] text-secondary-text">
                        尚無圖片
                      </span>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        className={smallBtn}
                        disabled={disabled || index === 0}
                        aria-label={`第 ${index + 1} 張橫幅圖上移`}
                        onClick={() => set({ banners: moveItem(form.banners, index, -1) })}
                      >
                        上移
                      </button>
                      <button
                        type="button"
                        className={smallBtn}
                        disabled={disabled || index === form.banners.length - 1}
                        aria-label={`第 ${index + 1} 張橫幅圖下移`}
                        onClick={() => set({ banners: moveItem(form.banners, index, 1) })}
                      >
                        下移
                      </button>
                      <button
                        type="button"
                        className={smallBtn}
                        disabled={disabled}
                        aria-label={`刪除第 ${index + 1} 張橫幅圖`}
                        onClick={() =>
                          set({
                            banners: form.banners.filter((_, i) => i !== index),
                          })
                        }
                      >
                        刪除
                      </button>
                    </div>
                  </div>
                  <label className="text-[12px] text-secondary-text">
                    第 {index + 1} 張圖片網址（上傳後自動填入）
                    <input
                      className={inputCls}
                      value={banner.imageUrl}
                      disabled={disabled}
                      placeholder="https://…"
                      inputMode="url"
                      onChange={(event) =>
                        setBanner(index, { imageUrl: event.target.value })
                      }
                    />
                  </label>
                  <label className="text-[12px] text-secondary-text">
                    點圖連結（選填，站內路徑或完整網址）
                    <input
                      className={inputCls}
                      value={banner.linkUrl}
                      disabled={disabled}
                      placeholder="例：/member/shop 或 https://…"
                      onChange={(event) =>
                        setBanner(index, { linkUrl: event.target.value })
                      }
                    />
                  </label>
                </div>
              ))}
            </fieldset>

            <fieldset className="grid gap-3">
              <legend className="text-[14px] font-semibold text-text">
                文字橫幅（沒有橫幅圖時顯示）
              </legend>
              <label className="text-[12px] text-secondary-text">
                橫幅標題
                <input
                  className={inputCls}
                  value={form.bannerTitle}
                  maxLength={SHOP_STYLE_TITLE_MAX_LENGTH}
                  disabled={disabled}
                  placeholder={`例：${DEFAULT_SHOP_STYLE.bannerTitle}`}
                  onChange={(e) => set({ bannerTitle: e.target.value })}
                />
              </label>
              <label className="text-[12px] text-secondary-text">
                橫幅副標（不要寫免運金額，門檻讀配送設定）
                <input
                  className={inputCls}
                  value={form.bannerSubtitle}
                  maxLength={SHOP_STYLE_SUBTITLE_MAX_LENGTH}
                  disabled={disabled}
                  placeholder={`例：${DEFAULT_SHOP_STYLE.bannerSubtitle}`}
                  onChange={(e) => set({ bannerSubtitle: e.target.value })}
                />
              </label>
              <ColorSwatches
                label="橫幅顏色"
                value={form.bannerColor}
                disabled={disabled}
                onChange={(hex) => set({ bannerColor: hex })}
              />
            </fieldset>

            <fieldset className="grid gap-3">
              <legend className="text-[14px] font-semibold text-text">活動塊 1</legend>
              <label className="text-[12px] text-secondary-text">
                標題
                <input
                  className={inputCls}
                  value={form.promo1Title}
                  maxLength={SHOP_STYLE_TITLE_MAX_LENGTH}
                  disabled={disabled}
                  placeholder={`例：${DEFAULT_SHOP_STYLE.promo1Title}`}
                  onChange={(e) => set({ promo1Title: e.target.value })}
                />
              </label>
              <label className="text-[12px] text-secondary-text">
                副標
                <input
                  className={inputCls}
                  value={form.promo1Subtitle}
                  maxLength={SHOP_STYLE_SUBTITLE_MAX_LENGTH}
                  disabled={disabled}
                  placeholder={`例：${DEFAULT_SHOP_STYLE.promo1Subtitle}`}
                  onChange={(e) => set({ promo1Subtitle: e.target.value })}
                />
              </label>
              <ColorSwatches
                label="活動塊 1 顏色"
                value={form.promo1Color}
                disabled={disabled}
                onChange={(hex) => set({ promo1Color: hex })}
              />
            </fieldset>

            <fieldset className="grid gap-3">
              <legend className="text-[14px] font-semibold text-text">活動塊 2</legend>
              <label className="text-[12px] text-secondary-text">
                標題
                <input
                  className={inputCls}
                  value={form.promo2Title}
                  maxLength={SHOP_STYLE_TITLE_MAX_LENGTH}
                  disabled={disabled}
                  placeholder={`例：${DEFAULT_SHOP_STYLE.promo2Title}`}
                  onChange={(e) => set({ promo2Title: e.target.value })}
                />
              </label>
              <label className="text-[12px] text-secondary-text">
                副標
                <input
                  className={inputCls}
                  value={form.promo2Subtitle}
                  maxLength={SHOP_STYLE_SUBTITLE_MAX_LENGTH}
                  disabled={disabled}
                  placeholder={`例：${DEFAULT_SHOP_STYLE.promo2Subtitle}`}
                  onChange={(e) => set({ promo2Subtitle: e.target.value })}
                />
              </label>
              <ColorSwatches
                label="活動塊 2 顏色"
                value={form.promo2Color}
                disabled={disabled}
                onChange={(hex) => set({ promo2Color: hex })}
              />
            </fieldset>

            <fieldset className="grid gap-3">
              <legend className="text-[14px] font-semibold text-text">
                商品分類（自動，進階設定選填）
              </legend>
              <p className="text-[12px] leading-relaxed text-secondary-text">
                分類會依已上架商品自動產生，不用先在這裡新增：在商品管理一鍵上架時選／填分類即可，
                新分類會自己出現在會員站。沒有上架商品的分類不會顯示。
                這裡只是進階調整圖示、排序與隱藏；關掉「顯示」只是不在分類列出現，商品還在。
                圖示可從圖示庫選 emoji、自己輸入單一 emoji，或上傳自己的圖示圖片
                （正方形透明 PNG、建議 256×256，1 MB 以內）；有圖片時會員站顯示圖片，
                移除圖片就改回 emoji。最上面的「全部」是會員站分類列固定的第一個，
                圖示一樣可以這樣換；清除後回復預設 🛍️。
                改名按儲存後，使用該分類的商品會一起改成新名稱，不會消失。
                刪除分類按儲存後，使用該分類的商品會改為未分類（商品不刪除）。
              </p>
              <div className="grid gap-2 rounded-2xl border border-border p-3">
                <span className="text-[11px] font-medium text-secondary-text">
                  固定分類・會員站分類列第一個
                </span>
                <div className="flex items-end gap-2">
                  <span
                    aria-hidden
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border text-[22px]"
                  >
                    {form.allIconImageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={form.allIconImageUrl}
                        alt=""
                        className="h-8 w-8 object-contain"
                      />
                    ) : (
                      form.allIcon || DEFAULT_SHOP_ALL_ICON
                    )}
                  </span>
                  <label className="w-24 shrink-0 text-[12px] text-secondary-text">
                    圖示庫
                    <select
                      className={inputCls}
                      value={form.allIcon || DEFAULT_SHOP_ALL_ICON}
                      disabled={disabled || iconUploadingId === ALL_ICON_ID}
                      aria-label="分類「全部」圖示庫"
                      onChange={(event) =>
                        set({
                          allIcon: event.target.value,
                          allIconImageUrl: "",
                        })
                      }
                    >
                      {(SHOP_STYLE_EMOJI_OPTIONS.includes(
                        form.allIcon || DEFAULT_SHOP_ALL_ICON,
                      )
                        ? SHOP_STYLE_EMOJI_OPTIONS
                        : [
                            form.allIcon || DEFAULT_SHOP_ALL_ICON,
                            ...SHOP_STYLE_EMOJI_OPTIONS,
                          ]
                      ).map((emoji) => (
                        <option key={emoji} value={emoji}>
                          {emoji}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="flex min-h-11 min-w-0 flex-1 items-center text-[14px] font-medium text-text">
                    全部
                  </span>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="w-32 shrink-0 text-[12px] text-secondary-text">
                    自訂 emoji
                    <input
                      className={inputCls}
                      value={customEmojiDraft[ALL_ICON_ID] ?? ""}
                      maxLength={16}
                      disabled={disabled || iconUploadingId === ALL_ICON_ID}
                      placeholder="例：🦄"
                      aria-label="分類「全部」自訂 emoji"
                      onChange={(event) =>
                        setCustomEmojiDraft((prev) => ({
                          ...prev,
                          [ALL_ICON_ID]: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className={smallBtn}
                    disabled={disabled || iconUploadingId === ALL_ICON_ID}
                    onClick={applyAllCustomEmoji}
                  >
                    套用 emoji
                  </button>
                  <label
                    className={`${smallBtn} cursor-pointer ${
                      disabled || iconUploadingId === ALL_ICON_ID
                        ? "pointer-events-none opacity-50"
                        : ""
                    }`}
                  >
                    {iconUploadingId === ALL_ICON_ID
                      ? "上傳中…"
                      : form.allIconImageUrl
                        ? "換圖示圖片"
                        : "上傳圖示圖片"}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      disabled={disabled || iconUploadingId === ALL_ICON_ID}
                      aria-label="分類「全部」上傳圖示圖片"
                      onChange={(event) => {
                        void uploadAllIcon(event.target.files?.[0] ?? null);
                        event.target.value = "";
                      }}
                    />
                  </label>
                  {form.allIconImageUrl ? (
                    <button
                      type="button"
                      className={smallBtn}
                      disabled={disabled || iconUploadingId === ALL_ICON_ID}
                      onClick={() => set({ allIconImageUrl: "" })}
                    >
                      移除圖片（改用 emoji）
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={smallBtn}
                    disabled={
                      disabled ||
                      iconUploadingId === ALL_ICON_ID ||
                      (!form.allIcon && !form.allIconImageUrl)
                    }
                    onClick={() => {
                      set({ allIcon: "", allIconImageUrl: "" });
                      setIconMsg((prev) => ({
                        ...prev,
                        [ALL_ICON_ID]: {
                          ok: true,
                          text: `「全部」已清除，回復預設 ${DEFAULT_SHOP_ALL_ICON}；按下方「儲存商城樣式」後生效。`,
                        },
                      }));
                    }}
                  >
                    清除（回復預設 {DEFAULT_SHOP_ALL_ICON}）
                  </button>
                </div>
                <p className="text-[12px] leading-relaxed text-secondary-text">
                  圖示圖片建議正方形透明 PNG 256×256，png／jpg／webp／gif、1
                  MB 以內。有圖片時會員站顯示圖片；選圖示庫或套用自訂 emoji
                  會改回 emoji。改完按下方「儲存商城樣式」。
                </p>
                {iconMsg[ALL_ICON_ID] ? (
                  <p
                    className={`text-[13px] ${
                      iconMsg[ALL_ICON_ID].ok ? "text-[#5C7F66]" : "text-danger"
                    }`}
                    role={iconMsg[ALL_ICON_ID].ok ? undefined : "alert"}
                  >
                    {iconMsg[ALL_ICON_ID].text}
                  </p>
                ) : null}
              </div>
              {form.categories.length === 0 ? (
                <p className="text-[13px] text-secondary-text">
                  目前沒有已上架商品分類，也沒有手動設定。先到商品管理一鍵上架商品並填分類，分類就會自動出現。
                </p>
              ) : null}
              {catalogError ? (
                <p className="text-[13px] text-danger" role="alert">
                  {catalogError}
                </p>
              ) : null}
              {form.categories.map((category, index) => (
                <div
                  key={category.id}
                  className="grid gap-2 rounded-2xl border border-border p-3"
                >
                  <span className="text-[11px] font-medium text-secondary-text">
                    {autoCategoryIds.has(category.id)
                      ? "自動分類・有已上架商品"
                      : "進階設定・尚無已上架商品（不會顯示）"}
                  </span>
                  <div className="flex items-end gap-2">
                    <span
                      aria-hidden
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border text-[22px]"
                    >
                      {category.iconImageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={category.iconImageUrl}
                          alt=""
                          className="h-8 w-8 object-contain"
                        />
                      ) : (
                        category.icon
                      )}
                    </span>
                    <label className="w-24 shrink-0 text-[12px] text-secondary-text">
                      圖示庫
                      <select
                        className={inputCls}
                        value={category.icon}
                        disabled={disabled || iconUploadingId === category.id}
                        aria-label={`分類「${category.name}」圖示庫`}
                        onChange={(event) =>
                          setCategory(index, {
                            icon: event.target.value,
                            iconImageUrl: "",
                          })
                        }
                      >
                        {(SHOP_STYLE_EMOJI_OPTIONS.includes(category.icon)
                          ? SHOP_STYLE_EMOJI_OPTIONS
                          : [category.icon, ...SHOP_STYLE_EMOJI_OPTIONS]
                        ).map((emoji) => (
                          <option key={emoji} value={emoji}>
                            {emoji}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="min-w-0 flex-1 text-[12px] text-secondary-text">
                      分類名稱
                      <input
                        className={inputCls}
                        value={category.name}
                        maxLength={SHOP_CATEGORY_NAME_MAX_LENGTH}
                        disabled={disabled}
                        onChange={(event) =>
                          setCategory(index, { name: event.target.value })
                        }
                      />
                    </label>
                    <label className="flex min-h-11 shrink-0 items-center gap-1.5 text-[13px] text-text">
                      <input
                        type="checkbox"
                        checked={category.visible}
                        disabled={disabled}
                        onChange={(event) =>
                          setCategory(index, { visible: event.target.checked })
                        }
                      />
                      顯示
                    </label>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="w-32 shrink-0 text-[12px] text-secondary-text">
                      自訂 emoji
                      <input
                        className={inputCls}
                        value={customEmojiDraft[category.id] ?? ""}
                        maxLength={16}
                        disabled={disabled || iconUploadingId === category.id}
                        placeholder="例：🦄"
                        aria-label={`分類「${category.name}」自訂 emoji`}
                        onChange={(event) =>
                          setCustomEmojiDraft((prev) => ({
                            ...prev,
                            [category.id]: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className={smallBtn}
                      disabled={disabled || iconUploadingId === category.id}
                      onClick={() => applyCustomEmoji(index)}
                    >
                      套用 emoji
                    </button>
                    <label
                      className={`${smallBtn} cursor-pointer ${
                        disabled || iconUploadingId === category.id
                          ? "pointer-events-none opacity-50"
                          : ""
                      }`}
                    >
                      {iconUploadingId === category.id
                        ? "上傳中…"
                        : category.iconImageUrl
                          ? "換圖示圖片"
                          : "上傳圖示圖片"}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="hidden"
                        disabled={disabled || iconUploadingId === category.id}
                        aria-label={`分類「${category.name}」上傳圖示圖片`}
                        onChange={(event) => {
                          void uploadCategoryIcon(
                            index,
                            event.target.files?.[0] ?? null,
                          );
                          event.target.value = "";
                        }}
                      />
                    </label>
                    {category.iconImageUrl ? (
                      <button
                        type="button"
                        className={smallBtn}
                        disabled={disabled || iconUploadingId === category.id}
                        onClick={() =>
                          setCategory(index, { iconImageUrl: "" })
                        }
                      >
                        移除圖片（改用 emoji）
                      </button>
                    ) : null}
                  </div>
                  <p className="text-[12px] leading-relaxed text-secondary-text">
                    圖示圖片建議正方形透明 PNG 256×256，png／jpg／webp／gif、1
                    MB 以內。有圖片時會員站顯示圖片；選圖示庫或套用自訂 emoji
                    會改回 emoji。改完按下方「儲存商城樣式」。
                  </p>
                  {iconMsg[category.id] ? (
                    <p
                      className={`text-[13px] ${
                        iconMsg[category.id].ok
                          ? "text-[#5C7F66]"
                          : "text-danger"
                      }`}
                      role={iconMsg[category.id].ok ? undefined : "alert"}
                    >
                      {iconMsg[category.id].text}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      className={smallBtn}
                      disabled={disabled || index === 0}
                      aria-label={`分類「${category.name}」上移`}
                      onClick={() =>
                        set({ categories: moveItem(form.categories, index, -1) })
                      }
                    >
                      上移
                    </button>
                    <button
                      type="button"
                      className={smallBtn}
                      disabled={disabled || index === form.categories.length - 1}
                      aria-label={`分類「${category.name}」下移`}
                      onClick={() =>
                        set({ categories: moveItem(form.categories, index, 1) })
                      }
                    >
                      下移
                    </button>
                    <button
                      type="button"
                      className={smallBtn}
                      disabled={disabled}
                      aria-label={`刪除分類「${category.name}」`}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `確定刪除分類「${category.name}」？按下方儲存後，使用這個分類的商品會改為未分類，商品本身不會刪除。`,
                          )
                        ) {
                          return;
                        }
                        set({
                          categories: form.categories.filter((_, i) => i !== index),
                        });
                      }}
                    >
                      刪除
                    </button>
                  </div>
                </div>
              ))}
              <div>
                <button
                  type="button"
                  className={outlineBtn}
                  disabled={disabled || form.categories.length >= SHOP_CATEGORY_MAX_COUNT}
                  onClick={() => {
                    const names = new Set(form.categories.map((c) => c.name.trim()));
                    let name = "新分類";
                    let suffix = 2;
                    while (names.has(name)) name = `新分類${suffix++}`;
                    set({
                      categories: [
                        ...form.categories,
                        {
                          id: crypto.randomUUID(),
                          name,
                          icon: "🛍️",
                          iconImageUrl: "",
                          visible: true,
                        },
                      ],
                    });
                  }}
                >
                  新增進階分類（選填）
                </button>
                <span className="ml-2 text-[12px] text-secondary-text">
                  一般不用新增；有商品上架到該分類後才會顯示。
                </span>
              </div>
            </fieldset>

            <fieldset className="grid gap-3">
              <legend className="text-[14px] font-semibold text-text">
                商品分類指派（商城上架商品）
              </legend>
              <p className="text-[12px] leading-relaxed text-secondary-text">
                逐一選分類或直接填新分類名稱後按該列「儲存」，新分類會自動出現在商城，不用先新增分類。
                只改分類，不動價格、庫存與上架狀態。商品管理裡也能一鍵上架並填分類。
              </p>
              {products.length === 0 ? (
                <p className="text-[13px] text-secondary-text">
                  目前沒有商城上架商品；在商品管理把商品設為商城上架後，會出現在這裡。
                </p>
              ) : (
                products.map((product) => {
                  const value = assignDraft[product.id] ?? product.category;
                  const optionNames = form.categories.map((category) =>
                    category.name.trim(),
                  );
                  const extra =
                    product.category && !optionNames.includes(product.category)
                      ? product.category
                      : null;
                  return (
                    <div
                      key={product.id}
                      className="flex flex-wrap items-end gap-2 rounded-2xl border border-border p-3"
                    >
                      <span className="min-w-32 flex-1 text-[13px] font-medium text-text">
                        {product.name}
                      </span>
                      <label className="w-44 text-[12px] text-secondary-text">
                        分類（可填新分類）
                        <input
                          className={inputCls}
                          value={value}
                          disabled={disabled || assignBusy === product.id}
                          list={`assign-categories-${product.id}`}
                          placeholder="未分類"
                          aria-label={`商品「${product.name}」分類（可選現有或填新分類）`}
                          onChange={(event) =>
                            setAssignDraft((prev) => ({
                              ...prev,
                              [product.id]: event.target.value,
                            }))
                          }
                        />
                        <datalist id={`assign-categories-${product.id}`}>
                          {[
                            ...new Set(
                              [
                                ...categoryOptions,
                                ...form.categories.map((c) => c.name.trim()),
                                extra ?? "",
                              ].filter(Boolean),
                            ),
                          ].map((name) => (
                            <option key={name} value={name} />
                          ))}
                        </datalist>
                      </label>
                      <button
                        type="button"
                        className={smallBtn}
                        disabled={disabled || assignBusy === product.id}
                        onClick={() => void assignProductCategory(product)}
                      >
                        {assignBusy === product.id ? "儲存中…" : "儲存"}
                      </button>
                      {assignMsg[product.id] ? (
                        <span
                          className={`text-[13px] ${assignMsg[product.id].ok ? "text-[#5C7F66]" : "text-danger"}`}
                          role={assignMsg[product.id].ok ? undefined : "alert"}
                        >
                          {assignMsg[product.id].text}
                        </span>
                      ) : null}
                    </div>
                  );
                })
              )}
            </fieldset>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={primaryBtn}
              disabled={disabled || uploading || iconUploadingId !== null}
              onClick={() => void saveForm()}
            >
              {busy ? "儲存中…" : "儲存商城樣式"}
            </button>
            <button
              type="button"
              className={outlineBtn}
              disabled={disabled}
              onClick={resetToDefault}
            >
              回復預設
            </button>
            {msg ? (
              <span
                className={`text-[13px] ${msg.ok ? "text-[#5C7F66]" : "text-danger"}`}
                role={msg.ok ? undefined : "alert"}
              >
                {msg.text}
              </span>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

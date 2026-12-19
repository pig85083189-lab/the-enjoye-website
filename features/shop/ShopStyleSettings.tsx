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
 * The member site reads the style from GET /api/public/shop-style.
 * The free-shipping threshold is not edited here — it stays in 配送設定
 * and the member site combines it with the banner subtitle.
 */
import { useCallback, useEffect, useState } from "react";
import {
  fetchSmartSettings,
  newIdempotencyKey,
  postSmartSettingsAction,
} from "@/features/finance/smart/smart-client";
import type { SmartFinanceSettings } from "@/lib/finance/smart-metrics";
import {
  DEFAULT_SHOP_STYLE,
  SHOP_STYLE_CATEGORIES,
  SHOP_STYLE_COLOR_PRESETS,
  SHOP_STYLE_EMOJI_OPTIONS,
  SHOP_STYLE_SUBTITLE_MAX_LENGTH,
  SHOP_STYLE_TITLE_MAX_LENGTH,
  effectiveShopStyle,
  hasShopStyle,
  normalizeShopStyle,
  withShopStyle,
  type ShopStyle,
  type ShopStyleCategory,
} from "@/lib/shop/shop-style";

const inputCls =
  "mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text bg-surface";
const btnCls =
  "inline-flex min-h-11 items-center justify-center rounded-full px-4 text-[13px] font-medium disabled:opacity-50";
const primaryBtn = `${btnCls} bg-[#7a1f2b] text-white`;
const outlineBtn = `${btnCls} border border-border bg-surface text-text`;

/** White text on dark colours, dark text on light ones (preview only). */
function textOn(hex: string): string {
  const value = hex.replace("#", "");
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? "#5b2a32" : "#ffffff";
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
    setLoading(false);
    if (payload.availability !== "ready" || !payload.settings) {
      setCurrent(null);
      setLoadError(payload.message || "商城樣式暫時讀取不到，未顯示假設定。");
      return;
    }
    setCurrent(payload.settings);
    setConfigured(hasShopStyle(payload.settings.settings));
    setForm(effectiveShopStyle(payload.settings.settings));
  }, [canManage, organizationId, locationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const disabled = busy || loading || !current;

  async function save(style: ShopStyle | null, doneText: string) {
    if (!current) return;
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
      return;
    }
    setMsg({ ok: true, text: doneText });
    await load();
  }

  function saveForm() {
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
    void save(
      normalizeShopStyle(form),
      "商城樣式已儲存，重新整理後仍會保留；會員站約 1 分鐘內更新",
    );
  }

  function resetToDefault() {
    if (!window.confirm("確定回復預設商城樣式？目前自訂的標題、顏色與圖示會清除。")) {
      return;
    }
    void save(null, "已回復預設商城樣式；會員站約 1 分鐘內更新");
  }

  const set = (patch: Partial<ShopStyle>) => setForm((prev) => ({ ...prev, ...patch }));
  const setIcon = (category: ShopStyleCategory, icon: string) =>
    setForm((prev) => ({
      ...prev,
      categoryIcons: { ...prev.categoryIcons, [category]: icon },
    }));

  if (!canManage) {
    return (
      <section className="mt-4 rounded-2xl border border-border bg-surface p-4">
        <h2 className="text-[15px] font-semibold text-text">商城樣式設定</h2>
        <p className="mt-2 text-[13px] text-secondary-text">
          商城樣式（橫幅、活動塊、分類圖示）請店主／店長處理。
        </p>
      </section>
    );
  }

  return (
    <section className="mt-4 rounded-2xl border border-border bg-surface p-4">
      <h2 className="text-[15px] font-semibold text-text">商城樣式設定</h2>
      <p className="mt-1 text-[12px] leading-relaxed text-secondary-text">
        會員站商城首頁的橫幅、兩個活動塊與分類圖示，每家店各自設定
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
            <div
              className="rounded-2xl px-4 py-4"
              style={{ background: form.bannerColor, color: textOn(form.bannerColor) }}
            >
              <strong className="block text-[20px]">{form.bannerTitle || "（橫幅標題）"}</strong>
              <span className="mt-1 block text-[13px] opacity-90">
                {form.bannerSubtitle || "（橫幅副標）"}
              </span>
            </div>
            <div className="mt-2 grid grid-cols-5 gap-1.5 text-center">
              {SHOP_STYLE_CATEGORIES.map((category) => (
                <div
                  key={category}
                  className="rounded-xl border border-border px-1 py-2 text-[12px] font-medium text-text"
                >
                  <span aria-hidden className="block text-[20px]">
                    {form.categoryIcons[category]}
                  </span>
                  {category}
                </div>
              ))}
            </div>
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
              <legend className="text-[14px] font-semibold text-text">橫幅</legend>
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
              <legend className="text-[14px] font-semibold text-text">分類圖示</legend>
              <div className="grid grid-cols-2 gap-3 min-[480px]:grid-cols-3">
                {SHOP_STYLE_CATEGORIES.map((category) => (
                  <label key={category} className="text-[12px] text-secondary-text">
                    {category}圖示
                    <select
                      className={inputCls}
                      value={form.categoryIcons[category]}
                      disabled={disabled}
                      onChange={(e) => setIcon(category, e.target.value)}
                    >
                      {SHOP_STYLE_EMOJI_OPTIONS.map((emoji) => (
                        <option key={emoji} value={emoji}>
                          {emoji}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={primaryBtn}
              disabled={disabled}
              onClick={saveForm}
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

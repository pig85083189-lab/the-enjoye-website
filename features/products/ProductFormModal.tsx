"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { parseMoneyInput } from "@/lib/commerce/money";
import { PRODUCT_CATEGORY_SUGGESTIONS, normalizeFulfillmentType, type FulfillmentType } from "@/lib/products/domain";
import { writeFormalProduct } from "@/lib/products/formal-product-client";
import { normalizeShopProductImageUrl } from "@/lib/shop/product-image-url";
import { shopListingWarnings } from "@/lib/shop/shop-listing";
import {
  SHOP_VARIANT_MAX_GROUPS,
  SHOP_VARIANT_MAX_OPTIONS,
  emptyShopVariantGroupForm,
  emptyShopVariantOptionForm,
  shopVariantFormFromValue,
  validateShopVariantForm,
  type ShopVariantGroupForm,
} from "@/lib/products/shop-variants";
import type { ProductWorkspaceRow } from "@/lib/products/products-workspace-derived";

export type ProductFormState = {
  name: string;
  price: string;
  sku: string;
  barcode: string;
  category: string;
  description: string;
  isActive: boolean;
  tracksInventory: boolean;
  imageUrl: string;
  isShopVisible: boolean;
  shopSort: string;
  shopBadge: string;
  /** 實體／虛擬：虛擬免配送、免運費、只能銀行轉帳。 */
  fulfillmentType: FulfillmentType;
  /** 商品規格 form rows; [] = no variants. Ids stay stable across renames. */
  shopVariants: ShopVariantGroupForm[];
};

const emptyForm = (): ProductFormState => ({
  name: "",
  price: "",
  sku: "",
  barcode: "",
  category: "",
  description: "",
  isActive: true,
  tracksInventory: true,
  imageUrl: "",
  isShopVisible: false,
  shopSort: "0",
  shopBadge: "",
  fulfillmentType: "physical",
  shopVariants: [],
});

export function productFormFromRow(row: ProductWorkspaceRow): ProductFormState {
  return {
    name: row.name,
    price: String(row.priceMinor),
    sku: row.sku,
    barcode: row.barcode,
    category: row.category,
    description: row.description,
    isActive: row.isActive,
    tracksInventory: row.tracksInventory !== false,
    // Repair a deployment/preview-domain URL saved earlier so the
    // preview loads and pressing 儲存 writes the public alias —
    // no re-upload needed.
    imageUrl: normalizeShopProductImageUrl(row.imageUrl ?? ""),
    isShopVisible: row.isShopVisible === true,
    shopSort: String(row.shopSort ?? 0),
    shopBadge: row.shopBadge ?? "",
    fulfillmentType: normalizeFulfillmentType(row.fulfillmentType),
    shopVariants: shopVariantFormFromValue(row.shopVariants),
  };
}

export interface ProductFormQueue {
  index: number;
  total: number;
  savedCount: number;
  initialForm?: ProductFormState;
  onPrevious: (form: ProductFormState) => void;
  onSkip: (form: ProductFormState) => void;
  onEnd: (form: ProductFormState) => void;
}

interface ProductFormModalProps {
  open: boolean;
  mode: "create" | "edit";
  organizationId: string;
  /** Current store, for reading its managed shop categories. */
  locationId?: string;
  editing: ProductWorkspaceRow | null;
  onClose: () => void;
  onSaved: (productId: string) => void;
  queue?: ProductFormQueue;
}

export function ProductFormModal({
  open,
  mode,
  organizationId,
  locationId = "",
  editing,
  onClose,
  onSaved,
  queue,
}: ProductFormModalProps) {
  const [form, setForm] = useState<ProductFormState>(() =>
    queue?.initialForm ?? (mode === "edit" && editing ? productFormFromRow(editing) : emptyForm()),
  );
  const [error, setError] = useState("");
  const [variantErrors, setVariantErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [imageUploading, setImageUploading] = useState(false);
  const [imageUploadMsg, setImageUploadMsg] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  // Existing category names for the dropdown (auto categories from
  // shop-visible products, every product category, manual overrides and
  // defaults). Typing a new name is always allowed: after saving a
  // shop-visible product it becomes a new auto category by itself.
  const [categoryOptions, setCategoryOptions] = useState<string[]>([
    ...PRODUCT_CATEGORY_SUGGESTIONS,
  ]);

  useEffect(() => {
    if (!open || !organizationId) return;
    let current = true;
    fetch(
      `/api/staff/shop/categories?organizationId=${encodeURIComponent(organizationId)}&locationId=${encodeURIComponent(locationId)}`,
      { cache: "no-store" },
    )
      .then(async (response) => {
        const data = (await response.json().catch(() => null)) as {
          categoryOptions?: string[];
          categories?: Array<{ name?: string }>;
        } | null;
        if (!current || !response.ok) return;
        const names = [
          ...(data?.categoryOptions ?? []),
          ...(data?.categories ?? []).map((category) => category.name ?? ""),
          ...PRODUCT_CATEGORY_SUGGESTIONS,
        ]
          .map((name) => name.trim())
          .filter(Boolean);
        if (names.length > 0) setCategoryOptions([...new Set(names)]);
      })
      .catch(() => {
        // Keep the suggestion fallback; editing never breaks on this.
      });
    return () => {
      current = false;
    };
  }, [open, organizationId, locationId]);

  const [createId] = useState(() => open && mode === "create" ? crypto.randomUUID() : "");

  if (!open) return null;

  async function submit() {
    setError("");
    const price = parseMoneyInput(form.price);
    if (price == null || price < 0) {
      setError("售價須為非負整數（NT$）");
      return;
    }
    if (!form.name.trim()) {
      setError("請輸入商品名稱");
      return;
    }
    if (form.description.length > 1000) {
      setError("商品介紹請填 1000 個字內，未儲存");
      return;
    }
    const variantCheck = validateShopVariantForm(form.shopVariants);
    setVariantErrors(variantCheck.errors);
    if (!variantCheck.value) {
      setError("商品規格有地方沒填好，請看規格欄位旁的紅字提示，未儲存");
      return;
    }
    const category = form.category.trim();
    if (
      category.length > 20 &&
      category !== (editing?.category.trim() ?? "")
    ) {
      setError("分類名稱請填 20 個字內，商城分類才會自動顯示");
      return;
    }
    setBusy(true);
    try {
      const shopSort = Number.parseInt(form.shopSort, 10);
      const saved = await writeFormalProduct(organizationId, {
        action: mode, productId: editing?.productId ?? createId,
        product: {
          ...form,
          imageUrl: normalizeShopProductImageUrl(form.imageUrl),
          shopVariants: variantCheck.value, priceMinor: price,
          shopSort: Number.isSafeInteger(shopSort) ? shopSort : 0,
        },
      });
      onSaved(saved.id);
      if (!queue) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "儲存失敗");
    } finally {
      setBusy(false);
    }
  }

  async function uploadProductImage(file: File | null) {
    if (!file) return;
    setImageUploading(true);
    setImageUploadMsg(null);
    try {
      const body = new FormData();
      body.set("organizationId", organizationId);
      body.set("file", file);
      const response = await fetch("/api/staff/shop/product-media", {
        method: "POST",
        body,
      });
      const data = (await response.json().catch(() => null)) as {
        imageUrl?: string;
        error?: string;
      } | null;
      if (!response.ok || !data?.imageUrl) {
        setImageUploadMsg({
          ok: false,
          text: data?.error || "商品圖片上傳失敗，請稍後再試。",
        });
        return;
      }
      setForm((prev) => ({
        ...prev,
        imageUrl: data.imageUrl
          ? normalizeShopProductImageUrl(data.imageUrl)
          : prev.imageUrl,
      }));
      setImageUploadMsg({
        ok: true,
        text: "圖片已上傳，網址已自動填入下方；按儲存後會員站商品就會顯示這張圖。",
      });
    } catch {
      setImageUploadMsg({ ok: false, text: "商品圖片上傳失敗，請稍後再試。" });
    } finally {
      setImageUploading(false);
    }
  }

  function clearVariantError(key: string) {
    setVariantErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function updateVariantGroups(
    update: (groups: ShopVariantGroupForm[]) => ShopVariantGroupForm[],
  ) {
    setForm((prev) => ({ ...prev, shopVariants: update(prev.shopVariants) }));
  }

  const variantFieldError = (key: string) =>
    variantErrors[key] ? (
      <span className="mt-1 block text-[12px] leading-relaxed text-danger" role="alert">
        {variantErrors[key]}
      </span>
    ) : null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center min-[720px]:items-center">
      <button
        type="button"
        className="absolute inset-0 bg-text/30"
        aria-label="關閉商品表單"
        onClick={() => (queue ? queue.onEnd(form) : onClose())}
      />
      <div
        data-products-form-modal
        data-products-form-mode={mode}
        role="dialog"
        aria-modal="true"
        aria-label={queue ? `依次編輯商品：第 ${queue.index + 1} 項／共 ${queue.total} 項` : mode === "edit" ? "編輯商品" : "新增商品"}
        className="relative z-10 max-h-[min(92vh,720px)] w-full overflow-y-auto rounded-t-3xl border border-border bg-surface px-5 py-5 min-[720px]:max-w-[480px] min-[720px]:rounded-3xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-semibold text-text">
            {queue ? `依次編輯商品：第 ${queue.index + 1} 項／共 ${queue.total} 項` : mode === "edit" ? "編輯商品" : "新增商品"}
          </h2>
          <button
            type="button"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-secondary-text hover:bg-primary-light/50"
            aria-label="關閉"
            onClick={() => (queue ? queue.onEnd(form) : onClose())}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1 text-[12px] text-secondary-text">
          商品會儲存在正式資料庫。庫存請使用入庫或盤點調整。
        </p>
        {queue ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-primary-light/20 px-3 py-2">
            <span className="text-[12px] text-secondary-text">已儲存 {queue.savedCount} 項</span>
            <button type="button" disabled={busy || queue.index === 0} onClick={() => queue.onPrevious(form)} className="min-h-11 rounded-full border border-border bg-surface px-3 text-[13px] disabled:opacity-50">上一項</button>
            <button type="button" disabled={busy} onClick={() => queue.onSkip(form)} className="min-h-11 rounded-full border border-border bg-surface px-3 text-[13px] disabled:opacity-50">{queue.index + 1 < queue.total ? "跳過" : "跳過並完成"}</button>
            <button type="button" disabled={busy} onClick={() => queue.onEnd(form)} className="min-h-11 px-2 text-[13px] disabled:opacity-50">結束依次編輯</button>
          </div>
        ) : null}
        <label className="flex min-h-11 items-center gap-2 text-sm text-text">
          <input type="checkbox" checked={form.tracksInventory}
            onChange={event => setForm(previous => ({ ...previous, tracksInventory: event.target.checked }))}/>
          管理實體庫存
        </label>
        <div className="mt-4 grid gap-3">
          <label className="text-[12px] text-secondary-text">
            商品名稱 *
            <input
              className="mt-1 h-10 min-h-10 w-full rounded-xl border border-border px-3 text-[14px] text-text"
              value={form.name}
              onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              required
            />
          </label>
          <div className="grid gap-3 min-[480px]:grid-cols-2">
            <label className="text-[12px] text-secondary-text">
              售價（NT$）*
              <input
                className="mt-1 h-10 min-h-10 w-full rounded-xl border border-border px-3 text-[14px] text-text"
                value={form.price}
                onChange={(event) => setForm((prev) => ({ ...prev, price: event.target.value }))}
                inputMode="numeric"
                required
              />
            </label>
            <label className="text-[12px] text-secondary-text">
              分類（可選現有，或直接填新分類）
              <input
                className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text"
                value={form.category}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, category: event.target.value }))
                }
                list="product-workspace-categories"
                placeholder="例：精油（填新名稱也可以）"
                aria-label="分類（可選現有，或直接填新分類）"
              />
              <datalist id="product-workspace-categories">
                {categoryOptions.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
              <span className="mt-1 block text-[11px] leading-relaxed">
                商品上架到商城後，這個分類會自動出現在會員站，不用另外新增分類。
              </span>
            </label>
          </div>
          <div className="grid gap-3 min-[480px]:grid-cols-2">
            <label className="text-[12px] text-secondary-text">
              SKU
              <input
                className="mt-1 h-10 min-h-10 w-full rounded-xl border border-border px-3 text-[14px] text-text"
                value={form.sku}
                onChange={(event) => setForm((prev) => ({ ...prev, sku: event.target.value }))}
              />
            </label>
            <label className="text-[12px] text-secondary-text">
              Barcode
              <input
                className="mt-1 h-10 min-h-10 w-full rounded-xl border border-border px-3 text-[14px] text-text"
                value={form.barcode}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, barcode: event.target.value }))
                }
              />
            </label>
          </div>
          <label className="text-[12px] text-secondary-text">
            商品介紹（選填，會員商城商品頁會顯示）
            <textarea
              className="mt-1 min-h-24 w-full rounded-xl border border-border px-3 py-2 text-[14px] text-text"
              value={form.description}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, description: event.target.value }))
              }
              placeholder="例：適合乾燥肌膚，洗完臉後取適量輕拍吸收。可換行分段。"
              aria-label="商品介紹"
            />
            <span className="mt-1 block text-[11px] leading-relaxed">
              介紹客人這件商品的用途、用法或注意事項，1000 個字內；留空也可以。
            </span>
          </label>
          <label className="flex min-h-10 items-center gap-2 text-[13px] text-text">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, isActive: event.target.checked }))
              }
            />
            啟用（停用後不可加入新結帳）
          </label>
          <div className="rounded-2xl border border-border bg-primary-light/20 p-3">
            <p className="text-[13px] font-semibold text-text">會員商城</p>
            <label className="flex min-h-11 items-center gap-2 text-[13px] text-text">
              <input
                type="checkbox"
                checked={form.isShopVisible}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, isShopVisible: event.target.checked }))
                }
              />
              在會員商城上架（客人可加入購物車）
            </label>
            <div className="mb-2">
              <p className="text-[13px] font-medium text-text">商品類型</p>
              <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label="商品類型">
                {([
                  ["physical", "實體商品（要配送、算運費）"],
                  ["virtual", "虛擬商品（免配送、免運費）"],
                ] as const).map(([value, label]) => (
                  <label
                    key={value}
                    className={`flex min-h-11 items-center gap-2 rounded-full border px-3 text-[13px] text-text ${form.fulfillmentType === value ? "border-[#7a1f2b] bg-[#FBF4F3]" : "border-border bg-surface"}`}
                  >
                    <input
                      type="radio"
                      name="product-fulfillment-type"
                      className="h-5 w-5"
                      checked={form.fulfillmentType === value}
                      onChange={() => setForm((prev) => ({ ...prev, fulfillmentType: value }))}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-secondary-text">
                {form.fulfillmentType === "virtual"
                  ? "虛擬商品（例：福袋、票券）客人不用填地址、運費 0，只能銀行轉帳，不能貨到付款。庫存設定照常有效。"
                  : "實體商品客人要選超商門市或填宅配地址，運費照配送設定計算。"}
              </p>
            </div>
            {form.isShopVisible
              ? (() => {
                  const warnings = shopListingWarnings({
                    imageUrl: form.imageUrl,
                    priceMinor: parseMoneyInput(form.price) ?? 0,
                    category: form.category,
                    tracksInventory: form.tracksInventory,
                    stock: null,
                    isActive: form.isActive,
                  });
                  return warnings.length > 0 ? (
                    <p className="mb-2 text-[12px] leading-relaxed text-[#A67C3D]" role="status">
                      上架提醒：{warnings.join("、")}。可以先上架，之後再補。
                    </p>
                  ) : (
                    <p className="mb-2 text-[12px] text-[#5C7F66]" role="status">
                      圖片、價格與分類都有，儲存後就會出現在商城對應分類。
                    </p>
                  );
                })()
              : null}
            <div className="text-[12px] text-secondary-text">
              商品圖片
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <label
                  className={`inline-flex min-h-11 cursor-pointer items-center rounded-full bg-[#7a1f2b] px-5 text-[14px] font-semibold text-white shadow-sm ${
                    imageUploading ? "pointer-events-none opacity-50" : ""
                  }`}
                >
                  {imageUploading ? "上傳中…" : "⬆ 上傳商品圖片"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="sr-only"
                    aria-label="上傳商品圖片"
                    disabled={imageUploading}
                    onChange={(event) => {
                      void uploadProductImage(event.target.files?.[0] ?? null);
                      event.target.value = "";
                    }}
                  />
                </label>
                <span className="text-[11px] leading-relaxed">
                  png／jpg／webp／gif，3 MB 以內；上傳後網址自動填入下方。
                </span>
              </div>
              {imageUploadMsg ? (
                <p
                  className={`mt-1 text-[12px] leading-relaxed ${
                    imageUploadMsg.ok ? "text-[#5C7F66]" : "text-danger"
                  }`}
                  role={imageUploadMsg.ok ? "status" : "alert"}
                >
                  {imageUploadMsg.text}
                </p>
              ) : null}
              {form.imageUrl.trim() ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={form.imageUrl.trim()}
                  alt="商品圖片預覽"
                  className="mt-2 h-24 w-24 rounded-2xl border border-border object-cover"
                />
              ) : null}
              <label className="mt-2 block">
                商品圖片網址（上傳會自動填，也可以自己貼）
                <input
                  className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text"
                  value={form.imageUrl}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, imageUrl: event.target.value }))
                  }
                  placeholder="https://…"
                  inputMode="url"
                />
              </label>
            </div>
            <div className="mt-3 grid gap-3 min-[480px]:grid-cols-2">
              <label className="text-[12px] text-secondary-text">
                商城排序（數字小排前面）
                <input
                  className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text"
                  value={form.shopSort}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, shopSort: event.target.value }))
                  }
                  inputMode="numeric"
                />
              </label>
              <label className="text-[12px] text-secondary-text">
                商城標籤（例：熱賣、新品）
                <input
                  className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text"
                  value={form.shopBadge}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, shopBadge: event.target.value }))
                  }
                  maxLength={30}
                />
              </label>
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-primary-light/20 p-3">
            <p className="text-[13px] font-semibold text-text">商品規格（選填）</p>
            <p className="mt-1 text-[12px] leading-relaxed text-secondary-text">
              沒有規格就不用填，客人直接買。有的話例：一組「容量」，選項「30ml」不加價、「50ml」加價 NT$100，
              客人下單時每一組選一個。選項庫存留空＝和商品共用庫存；填數字＝只賣這麼多個這個選項。
              最多 {SHOP_VARIANT_MAX_GROUPS} 組、每組最多 {SHOP_VARIANT_MAX_OPTIONS} 個選項。
            </p>
            {variantFieldError("groups")}
            <div className="mt-3 grid gap-3">
              {form.shopVariants.map((group, groupIndex) => (
                <div key={group.id} className="rounded-2xl border border-border bg-surface p-3">
                  <div className="flex items-start gap-2">
                    <label className="min-w-0 flex-1 text-[12px] text-secondary-text">
                      規格名稱（例：容量、顏色）
                      <input
                        className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text"
                        value={group.name}
                        aria-label={`第 ${groupIndex + 1} 組規格名稱`}
                        aria-invalid={Boolean(variantErrors[`group:${groupIndex}:name`])}
                        onChange={(event) => {
                          clearVariantError(`group:${groupIndex}:name`);
                          updateVariantGroups((groups) =>
                            groups.map((row, index) =>
                              index === groupIndex ? { ...row, name: event.target.value } : row,
                            ),
                          );
                        }}
                      />
                      {variantFieldError(`group:${groupIndex}:name`)}
                      {variantFieldError(`group:${groupIndex}:id`)}
                    </label>
                    <button
                      type="button"
                      className="mt-5 min-h-11 shrink-0 rounded-full border border-border px-3 text-[13px] text-danger"
                      aria-label={`刪除第 ${groupIndex + 1} 組規格`}
                      onClick={() =>
                        updateVariantGroups((groups) =>
                          groups.filter((_, index) => index !== groupIndex),
                        )
                      }
                    >
                      刪這組
                    </button>
                  </div>
                  {variantFieldError(`group:${groupIndex}:options`)}
                  <div className="mt-2 grid gap-2">
                    {group.options.map((option, optionIndex) => (
                      <div
                        key={option.id}
                        className="rounded-xl border border-border/70 bg-primary-light/10 p-2.5"
                      >
                        <div className="flex items-start gap-2">
                          <label className="min-w-0 flex-1 text-[12px] text-secondary-text">
                            選項名稱（例：30ml、紅色）
                            <input
                              className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border bg-surface px-3 text-[14px] text-text"
                              value={option.name}
                              aria-label={`${group.name || `第 ${groupIndex + 1} 組`}第 ${optionIndex + 1} 個選項名稱`}
                              aria-invalid={Boolean(
                                variantErrors[`option:${groupIndex}:${optionIndex}:name`],
                              )}
                              onChange={(event) => {
                                clearVariantError(
                                  `option:${groupIndex}:${optionIndex}:name`,
                                );
                                updateVariantGroups((groups) =>
                                  groups.map((row, index) =>
                                    index === groupIndex
                                      ? {
                                          ...row,
                                          options: row.options.map((opt, optIndex) =>
                                            optIndex === optionIndex
                                              ? { ...opt, name: event.target.value }
                                              : opt,
                                          ),
                                        }
                                      : row,
                                  ),
                                );
                              }}
                            />
                            {variantFieldError(
                              `option:${groupIndex}:${optionIndex}:name`,
                            )}
                            {variantFieldError(`option:${groupIndex}:${optionIndex}:id`)}
                          </label>
                          <button
                            type="button"
                            className="mt-5 flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-border text-[13px] text-danger"
                            aria-label={`刪除選項 ${option.name || optionIndex + 1}`}
                            onClick={() =>
                              updateVariantGroups((groups) =>
                                groups.map((row, index) =>
                                  index === groupIndex
                                    ? {
                                        ...row,
                                        options: row.options.filter(
                                          (_, optIndex) => optIndex !== optionIndex,
                                        ),
                                      }
                                    : row,
                                ),
                              )
                            }
                          >
                            刪除
                          </button>
                        </div>
                        <div className="mt-2 grid grid-cols-2 gap-2">
                          <label className="text-[12px] text-secondary-text">
                            加價（NT$，不加價留空）
                            <input
                              className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border bg-surface px-3 text-[14px] text-text"
                              value={option.priceDelta}
                              inputMode="numeric"
                              placeholder="0"
                              aria-label={`${option.name || "選項"}加價 NT$`}
                              aria-invalid={Boolean(
                                variantErrors[
                                  `option:${groupIndex}:${optionIndex}:priceDelta`
                                ],
                              )}
                              onChange={(event) => {
                                clearVariantError(
                                  `option:${groupIndex}:${optionIndex}:priceDelta`,
                                );
                                updateVariantGroups((groups) =>
                                  groups.map((row, index) =>
                                    index === groupIndex
                                      ? {
                                          ...row,
                                          options: row.options.map((opt, optIndex) =>
                                            optIndex === optionIndex
                                              ? { ...opt, priceDelta: event.target.value }
                                              : opt,
                                          ),
                                        }
                                      : row,
                                  ),
                                );
                              }}
                            />
                            {variantFieldError(
                              `option:${groupIndex}:${optionIndex}:priceDelta`,
                            )}
                          </label>
                          <label className="text-[12px] text-secondary-text">
                            這個選項庫存（留空＝共用）
                            <input
                              className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border bg-surface px-3 text-[14px] text-text"
                              value={option.stock}
                              inputMode="numeric"
                              placeholder="共用商品庫存"
                              aria-label={`${option.name || "選項"}庫存，留空共用商品庫存`}
                              aria-invalid={Boolean(
                                variantErrors[`option:${groupIndex}:${optionIndex}:stock`],
                              )}
                              onChange={(event) => {
                                clearVariantError(
                                  `option:${groupIndex}:${optionIndex}:stock`,
                                );
                                updateVariantGroups((groups) =>
                                  groups.map((row, index) =>
                                    index === groupIndex
                                      ? {
                                          ...row,
                                          options: row.options.map((opt, optIndex) =>
                                            optIndex === optionIndex
                                              ? { ...opt, stock: event.target.value }
                                              : opt,
                                          ),
                                        }
                                      : row,
                                  ),
                                );
                              }}
                            />
                            {variantFieldError(
                              `option:${groupIndex}:${optionIndex}:stock`,
                            )}
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={group.options.length >= SHOP_VARIANT_MAX_OPTIONS}
                    className="mt-2 min-h-11 rounded-full border border-border bg-surface px-4 text-[13px] text-text disabled:opacity-50"
                    onClick={() =>
                      updateVariantGroups((groups) =>
                        groups.map((row, index) =>
                          index === groupIndex
                            ? { ...row, options: [...row.options, emptyShopVariantOptionForm()] }
                            : row,
                        ),
                      )
                    }
                  >
                    ＋新增選項
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              disabled={form.shopVariants.length >= SHOP_VARIANT_MAX_GROUPS}
              className="mt-3 min-h-11 rounded-full border border-[#7a1f2b] bg-surface px-4 text-[13px] font-medium text-[#7a1f2b] disabled:opacity-50"
              onClick={() =>
                updateVariantGroups((groups) => [...groups, emptyShopVariantGroupForm()])
              }
            >
              ＋新增規格組（例：容量、顏色）
            </button>
            {form.shopVariants.length >= SHOP_VARIANT_MAX_GROUPS ? (
              <p className="mt-1 text-[12px] text-secondary-text">
                已達最多 {SHOP_VARIANT_MAX_GROUPS} 組。
              </p>
            ) : null}
          </div>
        </div>
        {error ? (
          <p className="mt-3 text-[13px] text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex gap-2">
          <Button
            className="h-10 min-h-10 flex-1 rounded-full text-[13px]"
            disabled={busy}
            onClick={submit}
          >
            {busy ? "儲存中…" : queue ? (queue.index + 1 < queue.total ? "儲存並下一項" : "儲存並完成") : "儲存"}
          </Button>
          <Button
            variant="outline"
            className="h-10 min-h-10 rounded-full px-4 text-[13px]"
            disabled={busy}
            onClick={() => (queue ? queue.onEnd(form) : onClose())}
          >
            {queue ? "結束依次編輯" : "取消"}
          </Button>
        </div>
      </div>
    </div>
  );
}

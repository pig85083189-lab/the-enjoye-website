"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { parseMoneyInput } from "@/lib/commerce/money";
import { PRODUCT_CATEGORY_SUGGESTIONS } from "@/lib/products/domain";
import { writeFormalProduct } from "@/lib/products/formal-product-client";
import { shopListingWarnings } from "@/lib/shop/shop-listing";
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
    imageUrl: row.imageUrl ?? "",
    isShopVisible: row.isShopVisible === true,
    shopSort: String(row.shopSort ?? 0),
    shopBadge: row.shopBadge ?? "",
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
  const [busy, setBusy] = useState(false);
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
          ...form, priceMinor: price,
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
            說明
            <textarea
              className="mt-1 min-h-20 w-full rounded-xl border border-border px-3 py-2 text-[14px] text-text"
              value={form.description}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, description: event.target.value }))
              }
            />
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
            <label className="text-[12px] text-secondary-text">
              商品圖片網址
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

/**
 * One-click shop listing （一鍵上架到商城） readiness warnings.
 * Missing image / price / stock / category is surfaced clearly next to
 * the button but never faked and never blocks a product that is ready;
 * listing still proceeds with the warning shown (e.g. an existing
 * product listed without an image stays listed). Stock is the current
 * location's ledger stock; pass null when unknown (product form) to
 * skip the stock warning instead of guessing.
 */
export interface ShopListingInput {
  imageUrl?: string | null;
  priceMinor?: number | null;
  category?: string | null;
  tracksInventory?: boolean;
  /** Current-location stock, or null/undefined when not known here. */
  stock?: number | null;
  isActive?: boolean;
}

export function shopListingWarnings(input: ShopListingInput): string[] {
  const warnings: string[] = [];
  if (!input.imageUrl?.trim()) warnings.push("缺商品圖片");
  if (input.priceMinor == null || !(input.priceMinor > 0)) {
    warnings.push("售價為 NT$0");
  }
  if (input.tracksInventory !== false && input.stock != null && input.stock <= 0) {
    warnings.push("目前分店庫存 0");
  }
  if (!input.category?.trim()) {
    warnings.push("未填分類（只會出現在「全部」）");
  }
  if (input.isActive === false) warnings.push("商品已停用，上架會一併啟用");
  return warnings;
}

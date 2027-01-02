/**
 * Product catalog domain — Phase 4.10B.
 * Product ≠ Inventory. No stock quantity on Product.
 */
import type { ShopVariantGroup } from "./shop-variants";

export type { ShopVariantGroup, ShopVariantOption } from "./shop-variants";

/** 商品類型：實體要配送；虛擬免配送、免運費（Finance products.fulfillment_type）。 */
export type FulfillmentType = "physical" | "virtual";
export const FULFILLMENT_TYPE_LABEL: Record<FulfillmentType, string> = {
  physical: "實體商品",
  virtual: "虛擬商品",
};
/** 缺欄位（SQL 未跑）或壞值一律當實體，舊商品不會突然免運。 */
export const normalizeFulfillmentType = (value: unknown): FulfillmentType =>
  value === "virtual" ? "virtual" : "physical";
export const isFulfillmentTypeMissingError = (error: {
  code?: string | null; message?: string | null;
} | null | undefined): boolean => {
  if (!error) return false;
  return error.code === "42703" || error.code === "PGRST204"
    || /fulfillment_type/.test(error.message ?? "");
};
export const FULFILLMENT_TYPE_NOT_ENABLED_MESSAGE =
  "虛擬商品尚未啟用，請先在 Finance（the-enjoye-beauty-os）執行實體／虛擬商品 SQL 後再改成虛擬商品；本次沒有儲存";

export interface Product {
  id: string;
  organizationId: string;
  name: string;
  description?: string;
  sku?: string;
  barcode?: string;
  /** Simple string category (no Category entity yet) */
  category?: string;
  priceMinor: number;
  currency: string;
  isActive: boolean;
  tracksInventory?: boolean;
  /** Member shop listing (Finance products.image_url / is_shop_visible / shop_sort / shop_badge) */
  imageUrl?: string;
  isShopVisible?: boolean;
  shopSort?: number;
  shopBadge?: string;
  /** Member shop variants (Finance products.shop_variants); [] = no variants. */
  shopVariants?: ShopVariantGroup[];
  /** 實體／虛擬（缺欄位時 API 回 physical）。 */
  fulfillmentType?: FulfillmentType;
  createdAt: string;
  updatedAt: string;
}

export const PRODUCT_CATEGORY_SUGGESTIONS = [
  "臉部保養",
  "身體保養",
  "居家保養",
  "保健食品",
  "其他",
] as const;

export const CHECKOUT_ITEM_TYPE_LABEL: Record<string, string> = {
  SERVICE: "服務",
  PRODUCT: "商品",
  CUSTOM: "自訂",
  PACKAGE_PURCHASE: "套票購買",
  STORED_VALUE_TOP_UP: "儲值",
};

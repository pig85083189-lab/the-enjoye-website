import { describe, expect, it } from "vitest";
import {
  normalizeShopProductImageUrl,
  shopProductImageUrl,
} from "./product-image-url";

const path =
  "123e4567-e89b-12d3-a456-426614174000/shop-product-images/123e4567-e89b-12d3-a456-426614174001.jpg";
const query = `?path=${encodeURIComponent(path)}`;
const formal = `https://the-enjoye-website.vercel.app/api/public/shop-product-image${query}`;

describe("shop product image url", () => {
  it("builds upload URLs on the public production alias", () => {
    expect(shopProductImageUrl(path)).toBe(formal);
  });

  it("rewrites deployment / preview / git-branch domains to the alias", () => {
    for (const host of [
      "the-enjoye-website-babucs3gd-pig85083189-6631s-projects.vercel.app",
      "the-enjoye-website-git-chatgp-cd7be0-pig85083189-6631s-projects.vercel.app",
      "the-enjoye-website-pig85083189-6631s-projects.vercel.app",
    ]) {
      expect(
        normalizeShopProductImageUrl(
          `https://${host}/api/public/shop-product-image${query}`,
        ),
      ).toBe(formal);
    }
  });

  it("keeps the formal URL and expands a relative proxy path", () => {
    expect(normalizeShopProductImageUrl(formal)).toBe(formal);
    expect(
      normalizeShopProductImageUrl(`/api/public/shop-product-image${query}`),
    ).toBe(formal);
  });

  it("leaves external and unrelated URLs untouched", () => {
    for (const value of [
      "https://example.com/orange.jpg",
      "https://the-enjoye-website-babucs3gd-pig85083189-6631s-projects.vercel.app/api/public/shop-banner-image?path=x",
      "https://other.vercel.app/api/public/shop-product-image?path=x",
      "",
      "not a url",
    ]) {
      expect(normalizeShopProductImageUrl(value)).toBe(value);
    }
  });
});

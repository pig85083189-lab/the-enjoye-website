import { describe, expect, it } from "vitest";
import { shopListingWarnings } from "./shop-listing";

describe("shop listing warnings", () => {
  it("ready product has no warnings", () => {
    expect(
      shopListingWarnings({
        imageUrl: "https://cdn.example/a.jpg",
        priceMinor: 594,
        category: "精油",
        tracksInventory: true,
        stock: 8,
        isActive: true,
      }),
    ).toEqual([]);
  });

  it("flags missing image, zero price, zero stock and no category", () => {
    expect(
      shopListingWarnings({
        imageUrl: "",
        priceMinor: 0,
        category: " ",
        tracksInventory: true,
        stock: 0,
        isActive: true,
      }),
    ).toEqual([
      "缺商品圖片",
      "售價為 NT$0",
      "目前分店庫存 0",
      "未填分類（只會出現在「全部」）",
    ]);
  });

  it("unknown stock and untracked inventory do not warn about stock", () => {
    const base = { imageUrl: "https://x.example/a.jpg", priceMinor: 100, category: "保養" };
    expect(shopListingWarnings({ ...base, tracksInventory: true, stock: null })).toEqual([]);
    expect(shopListingWarnings({ ...base, tracksInventory: false, stock: 0 })).toEqual([]);
  });
});

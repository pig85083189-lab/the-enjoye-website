import { describe, expect, it } from "vitest";
import {
  DEFAULT_PRICE_LIST_STORE_NAME,
  effectivePriceListStoreName,
  normalizePriceListStoreName,
  readPriceListStoreName,
  withPriceListStoreName,
} from "./price-list-store-name";

describe("price-list store name", () => {
  it("defaults to THE ENJOYE when unset", () => {
    expect(DEFAULT_PRICE_LIST_STORE_NAME).toBe("THE ENJOYE");
    expect(effectivePriceListStoreName(null)).toBe("THE ENJOYE");
    expect(effectivePriceListStoreName({})).toBe("THE ENJOYE");
    expect(effectivePriceListStoreName({ priceListStoreName: "  " })).toBe(
      "THE ENJOYE",
    );
    expect(effectivePriceListStoreName({ priceListStoreName: 42 })).toBe(
      "THE ENJOYE",
    );
  });

  it("reads Chinese and English names, trimming whitespace", () => {
    expect(readPriceListStoreName({ priceListStoreName: " 悅享美學 " })).toBe(
      "悅享美學",
    );
    expect(
      readPriceListStoreName({ priceListStoreName: "THE  ENJOYE  SPA" }),
    ).toBe("THE ENJOYE SPA");
  });

  it("rejects over-long names", () => {
    expect(normalizePriceListStoreName("店".repeat(61))).toBeNull();
    expect(normalizePriceListStoreName("店".repeat(60))).toBe("店".repeat(60));
  });

  it("sets the name while preserving other settings keys", () => {
    expect(withPriceListStoreName({ other: 1 }, "悅享美學")).toEqual({
      other: 1,
      priceListStoreName: "悅享美學",
    });
  });

  it("clearing the name removes the key and restores the default", () => {
    const cleared = withPriceListStoreName(
      { other: 1, priceListStoreName: "悅享美學" },
      "   ",
    );
    expect(cleared).toEqual({ other: 1 });
    expect(effectivePriceListStoreName(cleared)).toBe("THE ENJOYE");
  });
});

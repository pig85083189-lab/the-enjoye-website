import { describe, expect, it } from "vitest";
import { normalizePrizeSettings, publishedPrizeTiers, validPresentationCopy } from "./prize-presentation";

describe("published prize presentation", () => {
  const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const tier = { poolId: id, minimum: "6600", maximum: "6600", price: 500,
    prizes: [20, 15, 18].map(amount => ({ name: "好禮 " + amount,
      policy: { type: "percent_coupon", topUpOnly: true, amount } })) };
  const tiers = publishedPrizeTiers({ topUpTiers: [tier] }, [{ id, name: "A 級" }]);

  it("uses the published tier ID and preserves rate ordering and amounts", () => {
    expect(tiers).toMatchObject([{ minimum: 6600, maximum: 6600, price: 500, prizes: [{ rate: 85 }, { rate: 82 }, { rate: 80 }] }]);
    expect(publishedPrizeTiers({ topUpTiers: [] }, [{ id, name: "A 級" }])).toEqual([]);
  });
  it("accepts styling fields independently of the published terms", () => {
    const settings = normalizePrizeSettings({ title: "冬季專屬好禮", showPrice: false,
      cards: { [id]: { price: 1, rate: 50, color: "#70243c", gradient: "#c6a879",
        image: "https://example.test/image.png", labels: ["保底", "五折", "最大獎"] } } }, tiers);
    expect(settings.cards[id]).toEqual({ name: "", color: "#70243c", gradient: "#c6a879", image: "", labels: ["保底", "", "最大獎"] });
    expect(settings.showPrice).toBe(false);
    expect(validPresentationCopy("會員全品項優惠")).toBe(false);
    expect(tiers[0].price).toBe(500);
  });
});

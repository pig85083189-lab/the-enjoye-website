import { describe, expect, it } from "vitest";
import { quoteTicketRedemption } from "./ticket-redemption";
import { ticketTemplateSets } from "./ticket-templates";
import type { TicketDefinition } from "./ticket-definitions";

const base: TicketDefinition = {
  id: "t1",
  kind: "product",
  name: "精油 7 折券",
  payRate: 70,
  sessionPrice: null,
  appliesTo: ["精油全部"],
  usageLimit: null,
  expiresOn: null,
  stock: 10,
};
const today = "2026-12-11";

describe("ticket redemption", () => {
  it("product ticket discounts applicable items, unlimited quantity", () => {
    const quote = quoteTicketRedemption({
      ticket: base,
      remainingUses: null,
      remainingBalance: null,
      lines: [{ name: "薰衣草精油", unitPrice: 1000, quantity: 3 }],
      today,
    });
    expect(typeof quote).not.toBe("string");
    if (typeof quote !== "string") {
      expect(quote.payableTotal).toBe(2100);
      expect(quote.usesConsumed).toBe(0);
    }
  });

  it("course fixed price deducts sessions and mixes courses", () => {
    const quote = quoteTicketRedemption({
      ticket: { ...base, kind: "course", name: "課程單堂 $1,240 券", payRate: null, sessionPrice: 1240, appliesTo: [], usageLimit: 20 },
      remainingUses: 20,
      remainingBalance: null,
      lines: [
        { name: "臉部護理", unitPrice: 1800, quantity: 2 },
        { name: "身體舒壓", unitPrice: 2000, quantity: 1 },
      ],
      today,
    });
    if (typeof quote === "string") throw new Error(quote);
    expect(quote.payableTotal).toBe(3720);
    expect(quote.remainingUsesAfter).toBe(17);
  });

  it("course ticket rejects sessions over remaining", () => {
    const quote = quoteTicketRedemption({
      ticket: { ...base, kind: "course", payRate: null, sessionPrice: 1240, appliesTo: [] },
      remainingUses: 2,
      remainingBalance: null,
      lines: [{ name: "臉部護理", unitPrice: 1800, quantity: 3 }],
      today,
    });
    expect(quote).toContain("只剩 2 堂");
  });

  it("stored-value discount consumes tied balance, excess full price", () => {
    const quote = quoteTicketRedemption({
      ticket: { ...base, kind: "stored_value", name: "儲值 6,600・85 折券", payRate: 85, appliesTo: ["課程"] },
      remainingUses: null,
      remainingBalance: 6600,
      lines: [{ name: "臉部護理", unitPrice: 1800, quantity: 1 }],
      today,
    });
    if (typeof quote === "string") throw new Error(quote);
    expect(quote.payableTotal).toBe(1530);
    expect(quote.remainingBalanceAfter).toBe(4800);

    const over = quoteTicketRedemption({
      ticket: { ...base, kind: "stored_value", payRate: 85, appliesTo: ["課程"] },
      remainingUses: null,
      remainingBalance: 1000,
      lines: [{ name: "臉部護理", unitPrice: 1800, quantity: 1 }],
      today,
    });
    if (typeof over === "string") throw new Error(over);
    expect(over.payableTotal).toBe(850 + 800);
    expect(over.remainingBalanceAfter).toBe(0);
  });

  it("expired ticket is rejected", () => {
    const quote = quoteTicketRedemption({
      ticket: { ...base, expiresOn: "2026-12-01" },
      remainingUses: null,
      remainingBalance: null,
      lines: [{ name: "精油", unitPrice: 1000, quantity: 1 }],
      today,
    });
    expect(quote).toContain("到期");
  });

  it("templates cover three bags with stored tiers 60/30/10", () => {
    expect(ticketTemplateSets.map((set) => set.id)).toEqual(["oil", "stored_value", "course"]);
    const stored = ticketTemplateSets[1];
    expect(stored.activities.map((a) => a.topUpAmount)).toEqual([6600, 10000, 20000]);
    expect(stored.activities[0].prizes.map((p) => p.weight)).toEqual([60, 30, 10]);
    expect(stored.tickets).toHaveLength(9);
    expect(ticketTemplateSets[2].tickets.every((t) => t.usageLimit === 20)).toBe(true);
  });
});

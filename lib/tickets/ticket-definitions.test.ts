import { describe, expect, it } from "vitest";
import { exampleTickets, ticketAwardPolicyHint, ticketSummary, validateTicket } from "./ticket-definitions";

describe("ticket definitions", () => {
  it("examples cover the three ticket kinds and are all valid", () => {
    expect(new Set(exampleTickets.map((t) => t.kind))).toEqual(
      new Set(["stored_value", "product", "course"]),
    );
    for (const ticket of exampleTickets) expect(validateTicket(ticket)).toBeNull();
  });

  it("rejects a discount outside 1-99 percent", () => {
    expect(validateTicket({ ...exampleTickets[0], payRate: 100 })).toContain("折扣");
  });

  it("summarises a course fixed-price ticket in plain language", () => {
    const course = exampleTickets.find((t) => t.sessionPrice === 1240)!;
    expect(ticketSummary(course)).toContain("單堂 $1,240");
    expect(ticketSummary(course)).toContain("一張票用一堂、用完失效");
    expect(course.maxPurchaseQuantity).toBe(20);
    expect(ticketSummary(course)).toContain("最多可以買 20 堂");
    expect(ticketAwardPolicyHint(course)).toContain("fixed_price");
  });

  it("allows checking many existing courses and summarises the scope", () => {
    const course = exampleTickets.find((t) => t.sessionPrice === 1240)!;
    const many = Array.from({ length: 100 }, (_, i) => `課程${i + 1}`);
    expect(validateTicket({ ...course, appliesTo: many })).toBeNull();
    expect(validateTicket({ ...course, appliesTo: [...many, ...many, "課程201"] })).toContain("200");
    expect(ticketSummary({ ...course, appliesTo: many })).toContain("等 100 項");
  });

  it("maps a stored-value ticket to the existing topUpOnly policy", () => {
    expect(ticketAwardPolicyHint(exampleTickets[0])).toContain("topUpOnly");
    expect(ticketAwardPolicyHint(exampleTickets[0])).toContain("amount=15");
  });
});

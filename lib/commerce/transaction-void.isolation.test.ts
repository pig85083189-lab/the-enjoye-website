import { describe, expect, it } from "vitest";
import {
  evaluateTransactionVoid,
  parseTransactionVoidTarget,
  type TransactionVoidCandidate,
} from "./transaction-void";

const cashTherapy: TransactionVoidCandidate = {
  status: "COMPLETED",
  totalMinor: 207000,
  discountTotalMinor: 0,
  packageRedemption: null,
  itemTypes: ["SERVICE"],
  paymentMethods: ["CASH"],
};

describe("evaluateTransactionVoid", () => {
  it("allows a plain cash therapy receipt (Jun TX-20261216-0001 shape)", () => {
    expect(evaluateTransactionVoid("booking", cashTherapy)).toEqual({ ok: true });
  });

  it("allows a plain finance product receipt", () => {
    expect(
      evaluateTransactionVoid("finance", {
        ...cashTherapy,
        itemTypes: ["PRODUCT"],
        paymentMethods: ["CARD"],
      }),
    ).toEqual({ ok: true });
  });

  it("rejects already voided and non-completed receipts", () => {
    expect(evaluateTransactionVoid("booking", { ...cashTherapy, status: "VOIDED" }).ok).toBe(false);
    expect(evaluateTransactionVoid("booking", { ...cashTherapy, status: "PENDING" }).ok).toBe(false);
  });

  it("fail-closed on package redemption, stored value, purchases and discounts", () => {
    const blocked: TransactionVoidCandidate[] = [
      { ...cashTherapy, packageRedemption: { sessions: 1 } },
      { ...cashTherapy, paymentMethods: ["STORED_VALUE"] },
      { ...cashTherapy, paymentMethods: ["PACKAGE"] },
      { ...cashTherapy, itemTypes: ["PACKAGE_PURCHASE"] },
      { ...cashTherapy, itemTypes: ["STORED_VALUE_TOP_UP"] },
      { ...cashTherapy, discountTotalMinor: 63000 },
    ];
    for (const candidate of blocked) {
      const decision = evaluateTransactionVoid("booking", candidate);
      expect(decision.ok).toBe(false);
      if (!decision.ok) expect(decision.message.length).toBeGreaterThan(0);
    }
  });

  it("routes booking product lines to product management", () => {
    const decision = evaluateTransactionVoid("booking", {
      ...cashTherapy,
      itemTypes: ["PRODUCT"],
    });
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.message).toContain("商品及福袋交易管理");
  });
});

describe("parseTransactionVoidTarget", () => {
  it("parses booking app id and finance uuid, rejects ledger events", () => {
    expect(parseTransactionVoidTarget("tx-app-1")).toEqual({ source: "booking", id: "tx-app-1" });
    expect(parseTransactionVoidTarget("finance:abc")).toEqual({ source: "finance", id: "abc" });
    expect(parseTransactionVoidTarget("wallet:abc")).toBeNull();
    expect(parseTransactionVoidTarget("package:abc")).toBeNull();
    expect(parseTransactionVoidTarget("  ")).toBeNull();
  });
});

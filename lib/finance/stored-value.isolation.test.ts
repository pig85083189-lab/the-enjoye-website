import { describe, expect, it } from "vitest";
import { presentFinanceTransaction, sumFinanceTotals } from "./derived";
import {
  buildStoredValueTransactions,
  manualReceiptMethod,
  mapStoredValuePaymentMethod,
  parseFinanceStoredValuePayload,
  type FinanceStoredValueEntry,
} from "./stored-value";
import { storedValueManualReceiptMethod } from "@/lib/stored-value/domain";

const entry = (patch: Partial<FinanceStoredValueEntry> = {}): FinanceStoredValueEntry => ({
  id: "entry-1",
  source: "ledger_top_up",
  completedAt: "2026-12-10T02:00:00.000Z",
  customerId: "cust-1",
  customerName: "王小明",
  createdByStaffId: "staff-1",
  topUpMinor: 6600,
  bagMinor: 0,
  paymentMethod: "CARD",
  bagName: "",
  ...patch,
});

describe("finance stored-value payment mapping", () => {
  it("maps CREDIT_CARD/BANK_TRANSFER to transaction CARD/TRANSFER", () => {
    expect(mapStoredValuePaymentMethod("CREDIT_CARD")).toBe("CARD");
    expect(mapStoredValuePaymentMethod("BANK_TRANSFER")).toBe("TRANSFER");
    expect(mapStoredValuePaymentMethod("CASH")).toBe("CASH");
    expect(mapStoredValuePaymentMethod("OTHER")).toBe("OTHER");
    expect(mapStoredValuePaymentMethod("STORED_VALUE")).toBeNull();
    expect(mapStoredValuePaymentMethod(null)).toBeNull();
  });

  it("parses MANUAL_RECEIPT reasons and rejects unknown reasons", () => {
    expect(manualReceiptMethod("MANUAL_RECEIPT:CREDIT_CARD")).toBe("CARD");
    expect(manualReceiptMethod("MANUAL_RECEIPT:BANK_TRANSFER")).toBe("TRANSFER");
    expect(manualReceiptMethod("MANUAL_RECEIPT:CASH")).toBe("CASH");
    expect(manualReceiptMethod("ADJUSTMENT")).toBeNull();
    expect(manualReceiptMethod(null)).toBeNull();
  });

  it("maps checkout UI CARD/TRANSFER to the top-up API spelling", () => {
    expect(storedValueManualReceiptMethod("CARD")).toBe("CREDIT_CARD");
    expect(storedValueManualReceiptMethod("TRANSFER")).toBe("BANK_TRANSFER");
    expect(storedValueManualReceiptMethod("CASH")).toBe("CASH");
    expect(storedValueManualReceiptMethod("STORED_VALUE")).toBeNull();
  });
});

describe("finance stored-value synthetic transactions", () => {
  it("counts a general top-up once as prepaid stored value, card included", () => {
    const [tx] = buildStoredValueTransactions([entry()], "org-1", "loc-1");
    const metrics = presentFinanceTransaction(tx);
    expect(metrics.collectedMinor).toBe(6600);
    expect(metrics.storedValueTopUpMinor).toBe(6600);
    expect(metrics.productSalesMinor).toBe(0);
    expect(metrics.cardCollectedMinor).toBe(6600);
    expect(metrics.incomeKind).toBe("STORED_VALUE");
    expect(metrics.storedValueRedemptionMinor).toBe(0);
  });

  it("splits a ticket purchase into prepaid top-up plus bag product", () => {
    const [tx] = buildStoredValueTransactions(
      [
        entry({
          id: "purchase-1",
          source: "ticket_purchase",
          topUpMinor: 6600,
          bagMinor: 500,
          paymentMethod: "TRANSFER",
          bagName: "儲值福袋（85 折券）",
        }),
      ],
      "org-1",
      "loc-1",
    );
    const metrics = presentFinanceTransaction(tx);
    expect(metrics.collectedMinor).toBe(7100);
    expect(metrics.storedValueTopUpMinor).toBe(6600);
    expect(metrics.productSalesMinor).toBe(500);
    // Bag memo is a subset of product, never added on top of collected.
    expect(metrics.ticketCollectedMinor).toBe(500);
    expect(metrics.incomeKind).toBe("STORED_VALUE");
    const totals = sumFinanceTotals([metrics], []);
    expect(totals.collectedRevenueMinor).toBe(7100);
    expect(
      totals.serviceCollectedMinor +
        totals.packageSalesMinor +
        totals.productSalesMinor +
        totals.storedValueTopUpMinor +
        totals.otherCollectedMinor,
    ).toBe(totals.collectedRevenueMinor);
  });

  it("fails closed on malformed server payloads", () => {
    expect(() => parseFinanceStoredValuePayload(null)).toThrow();
    expect(() =>
      parseFinanceStoredValuePayload({
        entries: [{ ...entry(), paymentMethod: "STORED_VALUE" }],
        unassigned: [],
      }),
    ).toThrow();
    const parsed = parseFinanceStoredValuePayload({
      entries: [entry()],
      unassigned: [
        {
          completedAt: "2026-12-10T02:00:00.000Z",
          amountMinor: 500,
          source: "ticket_purchase",
          reason: "no_location_multi_store",
        },
      ],
      truncated: false,
    });
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.unassigned).toHaveLength(1);
  });
});

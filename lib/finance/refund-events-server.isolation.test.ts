import { describe, expect, it } from "vitest";
import { buildFinanceRefundEvents } from "./refund-events-server";

const tx = (id: string, status: string, voided_at: string | null = null) => ({
  id,
  transaction_number: `TX-${id}`,
  completed_at: "2026-12-01T02:00:00.000Z",
  status,
  voided_at,
});
const pay = (transaction_id: string, method: string, amount_minor: number) => ({
  transaction_id,
  method,
  amount_minor,
});

describe("finance refund server read model", () => {
  it("caps cumulative partial oil refunds at external tenders", () => {
    const events = buildFinanceRefundEvents({
      oil: [
        { id: "r2", original_receipt_id: "t1", amount: 400, completed_at: "2026-12-03T02:00:00.000Z" },
        { id: "r1", original_receipt_id: "t1", amount: 300, completed_at: "2026-12-02T02:00:00.000Z" },
      ],
      course: [], packageRefunds: [], topUp: [], voided: [],
      transactions: [tx("t1", "COMPLETED")],
      payments: [pay("t1", "CASH", 500), pay("t1", "STORED_VALUE", 200)],
    });
    const byId = new Map(events.map((e) => [e.id, e]));
    expect(byId.get("oil:r1")?.deductedMinor).toBe(300);
    expect(byId.get("oil:r2")?.deductedMinor).toBe(200);
    expect(byId.get("oil:r2")?.storedValueReturnedMinor).toBe(200);
  });

  it("never deducts a VOIDED original twice and excludes dedicated voids", () => {
    const events = buildFinanceRefundEvents({
      oil: [],
      course: [{ transaction_id: "t1", created_at: "2026-12-02T02:00:00.000Z" }],
      packageRefunds: [], topUp: [],
      voided: [tx("t1", "VOIDED", "2026-12-02T03:00:00.000Z"), tx("t2", "VOIDED", "2026-12-04T03:00:00.000Z")],
      transactions: [tx("t1", "VOIDED", "2026-12-02T03:00:00.000Z"), tx("t2", "VOIDED", "2026-12-04T03:00:00.000Z")],
      payments: [pay("t1", "CARD", 500), pay("t2", "CASH", 735), pay("t2", "STORED_VALUE", 100)],
    });
    expect(events.map((e) => e.id).sort()).toEqual(["course:t1", "void:t2"]);
    expect(events.every((e) => e.deductedMinor === 0)).toBe(true);
    expect(events.find((e) => e.id === "void:t2")?.storedValueReturnedMinor).toBe(100);
  });

  it("skips refund rows whose transaction is outside the scoped location", () => {
    const events = buildFinanceRefundEvents({
      oil: [{ id: "r1", original_receipt_id: "elsewhere", amount: 500, completed_at: "2026-12-02T02:00:00.000Z" }],
      course: [], packageRefunds: [], topUp: [], voided: [],
      transactions: [],
      payments: [],
    });
    expect(events).toEqual([]);
  });
});

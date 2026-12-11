import { describe, expect, it } from "vitest";
import {
  receiptToWorkspaceTransaction,
  receiptsToWorkspaceTransactions,
  type ReceiptWorkspaceRowInput,
} from "./receipt-workspace";

const ORG = "org-the-enjoye";
const LOCATIONS = new Map([["db-location", "main"]]);

function receiptRow(overrides: Partial<ReceiptWorkspaceRowInput> = {}): ReceiptWorkspaceRowInput {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    source: "finance",
    transaction_number: "TX-20261210-0002",
    completed_at: "2026-12-10T06:07:40.852613+00:00",
    status: "COMPLETED",
    total_minor: 735,
    subtotal_minor: 1224,
    discount_total_minor: 489,
    location_id: "db-location",
    member: { full_name: "測試會員" },
    ...overrides,
  };
}

describe("paged receipt -> workspace mapping", () => {
  it("maps a Finance receipt to a workspace transaction without inventing money", () => {
    const { transaction, customer } = receiptToWorkspaceTransaction(
      ORG,
      receiptRow({
        managementKey: "finance:11111111-1111-4111-8111-111111111111",
        lines: [
          { type: "SERVICE", name_snapshot: "療程", quantity: 1, line_total_minor: 1224 },
        ],
        payments: [{ method: "CASH", amount_minor: 735 }],
      }),
      LOCATIONS,
    );
    expect(transaction.id).toBe("finance:11111111-1111-4111-8111-111111111111");
    expect(transaction.transactionNumber).toBe("TX-20261210-0002");
    expect(transaction.subtotal).toBe(1224);
    expect(transaction.discountTotal).toBe(489);
    expect(transaction.total).toBe(735);
    expect(transaction.locationId).toBe("main");
    expect(transaction.items).toHaveLength(1);
    expect(transaction.items[0]).toMatchObject({
      type: "SERVICE",
      nameSnapshot: "療程",
      lineTotal: 1224,
    });
    expect(transaction.payments).toMatchObject([
      { method: "CASH", amount: 735 },
    ]);
    expect(transaction.financePackageRefund).toBe(false);
    expect(customer).toMatchObject({ organizationId: ORG, name: "測試會員" });
  });

  it("keeps a Booking receipt under its app id so ?id= deep links still match", () => {
    const { transaction } = receiptToWorkspaceTransaction(
      ORG,
      receiptRow({
        id: "22222222-2222-4222-8222-222222222222",
        source: "booking",
        managementKey: "booking-app",
        transaction_number: "RC-booking",
        total_minor: 1000,
        subtotal_minor: 1000,
        discount_total_minor: 0,
      }),
      LOCATIONS,
    );
    expect(transaction.id).toBe("booking-app");
    expect(transaction.transactionNumber).toBe("RC-booking");
  });

  it("marks a package-sale Finance receipt so the refund link stays available", () => {
    const { transaction } = receiptToWorkspaceTransaction(
      ORG,
      receiptRow({
        lines: [
          {
            type: "PACKAGE_PURCHASE",
            name_snapshot: "套票",
            quantity: 1,
            line_total_minor: 735,
          },
        ],
      }),
      LOCATIONS,
    );
    expect(transaction.financePackageRefund).toBe(true);
  });

  it("maps a wallet TOP_UP event to a ledger-only row, like the old history did", () => {
    const { transaction } = receiptToWorkspaceTransaction(
      ORG,
      {
        id: "33333333-3333-4333-8333-333333333333",
        source: "wallet",
        event: "wallet",
        eventType: "TOP_UP",
        delta: 500,
        completed_at: "2026-12-10T06:07:40.852613+00:00",
        status: "COMPLETED",
        location_id: "db-location",
        member: { full_name: "測試會員" },
      },
      LOCATIONS,
    );
    expect(transaction.id).toBe("wallet:33333333-3333-4333-8333-333333333333");
    expect(transaction.ledgerOnly).toBe(true);
    expect(transaction.total).toBe(500);
    expect(transaction.items[0]?.type).toBe("STORED_VALUE_TOP_UP");
    expect(transaction.payments).toEqual([]);
  });

  it("maps a package event to a ledger-only row with its session delta", () => {
    const { transaction } = receiptToWorkspaceTransaction(
      ORG,
      {
        id: "44444444-4444-4444-8444-444444444444",
        source: "package",
        event: "package",
        eventType: "REDEMPTION",
        delta: -2,
        completed_at: "2026-12-10T06:07:40.852613+00:00",
        status: "COMPLETED",
        location_id: "db-location",
        member: { full_name: "測試會員" },
      },
      LOCATIONS,
    );
    expect(transaction.id).toBe("package:44444444-4444-4444-8444-444444444444");
    expect(transaction.ledgerOnly).toBe(true);
    expect(transaction.items[0]?.sessionCountSnapshot).toBe(-2);
  });

  it("does not invent a payment method for an unknown tender", () => {
    const { transaction } = receiptToWorkspaceTransaction(
      ORG,
      receiptRow({ payments: [{ method: "MYSTERY", amount_minor: 100 }] }),
      LOCATIONS,
    );
    expect(transaction.payments).toEqual([]);
    expect(transaction.total).toBe(735);
  });

  it("maps a page without dropping rows", () => {
    const { transactions, customers } = receiptsToWorkspaceTransactions(
      ORG,
      [receiptRow(), receiptRow({ id: "55555555-5555-4555-8555-555555555555" })],
      LOCATIONS,
    );
    expect(transactions).toHaveLength(2);
    expect(customers).toHaveLength(2);
  });
});

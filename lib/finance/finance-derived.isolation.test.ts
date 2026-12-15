import { describe, expect, it } from "vitest";
import type { Transaction } from "@/lib/commerce/domain";
import { STORED_VALUE_WRITE_OPEN } from "@/lib/commerce/transaction-tender-presentation";
import {
  filterCompletedInScope,
  financeServiceValueMinor,
  presentFinanceTransaction,
  sumFinanceTotals,
} from "@/lib/finance/derived";
import { FINANCE_STORED_VALUE_WRITE_OPEN } from "@/lib/finance/domain";
import { monthRangeContaining } from "@/lib/finance/period";
import {
  classifyFinanceRefundError,
  filterRefundsInRange,
  financeRefundEventFromRow,
  type FinanceRefundEvent,
} from "@/lib/finance/refund";
import { LOC_ENJOYE_PRIMARY_ID, LOC_ENJOYE_SECONDARY_ID, ORG_ENJOYE_ID } from "@/lib/tenant/constants";
import type { Expense } from "@/lib/finance/domain";

const ORG = ORG_ENJOYE_ID;
const LOC = LOC_ENJOYE_PRIMARY_ID;
const OTHER_ORG = "org-lumiere";
const OTHER_LOC = LOC_ENJOYE_SECONDARY_ID;

function tx(partial: Partial<Transaction> & Pick<Transaction, "id" | "items" | "payments">): Transaction {
  return {
    organizationId: ORG,
    locationId: LOC,
    customerId: "cust-1",
    transactionNumber: "TX-1",
    status: "COMPLETED",
    discounts: [],
    subtotal: partial.items.reduce((sum, item) => sum + item.lineSubtotal, 0),
    discountTotal: partial.items.reduce((sum, item) => sum + item.discountAmount, 0),
    total: partial.items.reduce((sum, item) => sum + item.lineTotal, 0),
    currency: "TWD",
    createdByStaffId: "staff-001",
    completedAt: "2026-10-06T09:00:00.000Z",
    ...partial,
  };
}

function expense(partial: Partial<Expense> & Pick<Expense, "id" | "amountMinor">): Expense {
  return {
    appId: partial.id,
    organizationId: ORG,
    locationId: LOC,
    expenseDate: "2026-10-06",
    category: "SUPPLIES",
    name: "耗材",
    paymentMethod: "CASH",
    vendor: "",
    note: "",
    receiptUrl: null,
    createdByStaffId: "staff-001",
    createdAt: "2026-10-06T09:00:00.000Z",
    updatedAt: "2026-10-06T09:00:00.000Z",
    ...partial,
  };
}

describe("finance derived metrics", () => {
  it("counts CASH collection as collected revenue", () => {
    const cash = tx({
      id: "tx-cash",
      items: [
        {
          id: "i1",
          type: "SERVICE",
          nameSnapshot: "美波澎潤upupSPA",
          unitPrice: 1800,
          quantity: 1,
          lineSubtotal: 1800,
          discountAmount: 0,
          lineTotal: 1800,
        },
      ],
      payments: [
        { id: "p1", method: "CASH", amount: 1800, paidAt: "2026-10-06T09:00:00.000Z" },
      ],
    });
    const metrics = presentFinanceTransaction(cash);
    expect(metrics.collectedMinor).toBe(1800);
    expect(metrics.serviceCollectedMinor).toBe(1800);
    expect(metrics.serviceValueMinor).toBe(1800);
    expect(metrics.packageSalesMinor).toBe(0);
  });

  it("counts package sale as collected + package sales, not service value", () => {
    const sale = tx({
      id: "tx-pkg-sale",
      items: [
        {
          id: "i1",
          type: "PACKAGE_PURCHASE",
          nameSnapshot: "性感美胸10堂",
          unitPrice: 22000,
          quantity: 1,
          lineSubtotal: 22000,
          discountAmount: 0,
          lineTotal: 22000,
          sessionCountSnapshot: 10,
        },
      ],
      payments: [
        { id: "p1", method: "CASH", amount: 22000, paidAt: "2026-10-06T08:32:00.000Z" },
      ],
    });
    const metrics = presentFinanceTransaction(sale);
    expect(metrics.collectedMinor).toBe(22000);
    expect(metrics.packageSalesMinor).toBe(22000);
    expect(metrics.serviceValueMinor).toBe(0);
    expect(financeServiceValueMinor(sale)).toBe(0);
  });

  it("does not add package redemption to collected revenue and keeps service value", () => {
    const redemption = tx({
      id: "tx-redeem",
      items: [
        {
          id: "i1",
          type: "SERVICE",
          nameSnapshot: "美波澎潤upupSPA",
          unitPrice: 1800,
          quantity: 1,
          lineSubtotal: 1800,
          discountAmount: 1800,
          lineTotal: 0,
        },
      ],
      payments: [],
      packageRedemption: {
        customerPackageId: "cpkg-1",
        serviceId: "svc-1",
        sessions: 1,
      },
      total: 0,
    });
    const metrics = presentFinanceTransaction(redemption);
    expect(metrics.collectedMinor).toBe(0);
    expect(metrics.serviceValueMinor).toBe(1800);
    expect(metrics.packageRedemptionValueMinor).toBe(1800);
  });

  it("subtracts expenses from operating cash delta", () => {
    const cash = tx({
      id: "tx-cash",
      items: [
        {
          id: "i1",
          type: "SERVICE",
          nameSnapshot: "服務",
          unitPrice: 1800,
          quantity: 1,
          lineSubtotal: 1800,
          discountAmount: 0,
          lineTotal: 1800,
        },
      ],
      payments: [
        { id: "p1", method: "CASH", amount: 1800, paidAt: "2026-10-06T09:00:00.000Z" },
      ],
    });
    const totals = sumFinanceTotals(
      [presentFinanceTransaction(cash)],
      [expense({ id: "exp-1", amountMinor: 300 })],
    );
    expect(totals.collectedRevenueMinor).toBe(1800);
    expect(totals.expenseMinor).toBe(300);
    expect(totals.operatingCashDeltaMinor).toBe(1500);
    expect(totals.storedValueWriteOpen).toBe(false);
    expect(FINANCE_STORED_VALUE_WRITE_OPEN).toBe(false);
    expect(STORED_VALUE_WRITE_OPEN).toBe(false);
  });

  it("isolates organization and location", () => {
    const localTx = tx({
      id: "tx-local",
      items: [
        {
          id: "i1",
          type: "SERVICE",
          nameSnapshot: "服務",
          unitPrice: 1800,
          quantity: 1,
          lineSubtotal: 1800,
          discountAmount: 0,
          lineTotal: 1800,
        },
      ],
      payments: [
        { id: "p1", method: "CASH", amount: 1800, paidAt: "2026-10-06T09:00:00.000Z" },
      ],
    });
    const otherOrg = tx({
      ...localTx,
      id: "tx-other-org",
      organizationId: OTHER_ORG,
    });
    const otherLoc = tx({
      ...localTx,
      id: "tx-other-loc",
      locationId: OTHER_LOC,
    });
    const scoped = filterCompletedInScope({
      transactions: [localTx, otherOrg, otherLoc],
      expenses: [
        expense({ id: "e1", amountMinor: 100 }),
        expense({ id: "e2", amountMinor: 999, organizationId: OTHER_ORG }),
        expense({ id: "e3", amountMinor: 888, locationId: OTHER_LOC }),
      ],
      organizationId: ORG,
      locationId: LOC,
      range: monthRangeContaining("2026-10-06"),
    });
    expect(scoped.metrics).toHaveLength(1);
    expect(scoped.metrics[0].transactionId).toBe("tx-local");
    expect(scoped.expenses.map((row) => row.id)).toEqual(["e1"]);
  });

  it("buckets stored-value top-up as prepaid, not other income; voided excluded", () => {
    const topUp = tx({
      id: "tx-topup",
      items: [
        {
          id: "i1",
          type: "STORED_VALUE_TOP_UP",
          nameSnapshot: "儲值加值",
          unitPrice: 6600,
          quantity: 1,
          lineSubtotal: 6600,
          discountAmount: 0,
          lineTotal: 6600,
        },
      ],
      payments: [
        { id: "p1", method: "CASH", amount: 6600, paidAt: "2026-10-06T09:00:00.000Z" },
      ],
    });
    const metrics = presentFinanceTransaction(topUp);
    expect(metrics.collectedMinor).toBe(6600);
    expect(metrics.storedValueTopUpMinor).toBe(6600);
    expect(metrics.otherCollectedMinor).toBe(0);
    expect(metrics.serviceCollectedMinor).toBe(0);
    const totals = sumFinanceTotals([metrics], []);
    expect(
      totals.serviceCollectedMinor +
        totals.packageSalesMinor +
        totals.productSalesMinor +
        totals.storedValueTopUpMinor +
        totals.otherCollectedMinor,
    ).toBe(totals.collectedRevenueMinor);
    const voided = tx({ ...topUp, id: "tx-voided", status: "VOIDED" });
    const scoped = filterCompletedInScope({
      transactions: [topUp, voided],
      expenses: [],
      organizationId: ORG,
      locationId: LOC,
      range: monthRangeContaining("2026-10-06"),
    });
    expect(scoped.metrics.map((row) => row.transactionId)).toEqual(["tx-topup"]);
  });

  function refund(partial: Partial<FinanceRefundEvent>): FinanceRefundEvent {
    return {
      id: "rf-1",
      source: "oil",
      refundedAt: "2026-11-02T02:00:00.000Z",
      refundYmd: "2026-11-02",
      originalTransactionId: "tx-orig",
      originalTransactionNumber: "TX-ORIG",
      originalCompletedAt: "2026-10-06T09:00:00.000Z",
      originalStatus: "COMPLETED",
      amountMinor: 500,
      deductedMinor: 500,
      storedValueReturnedMinor: 0,
      ...partial,
    };
  }

  it("deducts a cross-period refund in the refund period only", () => {
    const october = monthRangeContaining("2026-10-06");
    const november = monthRangeContaining("2026-11-02");
    const events = [refund({})];
    expect(filterRefundsInRange(events, october)).toHaveLength(0);
    expect(filterRefundsInRange(events, november)).toHaveLength(1);
    const totals = sumFinanceTotals([], [], filterRefundsInRange(events, november));
    expect(totals.refundMinor).toBe(500);
    expect(totals.netCollectedMinor).toBe(-500);
  });

  it("never deducts a refund whose original is already VOIDED", () => {
    const event = financeRefundEventFromRow({
      id: "rf-void",
      source: "package",
      refundedAt: "2026-11-02T02:00:00.000Z",
      originalTransactionId: "tx-voided",
      originalTransactionNumber: "TX-V",
      originalCompletedAt: "2026-10-06T09:00:00.000Z",
      originalStatus: "VOIDED",
      amountMinor: 12000,
      deductedMinor: 12000,
      storedValueReturnedMinor: 2000,
    });
    expect(event?.deductedMinor).toBe(0);
    expect(event?.storedValueReturnedMinor).toBe(2000);
    const totals = sumFinanceTotals([], [], event ? [event] : []);
    expect(totals.refundMinor).toBe(0);
    expect(totals.netCollectedMinor).toBe(0);
  });

  it("sums partial refunds and keeps stored-value return out of cash", () => {
    const totals = sumFinanceTotals(
      [],
      [],
      [
        refund({ id: "rf-a", amountMinor: 300, deductedMinor: 300 }),
        refund({
          id: "rf-b",
          amountMinor: 200,
          deductedMinor: 0,
          storedValueReturnedMinor: 200,
        }),
      ],
    );
    expect(totals.refundMinor).toBe(300);
  });

  it("gross minus refund equals net, and card/ticket are memo subsets", () => {
    const bag = tx({
      id: "tx-bag",
      items: [
        {
          id: "i1",
          type: "PRODUCT",
          nameSnapshot: "課程自由福袋",
          unitPrice: 500,
          quantity: 1,
          lineSubtotal: 500,
          discountAmount: 0,
          lineTotal: 500,
        },
      ],
      payments: [
        { id: "p1", method: "CARD", amount: 500, paidAt: "2026-10-06T09:00:00.000Z" },
      ],
    });
    const totals = sumFinanceTotals(
      [presentFinanceTransaction(bag)],
      [expense({ id: "exp-1", amountMinor: 100 })],
      [refund({ refundYmd: "2026-10-20", amountMinor: 500, deductedMinor: 500 })],
    );
    expect(totals.collectedRevenueMinor).toBe(500);
    expect(totals.netCollectedMinor).toBe(0);
    expect(totals.operatingCashDeltaMinor).toBe(-100);
    expect(totals.cardCollectedMinor).toBe(500);
    expect(totals.ticketCollectedMinor).toBe(500);
    // Memo subsets must not inflate the source buckets.
    expect(
      totals.serviceCollectedMinor +
        totals.packageSalesMinor +
        totals.productSalesMinor +
        totals.storedValueTopUpMinor +
        totals.otherCollectedMinor,
    ).toBe(totals.collectedRevenueMinor);
  });
});

describe("finance refund error classification", () => {
  function rpcError(code: string, message: string, hint?: string) {
    return Object.assign(new Error(message), { code, hint });
  }

  it("names a stale PostgREST schema cache instead of unapplied SQL", () => {
    const result = classifyFinanceRefundError(
      rpcError(
        "PGRST202",
        "Could not find the function public.finance_refund_events(p_location_id, p_organization_id) in the schema cache",
      ),
    );
    expect(result.kind).toBe("schema-cache");
    expect(result.message).toContain("API 快取");
    expect(result.message).toContain("PGRST202");
    expect(result.message).not.toContain("需先在 Finance 資料庫執行退款串接 SQL");
  });

  it("distinguishes missing internal table/function from forbidden", () => {
    expect(
      classifyFinanceRefundError(
        rpcError("42P01", 'relation "public.package_purchase_refunds" does not exist'),
      ).kind,
    ).toBe("missing-relation");
    expect(
      classifyFinanceRefundError(
        rpcError("42883", "function public.user_can_access_location(uuid, uuid) does not exist"),
      ).kind,
    ).toBe("missing-function");
    const forbidden = classifyFinanceRefundError(
      rpcError("42501", "finance refund history forbidden"),
    );
    expect(forbidden.kind).toBe("forbidden");
    expect(forbidden.message).toContain("OWNER / MANAGER / ACCOUNTANT");
  });

  it("keeps the original detail and hint for other failures", () => {
    const result = classifyFinanceRefundError(
      rpcError("22P02", 'invalid input syntax for type uuid: "org-the-enjoye"'),
    );
    expect(result.kind).toBe("invalid-id");
    expect(result.message).toContain("org-the-enjoye");
  });
});

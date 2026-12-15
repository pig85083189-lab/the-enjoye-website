import { describe, expect, it } from "vitest";
import type { Transaction } from "@/lib/commerce/domain";
import type { Expense } from "./domain";
import type { FinanceRefundEvent } from "./refund";
import {
  breakEven,
  budgetUsage,
  compareSmart,
  computeSmartMetrics,
  filterSmartIncomeRows,
  buildSmartIncomeRows,
  monthlyRowsForYear,
  paginate,
  previousEqualRange,
  recurringDueList,
  resolveSmartPreset,
  targetProgress,
  yearAgoRange,
  type SmartMetricsInput,
} from "./smart-metrics";

const ORG = "org-test";
const LOC = "loc-test";
const RANGE = { startYmd: "2026-12-01", endYmd: "2026-12-31" };

function tx(partial: Partial<Transaction> & Pick<Transaction, "id" | "items" | "payments">): Transaction {
  return {
    organizationId: ORG,
    locationId: LOC,
    customerId: "cust-1",
    transactionNumber: `TX-${partial.id}`,
    status: "COMPLETED",
    discounts: [],
    subtotal: 0,
    discountTotal: 0,
    total: 0,
    currency: "TWD",
    createdByStaffId: "staff-1",
    completedAt: "2026-12-10T02:00:00.000Z", // 2026-12-10 Taipei
    ...partial,
  };
}

function item(
  type: Transaction["items"][number]["type"],
  nameSnapshot: string,
  lineTotal: number,
  extra: Partial<Transaction["items"][number]> = {},
): Transaction["items"][number] {
  return {
    id: `i-${nameSnapshot}`,
    type,
    nameSnapshot,
    unitPrice: lineTotal,
    quantity: 1,
    lineSubtotal: lineTotal,
    discountAmount: 0,
    lineTotal,
    ...extra,
  };
}

function expense(partial: Partial<Expense>): Expense {
  return {
    id: "exp-1",
    appId: "exp-a-b",
    organizationId: ORG,
    locationId: LOC,
    expenseDate: "2026-12-05",
    category: "RENT",
    name: "店租",
    amountMinor: 30000,
    paymentMethod: "TRANSFER",
    vendor: "",
    note: "",
    receiptUrl: null,
    createdByStaffId: "staff-1",
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    ...partial,
  };
}

function refund(partial: Partial<FinanceRefundEvent>): FinanceRefundEvent {
  return {
    id: "ref-1",
    source: "oil",
    refundedAt: "2026-12-12T02:00:00.000Z",
    refundYmd: "2026-12-12",
    originalTransactionId: "tx-old",
    originalTransactionNumber: "TX-old",
    originalCompletedAt: "2026-11-20T02:00:00.000Z",
    originalStatus: "COMPLETED",
    amountMinor: 500,
    deductedMinor: 500,
    storedValueReturnedMinor: 0,
    ...partial,
  };
}

function baseInput(partial: Partial<SmartMetricsInput> = {}): SmartMetricsInput {
  return {
    transactions: [
      tx({
        id: "svc",
        items: [item("SERVICE", "臉部護理", 2000)],
        payments: [{ id: "p1", method: "CARD", amount: 2000, paidAt: "2026-12-10T02:00:00.000Z" }],
      }),
      tx({
        id: "topup",
        items: [item("STORED_VALUE_TOP_UP", "儲值入帳", 6600)],
        payments: [{ id: "p2", method: "CASH", amount: 6600, paidAt: "2026-12-10T02:00:00.000Z" }],
      }),
      tx({
        id: "redeem",
        items: [item("SERVICE", "臉部護理", 0, { lineSubtotal: 2000, discountAmount: 2000 })],
        payments: [{ id: "p3", method: "STORED_VALUE", amount: 2000, paidAt: "2026-12-10T02:00:00.000Z" }],
      }),
      tx({
        id: "voided",
        status: "VOIDED",
        items: [item("PRODUCT", "精油", 1000)],
        payments: [{ id: "p4", method: "CASH", amount: 1000, paidAt: "2026-12-10T02:00:00.000Z" }],
      }),
    ],
    expenses: [expense({})],
    refunds: [refund({})],
    organizationId: ORG,
    locationId: LOC,
    range: RANGE,
    refundAvailability: "ready",
    expenseAvailability: "ready",
    storedValueAvailability: "ready",
    staffNameById: { "staff-1": "宜欣" },
    ...partial,
  };
}

describe("smart metrics basis", () => {
  it("net = gross external − refund; prepaid excluded from realized, redemption added", () => {
    const m = computeSmartMetrics(baseInput());
    expect(m.gross.valueMinor).toBe(8600); // 2000 service + 6600 top-up, voided excluded
    expect(m.refund.valueMinor).toBe(500);
    expect(m.net.valueMinor).toBe(8100);
    expect(m.prepaidIncrease.valueMinor).toBe(6600);
    // realized = service 2000 + stored redemption 2000 (top-up excluded)
    expect(m.realized.valueMinor).toBe(4000);
    expect(m.realizedAfterRefund.valueMinor).toBe(3500);
    expect(m.cashDelta.valueMinor).toBe(8100 - 30000);
    expect(m.voidedCount).toBe(1);
    expect(m.reconciliation.every((row) => row.ok === true)).toBe(true);
  });

  it("unavailable refund/expense yields null, never fake zero", () => {
    const m = computeSmartMetrics(
      baseInput({ refundAvailability: "unavailable", expenseAvailability: "unavailable" }),
    );
    expect(m.net.valueMinor).toBeNull();
    expect(m.expense.valueMinor).toBeNull();
    expect(m.cashDelta.valueMinor).toBeNull();
    expect(m.daily.every((row) => row.netMinor === null)).toBe(true);
    expect(m.reconciliation.some((row) => row.ok === null)).toBe(true);
  });

  it("gross profit only when costs cover every sold item", () => {
    const noCost = computeSmartMetrics(baseInput());
    expect(noCost.grossProfit.valueMinor).toBeNull();
    expect(noCost.operatingProfit.valueMinor).toBeNull();
    expect(noCost.cost.complete).toBe(false);

    const withCost = computeSmartMetrics(
      baseInput({
        costs: [
          {
            subjectType: "SERVICE",
            subjectId: null,
            subjectAppId: null,
            nameSnapshot: "臉部護理",
            unitCostMinor: 600,
            consumablesMinor: 100,
            effectiveFrom: "2026-01-01",
            effectiveTo: null,
          },
        ],
      }),
    );
    expect(withCost.cost.complete).toBe(true);
    // two sold service items (paid + redemption visit) × 700
    expect(withCost.cost.cogsMinor).toBe(1400);
    expect(withCost.grossProfit.valueMinor).toBe(3500 - 1400);
    expect(withCost.operatingProfit.valueMinor).toBe(3500 - 1400 - 30000);
  });

  it("staff filter only counts that checkout staff", () => {
    const m = computeSmartMetrics(baseInput({ staffId: "nobody" }));
    expect(m.transactionCount).toBe(0);
    expect(m.gross.valueMinor).toBe(0);
    expect(m.averageTicket.valueMinor).toBeNull();
  });
});

describe("period helpers", () => {
  it("presets and equal-length previous / YoY ranges", () => {
    expect(resolveSmartPreset("prevMonth", "2026-12-15")).toEqual({
      startYmd: "2026-11-01",
      endYmd: "2026-11-30",
    });
    expect(resolveSmartPreset("quarter", "2026-12-15")).toEqual({
      startYmd: "2026-10-01",
      endYmd: "2026-12-31",
    });
    expect(previousEqualRange({ startYmd: "2026-12-01", endYmd: "2026-12-10" })).toEqual({
      startYmd: "2026-11-21",
      endYmd: "2026-11-30",
    });
    expect(yearAgoRange({ startYmd: "2026-02-01", endYmd: "2026-02-28" })).toEqual({
      startYmd: "2025-02-01",
      endYmd: "2025-02-28",
    });
  });

  it("comparison never fabricates +100% from zero", () => {
    expect(compareSmart(100, 0).percent).toBeNull();
    expect(compareSmart(0, 0).label).toBe("持平");
    expect(compareSmart(150, 100).percent).toBe(50);
    expect(compareSmart(null, 100).label).toBe("資料不足");
  });
});

describe("targets, budgets, recurring, break-even", () => {
  it("target progress uses net receipts basis and null when unknown", () => {
    const m = computeSmartMetrics(baseInput());
    const [row] = targetProgress(
      [{ periodMonth: "2026-12-01", metric: "NET_RECEIPTS", targetAmountMinor: 16200, targetCount: null }],
      "2026-12-01",
      m,
      "NET_RECEIPTS",
    );
    expect(row.actualMinor).toBe(8100);
    expect(row.ratio).toBe(0.5);
  });

  it("budget actual resolves by system code; unknown expense stays null", () => {
    const budgets = [
      { periodMonth: "2026-12-01", categoryId: null, systemCode: "RENT", budgetAmountMinor: 25000, warnThresholdBps: 8000 },
    ];
    const [ready] = budgetUsage(budgets, "2026-12-01", [expense({})], true);
    expect(ready.actualMinor).toBe(30000);
    expect(ready.overBudget).toBe(true);
    const [unknown] = budgetUsage(budgets, "2026-12-01", [expense({})], false);
    expect(unknown.actualMinor).toBeNull();
  });

  it("recurring due clamps day-of-month and marks posted/overdue", () => {
    const due = recurringDueList(
      [
        {
          id: "r1",
          name: "店租",
          categoryId: null,
          systemCode: "RENT",
          amountMinor: 30000,
          amountIsEstimate: false,
          paymentMethod: "TRANSFER",
          frequency: "MONTHLY",
          dayOfMonth: 31,
          startPeriodMonth: "2026-01-01",
          endPeriodMonth: null,
          isActive: true,
          postedPeriodMonths: ["2026-11-01"],
        },
      ],
      "2026-12-15",
    );
    const dec = due.find((row) => row.periodMonth === "2026-12-01");
    expect(dec?.dueYmd).toBe("2026-12-31");
    expect(dec?.status).toBe("upcoming");
    expect(due.some((row) => row.periodMonth === "2026-11-01" && row.status === "posted")).toBe(false);
  });

  it("break-even requires margin and fixed cost", () => {
    expect(breakEven({ fixedCostMinor: 30000, variableCostRatio: 0.4, averageTicketMinor: 2000 })).toEqual(
      expect.objectContaining({ requiredRevenueMinor: 50000, requiredTransactions: 25 }),
    );
    expect(
      breakEven({ fixedCostMinor: 30000, variableCostRatio: null, averageTicketMinor: null })
        .requiredRevenueMinor,
    ).toBeNull();
    expect(
      breakEven({ fixedCostMinor: 30000, variableCostRatio: 1, averageTicketMinor: null })
        .requiredRevenueMinor,
    ).toBeNull();
  });
});

describe("income filter, pagination, annual", () => {
  it("filters by kind/payment/amount/query/status and paginates", () => {
    const rows = buildSmartIncomeRows({
      transactions: baseInput().transactions,
      organizationId: ORG,
      locationId: LOC,
      range: RANGE,
      staffNameById: { "staff-1": "宜欣" },
    });
    expect(rows).toHaveLength(4);
    expect(filterSmartIncomeRows(rows, { status: "VOIDED" })).toHaveLength(1);
    expect(filterSmartIncomeRows(rows, { paymentMethod: "CARD" })).toHaveLength(1);
    expect(filterSmartIncomeRows(rows, { minMinor: 3000 })).toHaveLength(1);
    expect(filterSmartIncomeRows(rows, { query: "儲值" })).toHaveLength(1);
    const page = paginate(rows, 9, 3);
    expect(page.page).toBe(2);
    expect(page.pageRows).toHaveLength(1);
  });

  it("monthly annual rows sum to the year from loaded data", () => {
    const rows = monthlyRowsForYear(baseInput(), 2026);
    expect(rows).toHaveLength(12);
    expect(rows[11].netMinor).toBe(8100);
    expect(rows[0].netMinor).toBe(0);
  });
});

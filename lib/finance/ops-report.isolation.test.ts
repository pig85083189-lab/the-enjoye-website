import { describe, expect, it } from "vitest";
import type { Transaction } from "@/lib/commerce/domain";
import type { Expense } from "./domain";
import { computeSmartMetrics, type SmartCostVersion } from "./smart-metrics";
import {
  cashWaterfall,
  classifyQuadrant,
  completenessRows,
  deltaLabel,
  diagnose,
  expenseByBehavior,
  forecast,
  itemDetails,
  memberStats,
  per100Allocation,
  resolveOpsPreset,
  scopedCompleted,
  targetProfitRevenue,
} from "./ops-report";
import {
  isOpsDecisionsMissingTableError,
  parseSaveDecisionInput,
  unavailableDecisions,
} from "./ops-decisions";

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
    completedAt: "2026-12-10T02:00:00.000Z",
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
    id: `i-${nameSnapshot}-${Math.random()}`,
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
    id: "exp-1", appId: "exp-a", organizationId: ORG, locationId: LOC,
    expenseDate: "2026-12-05", category: "RENT", name: "店租", amountMinor: 30000,
    paymentMethod: "TRANSFER", vendor: "", note: "", receiptUrl: null,
    createdByStaffId: "staff-1",
    createdAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z",
    ...partial,
  };
}
const cost = (partial: Partial<SmartCostVersion>): SmartCostVersion => ({
  subjectType: "SERVICE", subjectId: null, subjectAppId: null,
  nameSnapshot: "臉部課程", unitCostMinor: 400, consumablesMinor: 100,
  laborMinutes: 60, effectiveFrom: "2026-01-01", effectiveTo: null,
  ...partial,
});

function metrics(transactions: Transaction[], expenses: Expense[] = [], costs: SmartCostVersion[] | null = null) {
  return computeSmartMetrics({
    transactions, expenses, refunds: [],
    organizationId: ORG, locationId: LOC, range: RANGE,
    refundAvailability: "ready", expenseAvailability: "ready",
    storedValueAvailability: "ready", costs, cardFeeBps: 250,
  });
}

describe("ops presets", () => {
  it("resolves 上週/去年/自訂 in Asia/Taipei calendar terms", () => {
    // 2026-12-15 is Tuesday; week starts Monday 2026-12-14.
    expect(resolveOpsPreset("week", "2026-12-15")).toEqual({ startYmd: "2026-12-14", endYmd: "2026-12-20" });
    expect(resolveOpsPreset("lastWeek", "2026-12-15")).toEqual({ startYmd: "2026-12-07", endYmd: "2026-12-13" });
    expect(resolveOpsPreset("lastYear", "2026-12-15")).toEqual({ startYmd: "2025-01-01", endYmd: "2025-12-31" });
    expect(resolveOpsPreset("quarter", "2026-12-15")).toEqual({ startYmd: "2026-10-01", endYmd: "2026-12-31" });
    expect(resolveOpsPreset("custom", "2026-12-15", { startYmd: "2026-12-10", endYmd: "2026-12-01" }))
      .toEqual({ startYmd: "2026-12-01", endYmd: "2026-12-10" });
  });
  it("deltaLabel never fabricates a percent on zero/unknown base", () => {
    expect(deltaLabel(100, null, "上期")).toBe("上期資料不足");
    expect(deltaLabel(100, 0, "上期")).not.toContain("%");
    expect(deltaLabel(150, 100, "上期")).toContain("+50.0%");
  });
});

describe("waterfall + per100", () => {
  it("partitions cash without double counting prepaid", () => {
    const m = metrics(
      [
        tx({ id: "1", items: [item("SERVICE", "臉部課程", 2000)], payments: [{ id: "p1", method: "CASH", amount: 2000, paidAt: "2026-12-10T02:00:00.000Z" }] }),
        tx({ id: "2", items: [item("STORED_VALUE_TOP_UP", "儲值", 6600)], payments: [{ id: "p2", method: "CARD", amount: 6600, paidAt: "2026-12-10T02:00:00.000Z" }] }),
      ],
      [expense({})],
      [cost({})],
    );
    const steps = Object.fromEntries(cashWaterfall(m).map((s) => [s.key, s.valueMinor]));
    expect(steps.gross).toBe(8600);
    expect(steps.net).toBe(8600);
    expect(steps.delta).toBe(8600 - 30000);
    const alloc = Object.fromEntries(per100Allocation(m).map((r) => [r.key, r.per100]));
    // Realized = 2000 (prepaid excluded); direct cost 500 => 25 per 100.
    expect(alloc.direct).toBeCloseTo(25);
  });
  it("unknown cost stays null, never 0", () => {
    const m = metrics([
      tx({ id: "1", items: [item("SERVICE", "臉部課程", 2000)], payments: [{ id: "p1", method: "CASH", amount: 2000, paidAt: "2026-12-10T02:00:00.000Z" }] }),
    ]);
    const alloc = per100Allocation(m);
    expect(alloc.find((r) => r.key === "direct")?.per100).toBeNull();
    expect(alloc.find((r) => r.key === "profit")?.per100).toBeNull();
  });
});

describe("expense behaviour partition", () => {
  it("each expense in exactly one bucket; totals preserved", () => {
    const rows = [
      expense({ id: "a", category: "RENT", amountMinor: 30000 }),
      expense({ id: "b", category: "PRODUCTS", amountMinor: 5000 }),
      expense({ id: "c", category: "SALARY", amountMinor: 40000 }),
      expense({ id: "d", category: "OTHER", amountMinor: 1000, locationId: "loc-other" }),
    ];
    const result = expenseByBehavior(rows, RANGE, ORG, LOC, null);
    expect(result.totalMinor).toBe(75000);
    expect(result.rows.reduce((s, r) => s + r.amountMinor, 0)).toBe(75000);
    expect(result.rows.find((r) => r.behavior === "direct")?.amountMinor).toBe(5000);
    expect(result.usedDefault).toBe(true);
  });
});

describe("item details + quadrant", () => {
  it("computes margin/hour/repeat only with proven cost+minutes", () => {
    const completed = scopedCompleted(
      [
        tx({ id: "1", customerId: "c1", items: [item("SERVICE", "臉部課程", 2000), item("PRODUCT", "精油", 500)], payments: [] }),
        tx({ id: "2", customerId: "c1", items: [item("SERVICE", "臉部課程", 2000)], payments: [] }),
        tx({ id: "3", customerId: "c2", status: "VOIDED", items: [item("SERVICE", "臉部課程", 9999)], payments: [] }),
      ],
      ORG, LOC, RANGE,
    );
    const [service] = itemDetails(completed, [cost({})], "SERVICE");
    expect(service?.quantity).toBe(2);
    expect(service?.revenueMinor).toBe(4000);
    expect(service?.costMinor).toBe(1000);
    expect(service?.marginRatio).toBeCloseTo(0.75);
    expect(service?.revenuePerHourMinor).toBe(2000);
    expect(service?.repeatCustomerRatio).toBe(1);
    expect(service?.attachRatio).toBeCloseTo(0.5);
    const [product] = itemDetails(completed, [cost({})], "PRODUCT");
    expect(product?.costMinor).toBeNull();
    expect(product?.marginRatio).toBeNull();
  });
  it("quadrant requires minimum sample and known margin", () => {
    const t = { minQuantity: 3, marginThreshold: 0.3, popularityThreshold: 5 };
    expect(classifyQuadrant({ quantity: 2, marginRatio: 0.9 }, t)).toBe("insufficient");
    expect(classifyQuadrant({ quantity: 9, marginRatio: null }, t)).toBe("insufficient");
    expect(classifyQuadrant({ quantity: 9, marginRatio: 0.5 }, t)).toBe("star");
    expect(classifyQuadrant({ quantity: 4, marginRatio: 0.5 }, t)).toBe("potential");
    expect(classifyQuadrant({ quantity: 9, marginRatio: 0.1 }, t)).toBe("popular");
    expect(classifyQuadrant({ quantity: 4, marginRatio: 0.1 }, t)).toBe("improve");
  });
});

describe("member stats", () => {
  it("new/returning/conversion/care from loaded history only", () => {
    const pay = (amount: number) => [{ id: `p${amount}-${Math.random()}`, method: "CASH" as const, amount, paidAt: "2026-01-01T00:00:00.000Z" }];
    const all = [
      tx({ id: "old1", customerId: "old", completedAt: "2026-08-01T02:00:00.000Z", items: [], payments: pay(1000) }),
      tx({ id: "old2", customerId: "old", completedAt: "2026-09-01T02:00:00.000Z", items: [], payments: pay(1000) }),
      tx({ id: "new1", customerId: "new", completedAt: "2026-12-05T02:00:00.000Z", items: [], payments: pay(2000) }),
      tx({ id: "new2", customerId: "new", completedAt: "2026-12-20T02:00:00.000Z", items: [], payments: pay(2000) }),
    ];
    const stats = memberStats({
      allTransactions: all, organizationId: ORG, locationId: LOC,
      range: RANGE, todayYmd: "2026-12-31",
      collectedOf: (row) => row.payments.reduce((s, p) => s + p.amount, 0),
    });
    expect(stats.activeCustomers).toBe(1);
    expect(stats.newCustomers).toBe(1);
    expect(stats.careList.map((r) => r.customerId)).toContain("old");
    // 30-day window for the Dec 5 new customer has not fully elapsed by Dec 31? Dec5+30=Jan4 > Dec31 => base 0.
    expect(stats.conversion[0]?.ratio).toBeNull();
  });
});

describe("forecast + target profit", () => {
  it("projects month end and required pace; unknown stays null", () => {
    const fc = forecast({
      monthToDateMinor: 150000, elapsedDays: 15, totalDays: 31,
      targetMinor: 400000, averageTicketMinor: 2000, remainingCapacityTx: null,
    });
    expect(fc.dailyPaceMinor).toBe(10000);
    expect(fc.projectedMonthEndMinor).toBe(150000 + 10000 * 16);
    expect(fc.remainingToTargetMinor).toBe(250000);
    expect(fc.requiredTxPerDay).toBe(Math.ceil(250000 / 16 / 2000));
    expect(fc.capacityNote).toContain("資料不足");
    const unknown = forecast({
      monthToDateMinor: null, elapsedDays: 15, totalDays: 31,
      targetMinor: null, averageTicketMinor: null, remainingCapacityTx: null,
    });
    expect(unknown.projectedMonthEndMinor).toBeNull();
    expect(unknown.scenarios.every((s) => s.projectedMinor === null)).toBe(true);
  });
  it("target profit revenue formula", () => {
    expect(targetProfitRevenue({ fixedCostMinor: 100000, variableCostRatio: 0.5, targetProfitMinor: 50000 })
      .requiredRevenueMinor).toBe(300000);
    expect(targetProfitRevenue({ fixedCostMinor: null, variableCostRatio: 0.5, targetProfitMinor: 0 })
      .requiredRevenueMinor).toBeNull();
  });
});

describe("diagnosis + completeness", () => {
  it("small samples do not trigger misleading alerts", () => {
    const m = metrics([
      tx({ id: "1", items: [item("SERVICE", "臉部課程", 2000)], payments: [{ id: "p1", method: "CASH", amount: 2000, paidAt: "2026-12-10T02:00:00.000Z" }] }),
    ], [expense({ amountMinor: 99999 })]);
    const rows = diagnose({ metrics: m, previous: null, serviceItems: [], productItems: [], members: null });
    expect(rows.find((r) => r.id === "expense-ratio")).toBeUndefined();
  });
  it("completeness marks missing sources, not complete", () => {
    const m = metrics([]);
    const { rows, completeRatio } = completenessRows({
      metrics: m,
      refundAvailability: "unavailable",
      expenseAvailability: "ready",
      storedValueAvailability: "ready",
      analyticsAvailability: null,
      settingsAvailability: null,
      truncated: true,
      generatedAt: null,
    });
    expect(rows.find((r) => r.key === "refund")?.status).toBe("missing");
    expect(completeRatio).toBeLessThan(1);
  });
});

describe("decision validation (fail-closed contract)", () => {
  it("rejects bad category/status/date/metric", () => {
    expect(() => parseSaveDecisionInput({ category: "亂填", title: "x" })).toThrow();
    expect(() => parseSaveDecisionInput({ category: "財務", title: "" })).toThrow();
    expect(() => parseSaveDecisionInput({ category: "財務", title: "x", status: "亂" })).toThrow();
    expect(() => parseSaveDecisionInput({ category: "財務", title: "x", dueYmd: "2026/01/01" })).toThrow();
    expect(() => parseSaveDecisionInput({ category: "財務", title: "x", metricKey: "nope" })).toThrow();
    const ok = parseSaveDecisionInput({ category: "財務", title: "降退款", metricKey: "refundRate", baselineMinor: 600 });
    expect(ok.status).toBe("待辦");
    expect(ok.baselineMinor).toBe(600);
  });
  it("missing table detection + unavailable payload carries SQL file", () => {
    expect(isOpsDecisionsMissingTableError({ code: "PGRST205", message: "x" })).toBe(true);
    expect(isOpsDecisionsMissingTableError({ code: "42501", message: "denied" })).toBe(false);
    const payload = unavailableDecisions();
    expect(payload.availability).toBe("unavailable");
    expect(payload.needsSql).toBe(true);
    expect(payload.sqlFile).toContain("決策追蹤");
    expect(payload.decisions).toEqual([]);
  });
});

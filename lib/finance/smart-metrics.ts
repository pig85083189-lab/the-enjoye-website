/**
 * Finance Smart Center — pure calculations (no I/O, no fake data).
 *
 * Basis (contract 2026-12-15, audits data/ui/settings):
 * - Gross external collected = COMPLETED transactions, external tenders only
 *   (CASH/CARD/TRANSFER/OTHER). Stored-value / package redemption is NOT cash.
 * - Refunds deduct in the refund period; VOIDED originals deduct 0 again
 *   (already excluded from gross) — enforced upstream in refund.ts and
 *   re-checked here via `deductedMinor`.
 * - Net receipts = gross − refund deducted.
 * - Prepaid increase = package sales + stored-value top-up (liability, not
 *   earned revenue).
 * - Realized revenue = service + product + other collected
 *   + package redemption value + stored-value redemption value.
 *   Package/stored-value prepaid sales are excluded (counted when redeemed),
 *   so prepaid sale and redemption are never double-counted as revenue.
 *   Bag/ticket collected stays inside product/other (memo only).
 * - Cash inflow = net receipts; cash outflow = expenses paid (expense_date);
 *   operating cash delta = inflow − outflow. This is NOT profit.
 * - Gross / operating profit are only produced when cost versions cover
 *   every sold service/product/custom item in the period; otherwise the
 *   value is `null` with an explicit 資料不足 reason — never NT$0.
 * - Any unavailable segment (refund / expense / stored-value / analytics /
 *   settings) makes dependent metrics `null`, never zero-as-complete.
 * Amounts are integer minor units (TWD NT$1 = 1). Dates are Asia/Taipei YMD.
 */
import {
  EXTERNAL_PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  type PaymentMethod,
  type Transaction,
} from "@/lib/commerce/domain";
import {
  EXPENSE_CATEGORY_LABEL,
  EXPENSE_PAYMENT_METHOD_LABEL,
  type Expense,
  type ExpenseCategory,
  type FinanceDateRange,
  type FinanceIncomeKind,
} from "./domain";
import {
  filterCompletedInScope,
  presentFinanceTransaction,
  shareOf,
  sumFinanceTotals,
  type FinanceTotals,
} from "./derived";
import {
  addDaysYmd,
  eachYmd,
  isYmdInRange,
  monthRangeContaining,
  parseYmd,
  taipeiYmdFromInstant,
  weekRangeContaining,
  ymdFromParts,
} from "./period";
import { filterRefundsInRange, type FinanceRefundEvent } from "./refund";

export type SmartAvailability = "ready" | "unavailable";

/** A metric that may be honestly unknown. `null` value = 資料不足. */
export type SmartMetric = {
  valueMinor: number | null;
  /** Why it is unknown, or a basis note when known. */
  note?: string;
};

export const INSUFFICIENT = "資料不足";

function metric(valueMinor: number | null, note?: string): SmartMetric {
  return note ? { valueMinor, note } : { valueMinor };
}

/* ------------------------------------------------------------------ */
/* Analytics / settings payload shapes (contract routes)               */
/* ------------------------------------------------------------------ */

export type SmartSection<T> = {
  availability: SmartAvailability;
  message?: string;
  /** "organization" when the section cannot be split by location. */
  scope?: "location" | "organization";
  data?: T;
};

export type SmartAppointmentsAnalytics = {
  total?: number;
  completed?: number;
  cancelled?: number;
  noShow?: number;
  pendingApproval?: number;
  bookedMinutes?: number;
  byStatus?: Array<{ status: string; count: number }>;
  byStaff?: Array<{ staffId: string; staffName?: string; count: number; minutes?: number }>;
};

export type SmartTreatmentsAnalytics = {
  completed?: number;
  voided?: number;
  byService?: Array<{ name: string; count: number }>;
  byStaff?: Array<{ staffId: string; staffName?: string; count: number }>;
};

export type SmartLiabilitiesAnalytics = {
  storedValueBalanceMinor?: number | null;
  storedValueUnassignedMinor?: number | null;
  packageRemainingSessions?: number | null;
  packageRemainingValueMinor?: number | null;
  ticketOutstanding?: number | null;
  pointsBalance?: number | null;
  note?: string;
};

/**
 * Package remaining value: per-session price is unproven, so a positive
 * remaining count has no known value (`null` => 資料不足). But a remaining
 * count the source successfully read as exactly 0 is worth exactly NT$0 —
 * that is known, not missing. Unknown sessions (null/undefined/non-finite)
 * keep the server value if any, otherwise stay 資料不足; never fake a 0.
 */
export function derivePackageRemainingValueMinor(
  packageRemainingSessions: number | null | undefined,
  serverValueMinor: number | null | undefined,
): number | null {
  if (packageRemainingSessions === 0) return 0;
  return typeof serverValueMinor === "number" && Number.isFinite(serverValueMinor)
    ? serverValueMinor
    : null;
}

export type SmartActivitiesAnalytics = {
  qualificationsIssued?: number;
  qualificationsDrawn?: number;
  qualificationsPending?: number;
  ticketsIssued?: number;
  ticketsRedeemed?: number;
  ticketDiscountMinor?: number;
  byActivity?: Array<{
    name: string;
    issued?: number;
    drawn?: number;
    redeemed?: number;
    discountMinor?: number;
  }>;
};

export type SmartMembersAnalytics = {
  totalCustomers?: number;
  newCustomers?: number;
  repeatCustomers?: number;
  dormantCustomers?: number;
  vipCustomers?: number;
  bySource?: Array<{ source: string; count: number }>;
  topCustomers?: Array<{
    customerId: string;
    customerName?: string;
    collectedMinor: number;
    transactionCount: number;
  }>;
};

export type SmartReconciliationAnalytics = {
  checks?: Array<{
    label: string;
    ok: boolean | null;
    expectedMinor?: number | null;
    actualMinor?: number | null;
    note?: string;
  }>;
};

export type SmartAnalyticsPayload = {
  availability: SmartAvailability;
  message?: string;
  generatedAt?: string;
  appointments: SmartSection<SmartAppointmentsAnalytics>;
  treatments: SmartSection<SmartTreatmentsAnalytics>;
  liabilities: SmartSection<SmartLiabilitiesAnalytics>;
  activities: SmartSection<SmartActivitiesAnalytics>;
  members: SmartSection<SmartMembersAnalytics>;
  reconciliation: SmartSection<SmartReconciliationAnalytics>;
  truncation?: { truncated: boolean; message?: string };
};

export function unavailableAnalytics(message: string): SmartAnalyticsPayload {
  const section = <T,>(): SmartSection<T> => ({ availability: "unavailable", message });
  return {
    availability: "unavailable",
    message,
    appointments: section(),
    treatments: section(),
    liabilities: section(),
    activities: section(),
    members: section(),
    reconciliation: section(),
  };
}

export type SmartFinanceSettings = {
  cardFeeBps: number | null;
  targetBasis: "NET_RECEIPTS" | "GROSS_RECEIPTS";
  monthCloseLockDay: number | null;
  recurringAutoPost: boolean;
  currency?: string;
  timezone?: string;
  settings?: Record<string, unknown>;
  rowVersion?: number | null;
  source?: "location" | "organization" | "default";
};

export type SmartTarget = {
  id?: string;
  periodMonth: string; // YYYY-MM-01
  metric: string;
  targetAmountMinor: number | null;
  targetCount: number | null;
  stretchAmountMinor?: number | null;
  note?: string;
  rowVersion?: number;
};

export type SmartBudget = {
  id?: string;
  periodMonth: string;
  categoryId: string | null;
  systemCode: string | null;
  budgetAmountMinor: number;
  warnThresholdBps: number;
  rowVersion?: number;
};

export type SmartRecurringExpense = {
  id: string;
  name: string;
  vendor?: string;
  note?: string;
  categoryId: string | null;
  systemCode: string;
  amountMinor: number;
  amountIsEstimate: boolean;
  paymentMethod: string | null;
  frequency: "MONTHLY" | "QUARTERLY" | "YEARLY";
  dayOfMonth: number;
  startPeriodMonth: string;
  endPeriodMonth: string | null;
  isActive: boolean;
  /** Period months (YYYY-MM-01) already posted or skipped. */
  postedPeriodMonths?: string[];
  rowVersion?: number;
};

export type SmartCostVersion = {
  id?: string;
  subjectType: "PRODUCT" | "SERVICE" | "PACKAGE" | "CUSTOM";
  subjectId: string | null;
  subjectAppId: string | null;
  nameSnapshot: string;
  unitCostMinor: number;
  consumablesMinor: number;
  laborMinutes?: number | null;
  commissionBps?: number | null;
  unitsPerPackage?: number | null;
  effectiveFrom: string; // YMD
  effectiveTo: string | null; // YMD, exclusive
  version?: number;
};

export type SmartExpenseCategorySetting = {
  id: string;
  code: string;
  name: string;
  systemCode: string | null;
  parentId: string | null;
  sortOrder: number;
  isSystem: boolean;
  isActive: boolean;
  /** fixed | variable | direct when the store has tagged it; else null. */
  costBehavior?: "fixed" | "variable" | "direct" | null;
  rowVersion?: number;
};

export type SmartMonthlyClose = {
  id?: string;
  periodMonth: string;
  status: "OPEN" | "CLOSED";
  currentRevision: number;
  closedAt?: string | null;
  reopenReason?: string | null;
  rowVersion?: number;
};

export type SmartMonthlySnapshot = {
  id?: string;
  periodMonth: string;
  revision: number;
  basisVersion?: string;
  netReceiptsMinor: number | null;
  grossReceiptsMinor: number | null;
  refundDeductedMinor: number | null;
  expenseTotalMinor: number | null;
  operatingProfitMinor: number | null;
  createdAt?: string;
};

export type SmartSettingsPayload = {
  availability: SmartAvailability;
  message?: string;
  /** True when finance_* tables are missing and SQL must be run first. */
  needsSql?: boolean;
  settings: SmartFinanceSettings | null;
  targets: SmartTarget[];
  budgets: SmartBudget[];
  recurring: SmartRecurringExpense[];
  categories: SmartExpenseCategorySetting[];
  costs: SmartCostVersion[];
  closes: SmartMonthlyClose[];
  snapshots: SmartMonthlySnapshot[];
};

export function unavailableSettings(
  message: string,
  needsSql = false,
): SmartSettingsPayload {
  return {
    availability: "unavailable",
    message,
    needsSql,
    settings: null,
    targets: [],
    budgets: [],
    recurring: [],
    categories: [],
    costs: [],
    closes: [],
    snapshots: [],
  };
}

export type SmartSettingsAction =
  | "list"
  | "saveTarget"
  | "saveBudget"
  | "saveRecurring"
  | "postRecurring"
  | "skipRecurring"
  | "saveCost"
  | "saveCategory"
  | "saveSettings"
  | "closeMonth"
  | "reopenMonth";

/* ------------------------------------------------------------------ */
/* Period presets                                                      */
/* ------------------------------------------------------------------ */

export type SmartPeriodPreset =
  | "today"
  | "yesterday"
  | "week"
  | "month"
  | "prevMonth"
  | "quarter"
  | "year"
  | "custom";

export const SMART_PERIOD_PRESETS: Array<{ id: SmartPeriodPreset; label: string }> = [
  { id: "today", label: "今天" },
  { id: "yesterday", label: "昨天" },
  { id: "week", label: "本週" },
  { id: "month", label: "本月" },
  { id: "prevMonth", label: "上月" },
  { id: "quarter", label: "本季" },
  { id: "year", label: "今年" },
  { id: "custom", label: "自訂" },
];

export function resolveSmartPreset(
  preset: SmartPeriodPreset,
  todayYmd: string,
  custom?: FinanceDateRange,
): FinanceDateRange {
  const { y, m } = parseYmd(todayYmd);
  switch (preset) {
    case "today":
      return { startYmd: todayYmd, endYmd: todayYmd };
    case "yesterday": {
      const ymd = addDaysYmd(todayYmd, -1);
      return { startYmd: ymd, endYmd: ymd };
    }
    case "week":
      return weekRangeContaining(todayYmd);
    case "month":
      return monthRangeContaining(todayYmd);
    case "prevMonth": {
      const prev = m === 1 ? ymdFromParts(y - 1, 12, 1) : ymdFromParts(y, m - 1, 1);
      return monthRangeContaining(prev);
    }
    case "quarter": {
      const startMonth = Math.floor((m - 1) / 3) * 3 + 1;
      const start = ymdFromParts(y, startMonth, 1);
      const endMonth = startMonth + 2;
      return { startYmd: start, endYmd: monthRangeContaining(ymdFromParts(y, endMonth, 1)).endYmd };
    }
    case "year":
      return { startYmd: ymdFromParts(y, 1, 1), endYmd: ymdFromParts(y, 12, 31) };
    case "custom":
      if (!custom) return monthRangeContaining(todayYmd);
      return custom.startYmd <= custom.endYmd
        ? custom
        : { startYmd: custom.endYmd, endYmd: custom.startYmd };
  }
}

/** Equal-length period immediately before `range` (fixes custom N-vs-1). */
export function previousEqualRange(range: FinanceDateRange): FinanceDateRange {
  const days = eachYmd(range).length;
  return {
    startYmd: addDaysYmd(range.startYmd, -days),
    endYmd: addDaysYmd(range.startYmd, -1),
  };
}

/** Same calendar range one year earlier (Feb 29 clamps to Feb 28). */
export function yearAgoRange(range: FinanceDateRange): FinanceDateRange {
  const shift = (ymd: string) => {
    const { y, m, d } = parseYmd(ymd);
    const candidate = ymdFromParts(y - 1, m, Math.min(d, 28));
    if (d <= 28) return candidate;
    // Keep month-end alignment for 29/30/31 when possible.
    const monthEnd = monthRangeContaining(ymdFromParts(y - 1, m, 1)).endYmd;
    return d >= parseYmd(monthRangeContaining(ymd).endYmd).d
      ? monthEnd
      : ymdFromParts(y - 1, m, Math.min(d, parseYmd(monthEnd).d));
  };
  return { startYmd: shift(range.startYmd), endYmd: shift(range.endYmd) };
}

export type SmartComparison = {
  currentMinor: number | null;
  previousMinor: number | null;
  deltaMinor: number | null;
  /** null when previous is 0/unknown — never a fabricated +100%. */
  percent: number | null;
  label: string;
};

export function compareSmart(
  current: number | null,
  previous: number | null,
): SmartComparison {
  if (current === null || previous === null) {
    return {
      currentMinor: current,
      previousMinor: previous,
      deltaMinor: null,
      percent: null,
      label: INSUFFICIENT,
    };
  }
  const delta = current - previous;
  if (previous === 0) {
    return {
      currentMinor: current,
      previousMinor: previous,
      deltaMinor: delta,
      percent: null,
      label: current === 0 ? "持平" : "上期為 0，無比較基準",
    };
  }
  const percent = Math.round((delta / Math.abs(previous)) * 1000) / 10;
  return {
    currentMinor: current,
    previousMinor: previous,
    deltaMinor: delta,
    percent,
    label: `${percent > 0 ? "+" : ""}${Number.isInteger(percent) ? percent : percent.toFixed(1)}%`,
  };
}

/* ------------------------------------------------------------------ */
/* Core period metrics                                                 */
/* ------------------------------------------------------------------ */

export type SmartPaymentSlice = {
  method: PaymentMethod;
  label: string;
  amountMinor: number;
  share: number;
  /** External tenders are cash in; STORED_VALUE/PACKAGE are redemption. */
  external: boolean;
};

export type SmartSourceSlice = {
  key: "SERVICE" | "PRODUCT" | "OTHER" | "PACKAGE_SALE" | "STORED_VALUE";
  label: string;
  amountMinor: number;
  share: number;
  prepaid: boolean;
};

export type SmartDailyRow = {
  ymd: string;
  grossMinor: number;
  refundMinor: number | null;
  netMinor: number | null;
  expenseMinor: number | null;
  cashDeltaMinor: number | null;
  transactionCount: number;
};

export type SmartItemRank = {
  key: string;
  name: string;
  type: string;
  quantity: number;
  lineTotalMinor: number;
  discountMinor: number;
  transactionCount: number;
};

export type SmartStaffRank = {
  staffId: string;
  staffName: string;
  transactionCount: number;
  collectedMinor: number;
  serviceValueMinor: number;
};

export type SmartCustomerRank = {
  customerId: string;
  customerName: string;
  transactionCount: number;
  collectedMinor: number;
  lastYmd: string;
};

export type SmartInsight = {
  id: string;
  level: "info" | "warn" | "alert";
  title: string;
  detail: string;
};

export type SmartReconciliationCheck = {
  label: string;
  ok: boolean | null;
  expectedMinor: number | null;
  actualMinor: number | null;
  diffMinor: number | null;
  note?: string;
};

export type SmartMetricsInput = {
  transactions: Transaction[];
  expenses: Expense[];
  refunds: FinanceRefundEvent[];
  organizationId: string;
  locationId: string;
  range: FinanceDateRange;
  refundAvailability: SmartAvailability;
  expenseAvailability: SmartAvailability;
  storedValueAvailability: SmartAvailability;
  /** Checkout staff filter; only applies where staff is known. */
  staffId?: string | null;
  staffNameById?: Record<string, string>;
  customerNameById?: Record<string, string>;
  costs?: SmartCostVersion[] | null;
  cardFeeBps?: number | null;
  truncated?: boolean;
};

export type SmartMetrics = {
  range: FinanceDateRange;
  totals: FinanceTotals;
  transactionCount: number;
  voidedCount: number;
  customerCount: number;
  gross: SmartMetric;
  refund: SmartMetric;
  net: SmartMetric;
  prepaidIncrease: SmartMetric;
  realized: SmartMetric;
  realizedAfterRefund: SmartMetric;
  discountMinor: number;
  expense: SmartMetric;
  cashInflow: SmartMetric;
  cashOutflow: SmartMetric;
  cashDelta: SmartMetric;
  cardFeeEstimate: SmartMetric;
  averageTicket: SmartMetric;
  refundRate: number | null;
  expenseRatio: number | null;
  paymentMix: SmartPaymentSlice[];
  sourceMix: SmartSourceSlice[];
  expenseByCategory: Array<{
    category: ExpenseCategory;
    label: string;
    amountMinor: number;
    share: number;
    count: number;
  }>;
  expenseByPayment: Array<{ method: string; label: string; amountMinor: number; count: number }>;
  daily: SmartDailyRow[];
  itemRanks: SmartItemRank[];
  serviceRanks: SmartItemRank[];
  productRanks: SmartItemRank[];
  staffRanks: SmartStaffRank[];
  customerRanks: SmartCustomerRank[];
  cost: SmartCostResult;
  grossProfit: SmartMetric;
  operatingProfit: SmartMetric;
  insights: SmartInsight[];
  reconciliation: SmartReconciliationCheck[];
  warnings: string[];
};

function scopedTransactions(input: SmartMetricsInput, range: FinanceDateRange) {
  return input.transactions.filter((row) => {
    if (row.organizationId !== input.organizationId) return false;
    if (row.locationId !== input.locationId) return false;
    if (input.staffId && row.createdByStaffId !== input.staffId) return false;
    return isYmdInRange(taipeiYmdFromInstant(row.completedAt), range);
  });
}

export function computeSmartMetrics(input: SmartMetricsInput): SmartMetrics {
  const warnings: string[] = [];
  if (input.truncated) warnings.push("資料已達載入上限，合計可能不完整（截斷）。");
  if (input.storedValueAvailability === "unavailable") {
    warnings.push("儲值入帳讀取失敗，實收可能少計，不可視為完整淨實收。");
  }
  const inRange = scopedTransactions(input, input.range);
  const completed = inRange.filter((row) => row.status === "COMPLETED");
  const voidedCount = inRange.filter((row) => row.status === "VOIDED").length;

  // Reuse the canonical derivation so smart UI never forks the basis.
  const scoped = filterCompletedInScope({
    transactions: input.staffId
      ? input.transactions.filter((row) => row.createdByStaffId === input.staffId)
      : input.transactions,
    expenses: input.expenses,
    organizationId: input.organizationId,
    locationId: input.locationId,
    range: input.range,
  });
  const refundsInRange =
    input.refundAvailability === "ready"
      ? filterRefundsInRange(input.refunds, input.range)
      : [];
  const totals = sumFinanceTotals(scoped.metrics, scoped.expenses, refundsInRange);

  const refundReady = input.refundAvailability === "ready";
  const expenseReady = input.expenseAvailability === "ready";
  const gross = metric(totals.collectedRevenueMinor);
  const refund = refundReady
    ? metric(totals.refundMinor)
    : metric(null, "退款資料尚未啟用/讀取失敗，不是 NT$0");
  const net = refundReady
    ? metric(totals.netCollectedMinor)
    : metric(null, "退款未知，算不出淨實收（上方為未扣退款收款）");
  const prepaidIncrease = metric(
    totals.packageSalesMinor + totals.storedValueTopUpMinor,
    "套票銷售＋儲值入帳，屬預收負債，未認列收入",
  );
  const realizedValue =
    totals.serviceCollectedMinor +
    totals.productSalesMinor +
    totals.otherCollectedMinor +
    totals.packageRedemptionValueMinor +
    totals.storedValueRedemptionMinor;
  const realized = metric(
    realizedValue,
    "服務＋產品＋其他收款＋套票抵用價值＋儲值抵用；不含套票/儲值預收銷售",
  );
  const realizedAfterRefund = refundReady
    ? metric(realizedValue - totals.refundMinor, "已實現收入 − 本期退款扣減")
    : metric(null, "退款未知，算不出扣退款後已實現收入");
  const expense = expenseReady
    ? metric(totals.expenseMinor)
    : metric(null, "支出資料讀取失敗，不是 NT$0");
  const cashInflow = net.valueMinor === null ? metric(null, net.note) : metric(net.valueMinor, "淨實收");
  const cashOutflow = expense.valueMinor === null ? metric(null, expense.note) : metric(expense.valueMinor, "本期支出（expense_date）");
  const cashDelta =
    net.valueMinor !== null && expense.valueMinor !== null
      ? metric(net.valueMinor - expense.valueMinor, "淨實收 − 支出；現金觀點，非淨利")
      : metric(null, "淨實收或支出未知，算不出營運現金差額");

  const discountMinor = completed.reduce(
    (sum, tx) => sum + tx.items.reduce((s, item) => s + Math.max(0, item.discountAmount), 0),
    0,
  );

  // Payment mix from raw payments (external = cash, others = redemption).
  const payTotals = new Map<PaymentMethod, number>();
  for (const tx of completed) {
    for (const payment of tx.payments) {
      payTotals.set(payment.method, (payTotals.get(payment.method) ?? 0) + payment.amount);
    }
  }
  const externalTotal = EXTERNAL_PAYMENT_METHODS.reduce(
    (sum, method) => sum + (payTotals.get(method) ?? 0),
    0,
  );
  const paymentMix: SmartPaymentSlice[] = [...payTotals.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([method, amountMinor]) => ({
      method,
      label: PAYMENT_METHOD_LABEL[method],
      amountMinor,
      share: shareOf(amountMinor, externalTotal),
      external: EXTERNAL_PAYMENT_METHODS.includes(method),
    }))
    .sort((a, b) => b.amountMinor - a.amountMinor);

  const sourceRows: Array<Omit<SmartSourceSlice, "share">> = [
    { key: "SERVICE", label: "服務", amountMinor: totals.serviceCollectedMinor, prepaid: false },
    { key: "PRODUCT", label: "產品", amountMinor: totals.productSalesMinor, prepaid: false },
    { key: "OTHER", label: "其他", amountMinor: totals.otherCollectedMinor, prepaid: false },
    { key: "PACKAGE_SALE", label: "套票銷售（預收）", amountMinor: totals.packageSalesMinor, prepaid: true },
    { key: "STORED_VALUE", label: "儲值入帳（預收）", amountMinor: totals.storedValueTopUpMinor, prepaid: true },
  ];
  const sourceMix: SmartSourceSlice[] = sourceRows.map((row) => ({
    ...row,
    share: shareOf(row.amountMinor, totals.collectedRevenueMinor),
  }));

  const catMap = new Map<ExpenseCategory, { amountMinor: number; count: number }>();
  const expPayMap = new Map<string, { amountMinor: number; count: number }>();
  for (const row of scoped.expenses) {
    const cat = catMap.get(row.category) ?? { amountMinor: 0, count: 0 };
    cat.amountMinor += row.amountMinor;
    cat.count += 1;
    catMap.set(row.category, cat);
    const method = row.paymentMethod ?? "UNKNOWN";
    const pay = expPayMap.get(method) ?? { amountMinor: 0, count: 0 };
    pay.amountMinor += row.amountMinor;
    pay.count += 1;
    expPayMap.set(method, pay);
  }
  const expenseByCategory = [...catMap.entries()]
    .map(([category, v]) => ({
      category,
      label: EXPENSE_CATEGORY_LABEL[category],
      amountMinor: v.amountMinor,
      share: shareOf(v.amountMinor, totals.expenseMinor),
      count: v.count,
    }))
    .sort((a, b) => b.amountMinor - a.amountMinor);
  const expenseByPayment = [...expPayMap.entries()]
    .map(([method, v]) => ({
      method,
      label:
        method === "UNKNOWN"
          ? "未設定"
          : EXPENSE_PAYMENT_METHOD_LABEL[method as keyof typeof EXPENSE_PAYMENT_METHOD_LABEL] ?? method,
      amountMinor: v.amountMinor,
      count: v.count,
    }))
    .sort((a, b) => b.amountMinor - a.amountMinor);

  // Daily ledger (refund/expense unknown stays null per day, never 0-filled
  // as if complete).
  const dailyMap = new Map<string, SmartDailyRow>();
  for (const ymd of eachYmd(input.range)) {
    dailyMap.set(ymd, {
      ymd,
      grossMinor: 0,
      refundMinor: refundReady ? 0 : null,
      netMinor: null,
      expenseMinor: expenseReady ? 0 : null,
      cashDeltaMinor: null,
      transactionCount: 0,
    });
  }
  for (const row of scoped.metrics) {
    const day = dailyMap.get(row.completedYmd);
    if (!day) continue;
    day.grossMinor += row.collectedMinor;
    day.transactionCount += 1;
  }
  for (const row of refundsInRange) {
    const day = dailyMap.get(row.refundYmd);
    if (day && day.refundMinor !== null) day.refundMinor += row.deductedMinor;
  }
  for (const row of scoped.expenses) {
    const day = dailyMap.get(row.expenseDate);
    if (day && day.expenseMinor !== null) day.expenseMinor += row.amountMinor;
  }
  const daily = [...dailyMap.values()].map((day) => {
    const netMinor = day.refundMinor === null ? null : day.grossMinor - day.refundMinor;
    return {
      ...day,
      netMinor,
      cashDeltaMinor:
        netMinor !== null && day.expenseMinor !== null ? netMinor - day.expenseMinor : null,
    };
  });

  // Rankings.
  const itemMap = new Map<string, SmartItemRank & { txIds: Set<string> }>();
  for (const tx of completed) {
    for (const item of tx.items) {
      const key = `${item.type}:${item.referenceId ?? item.nameSnapshot}`;
      const row =
        itemMap.get(key) ??
        {
          key,
          name: item.nameSnapshot,
          type: item.type,
          quantity: 0,
          lineTotalMinor: 0,
          discountMinor: 0,
          transactionCount: 0,
          txIds: new Set<string>(),
        };
      row.quantity += item.quantity;
      row.lineTotalMinor += item.lineTotal;
      row.discountMinor += Math.max(0, item.discountAmount);
      row.txIds.add(tx.id);
      itemMap.set(key, row);
    }
  }
  const itemRanks = [...itemMap.values()]
    .map(({ txIds, ...row }) => ({ ...row, transactionCount: txIds.size }))
    .sort((a, b) => b.lineTotalMinor - a.lineTotalMinor);
  const serviceRanks = itemRanks.filter((row) => row.type === "SERVICE");
  const productRanks = itemRanks.filter((row) => row.type === "PRODUCT");

  const staffMap = new Map<string, SmartStaffRank>();
  const customerMap = new Map<string, SmartCustomerRank>();
  for (const tx of completed) {
    const m = presentFinanceTransaction(tx);
    const staffId = tx.createdByStaffId || "unknown";
    const staff =
      staffMap.get(staffId) ??
      {
        staffId,
        staffName: input.staffNameById?.[staffId] ?? (staffId === "unknown" ? "未知經手人" : staffId),
        transactionCount: 0,
        collectedMinor: 0,
        serviceValueMinor: 0,
      };
    staff.transactionCount += 1;
    staff.collectedMinor += m.collectedMinor;
    staff.serviceValueMinor += m.serviceValueMinor;
    staffMap.set(staffId, staff);
    const ymd = taipeiYmdFromInstant(tx.completedAt);
    const cust =
      customerMap.get(tx.customerId) ??
      {
        customerId: tx.customerId,
        customerName: input.customerNameById?.[tx.customerId] ?? "客戶",
        transactionCount: 0,
        collectedMinor: 0,
        lastYmd: ymd,
      };
    cust.transactionCount += 1;
    cust.collectedMinor += m.collectedMinor;
    if (ymd > cust.lastYmd) cust.lastYmd = ymd;
    customerMap.set(tx.customerId, cust);
  }
  const staffRanks = [...staffMap.values()].sort((a, b) => b.collectedMinor - a.collectedMinor);
  const customerRanks = [...customerMap.values()].sort(
    (a, b) => b.collectedMinor - a.collectedMinor,
  );

  const cost = computeCostCoverage(completed, input.costs ?? null);
  const grossProfit =
    cost.complete && realizedAfterRefund.valueMinor !== null
      ? metric(
          realizedAfterRefund.valueMinor - (cost.cogsMinor ?? 0),
          "扣退款後已實現收入 − 已售項目直接成本（成本版本回推）",
        )
      : metric(
          null,
          !cost.complete
            ? cost.note
            : "退款未知，算不出毛利",
        );
  // Operating profit estimate excludes PRODUCTS/SUPPLIES purchases to avoid
  // double-counting COGS (consumables already inside unit cost).
  const opexExclCogsCategories = scoped.expenses
    .filter((row) => row.category !== "PRODUCTS" && row.category !== "SUPPLIES")
    .reduce((sum, row) => sum + row.amountMinor, 0);
  const operatingProfit =
    grossProfit.valueMinor !== null && expenseReady
      ? metric(
          grossProfit.valueMinor - opexExclCogsCategories,
          "毛利 − 營運支出（不含產品進貨/耗材，避免與直接成本重複）；估計值",
        )
      : metric(
          null,
          grossProfit.valueMinor === null
            ? "成本未完整覆蓋或退款未知，營運利潤資料不足；請看營運現金差額"
            : "支出未知，算不出營運利潤",
        );

  const cardFeeEstimate =
    input.cardFeeBps === null || input.cardFeeBps === undefined
      ? metric(null, "刷卡手續費率未設定，未扣減")
      : metric(
          Math.round((totals.cardCollectedMinor * input.cardFeeBps) / 10000),
          `刷卡收款 × ${(input.cardFeeBps / 100).toFixed(2)}%（估計）`,
        );

  const transactionCount = completed.length;
  const averageTicket =
    transactionCount > 0 && net.valueMinor !== null
      ? metric(Math.round(net.valueMinor / transactionCount), "淨實收 ÷ 已完成交易筆數")
      : metric(null, transactionCount === 0 ? "本期無已完成交易" : "淨實收未知");

  const insights = buildInsights({
    totals,
    refundReady,
    expenseReady,
    expenseByCategory,
    warnings,
    cost,
    voidedCount,
  });
  const reconciliation = buildReconciliation({
    totals,
    paymentMix,
    sourceMix,
    daily,
    refundReady,
    expenseReady,
    expenseByCategory,
  });

  return {
    range: input.range,
    totals,
    transactionCount,
    voidedCount,
    customerCount: customerMap.size,
    gross,
    refund,
    net,
    prepaidIncrease,
    realized,
    realizedAfterRefund,
    discountMinor,
    expense,
    cashInflow,
    cashOutflow,
    cashDelta,
    cardFeeEstimate,
    averageTicket,
    refundRate:
      refundReady && totals.collectedRevenueMinor > 0
        ? totals.refundMinor / totals.collectedRevenueMinor
        : null,
    expenseRatio:
      expenseReady && net.valueMinor !== null && net.valueMinor > 0
        ? totals.expenseMinor / net.valueMinor
        : null,
    paymentMix,
    sourceMix,
    expenseByCategory,
    expenseByPayment,
    daily,
    itemRanks,
    serviceRanks,
    productRanks,
    staffRanks,
    customerRanks,
    cost,
    grossProfit,
    operatingProfit,
    insights,
    reconciliation,
    warnings,
  };
}

/** Totals-only helper for previous / YoY ranges from loaded transactions. */
export function smartTotalsForRange(
  input: SmartMetricsInput,
  range: FinanceDateRange,
): { net: number | null; gross: number; expense: number | null; realized: number } {
  const m = computeSmartMetrics({ ...input, range });
  return {
    net: m.net.valueMinor,
    gross: m.totals.collectedRevenueMinor,
    expense: m.expense.valueMinor,
    realized: m.realized.valueMinor ?? 0,
  };
}

/* ------------------------------------------------------------------ */
/* Cost coverage / profit honesty                                      */
/* ------------------------------------------------------------------ */

export type SmartCostResult = {
  /** True only when every sold SERVICE/PRODUCT/CUSTOM item has a cost. */
  complete: boolean;
  cogsMinor: number | null;
  soldItemCount: number;
  coveredItemCount: number;
  coverageRatio: number | null;
  uncoveredNames: string[];
  note: string;
};

function costForItem(
  item: Transaction["items"][number],
  ymd: string,
  costs: SmartCostVersion[],
): SmartCostVersion | null {
  const subjectType =
    item.type === "PACKAGE_PURCHASE" ? "PACKAGE" : item.type === "STORED_VALUE_TOP_UP" ? null : item.type;
  if (!subjectType) return null;
  const candidates = costs.filter((cost) => {
    if (cost.subjectType !== subjectType) return false;
    if (cost.effectiveFrom > ymd) return false;
    if (cost.effectiveTo !== null && ymd >= cost.effectiveTo) return false;
    if (item.referenceId && (cost.subjectId === item.referenceId || cost.subjectAppId === item.referenceId)) {
      return true;
    }
    return cost.nameSnapshot === item.nameSnapshot;
  });
  candidates.sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  return candidates[0] ?? null;
}

export function computeCostCoverage(
  completed: Transaction[],
  costs: SmartCostVersion[] | null,
): SmartCostResult {
  let sold = 0;
  let covered = 0;
  let cogs = 0;
  const uncovered = new Set<string>();
  for (const tx of completed) {
    const ymd = taipeiYmdFromInstant(tx.completedAt);
    for (const item of tx.items) {
      // Prepaid sales are not COGS yet; redemption cost has no item snapshot.
      if (item.type === "PACKAGE_PURCHASE" || item.type === "STORED_VALUE_TOP_UP") continue;
      if (item.quantity <= 0) continue;
      sold += 1;
      const cost = costs ? costForItem(item, ymd, costs) : null;
      if (!cost) {
        uncovered.add(item.nameSnapshot);
        continue;
      }
      covered += 1;
      cogs += item.quantity * (cost.unitCostMinor + cost.consumablesMinor);
    }
  }
  if (sold === 0) {
    return {
      complete: false,
      cogsMinor: null,
      soldItemCount: 0,
      coveredItemCount: 0,
      coverageRatio: null,
      uncoveredNames: [],
      note: "本期無已售服務/產品項目，毛利資料不足",
    };
  }
  const complete = covered === sold;
  return {
    complete,
    cogsMinor: complete ? cogs : null,
    soldItemCount: sold,
    coveredItemCount: covered,
    coverageRatio: covered / sold,
    uncoveredNames: [...uncovered].slice(0, 10),
    note: complete
      ? "成本版本覆蓋全部已售項目（版本回推，非結帳快照）"
      : costs === null || costs.length === 0
        ? "尚未設定成本（需財務設定 SQL 與成本版本），毛利/營運利潤資料不足"
        : `成本只覆蓋 ${covered}/${sold} 個已售項目，未覆蓋：${[...uncovered].slice(0, 5).join("、")}，毛利資料不足`,
  };
}

/* ------------------------------------------------------------------ */
/* Insights + reconciliation                                           */
/* ------------------------------------------------------------------ */

export function buildInsights(input: {
  totals: FinanceTotals;
  refundReady: boolean;
  expenseReady: boolean;
  expenseByCategory: SmartMetrics["expenseByCategory"];
  warnings: string[];
  cost: SmartCostResult;
  voidedCount: number;
}): SmartInsight[] {
  const out: SmartInsight[] = [];
  const { totals } = input;
  for (const warning of input.warnings) {
    out.push({ id: `warn-${out.length}`, level: "warn", title: "資料完整性", detail: warning });
  }
  if (!input.refundReady) {
    out.push({ id: "refund-unknown", level: "alert", title: "退款未知", detail: "目前只能看未扣退款收款，不可當淨實收。" });
  } else if (totals.collectedRevenueMinor > 0) {
    const rate = totals.refundMinor / totals.collectedRevenueMinor;
    if (rate >= 0.05) {
      out.push({
        id: "refund-rate",
        level: rate >= 0.1 ? "alert" : "warn",
        title: "退款率偏高",
        detail: `本期退款占收款 ${(rate * 100).toFixed(1)}%，建議查看收入頁退款清單。`,
      });
    }
  }
  if (!input.expenseReady) {
    out.push({ id: "expense-unknown", level: "alert", title: "支出未知", detail: "支出讀取失敗，現金差額與利潤都算不出來（不是 NT$0）。" });
  } else if (input.expenseByCategory[0] && totals.expenseMinor > 0) {
    const top = input.expenseByCategory[0];
    out.push({
      id: "expense-top",
      level: top.share >= 0.5 ? "warn" : "info",
      title: "最大支出分類",
      detail: `${top.label} 占支出 ${(top.share * 100).toFixed(1)}%（${top.count} 筆）。`,
    });
  }
  const prepaid = totals.packageSalesMinor + totals.storedValueTopUpMinor;
  if (totals.collectedRevenueMinor > 0 && prepaid / totals.collectedRevenueMinor >= 0.4) {
    out.push({
      id: "prepaid-share",
      level: "info",
      title: "預收占比高",
      detail: `套票＋儲值預收占收款 ${((prepaid / totals.collectedRevenueMinor) * 100).toFixed(1)}%，屬未來服務負債，不是已實現收入。`,
    });
  }
  if (!input.cost.complete) {
    out.push({ id: "cost-incomplete", level: "info", title: "毛利資料不足", detail: input.cost.note });
  }
  if (input.voidedCount > 0) {
    out.push({
      id: "voided",
      level: "info",
      title: "作廢交易",
      detail: `本期 ${input.voidedCount} 筆作廢，已排除收款且退款不重複扣。`,
    });
  }
  if (out.length === 0) {
    out.push({ id: "ok", level: "info", title: "本期重點", detail: "退款、支出與預收占比都在一般範圍（規則式提醒，非預測）。" });
  }
  return out;
}

function check(
  label: string,
  expected: number | null,
  actual: number | null,
  note?: string,
): SmartReconciliationCheck {
  if (expected === null || actual === null) {
    return { label, ok: null, expectedMinor: expected, actualMinor: actual, diffMinor: null, note: note ?? INSUFFICIENT };
  }
  const diff = actual - expected;
  return { label, ok: diff === 0, expectedMinor: expected, actualMinor: actual, diffMinor: diff, note };
}

export function buildReconciliation(input: {
  totals: FinanceTotals;
  paymentMix: SmartPaymentSlice[];
  sourceMix: SmartSourceSlice[];
  daily: SmartDailyRow[];
  refundReady: boolean;
  expenseReady: boolean;
  expenseByCategory: SmartMetrics["expenseByCategory"];
}): SmartReconciliationCheck[] {
  const { totals } = input;
  const externalPayments = input.paymentMix
    .filter((row) => row.external)
    .reduce((sum, row) => sum + row.amountMinor, 0);
  const sourceSum = input.sourceMix.reduce((sum, row) => sum + row.amountMinor, 0);
  const dailyGross = input.daily.reduce((sum, row) => sum + row.grossMinor, 0);
  const dailyNet = input.refundReady
    ? input.daily.reduce((sum, row) => sum + (row.netMinor ?? 0), 0)
    : null;
  const categorySum = input.expenseReady
    ? input.expenseByCategory.reduce((sum, row) => sum + row.amountMinor, 0)
    : null;
  return [
    check("付款方式外部收款 = 毛收款", totals.collectedRevenueMinor, externalPayments),
    check("收入來源分攤 = 毛收款", totals.collectedRevenueMinor, sourceSum),
    check("逐日毛收款 = 期間毛收款", totals.collectedRevenueMinor, dailyGross),
    check(
      "毛收款 − 退款 = 淨實收（逐日）",
      input.refundReady ? totals.netCollectedMinor : null,
      dailyNet,
      input.refundReady ? undefined : "退款未知，無法對帳",
    ),
    check(
      "支出分類加總 = 支出總額",
      input.expenseReady ? totals.expenseMinor : null,
      categorySum,
      input.expenseReady ? undefined : "支出未知，無法對帳",
    ),
  ];
}

/* ------------------------------------------------------------------ */
/* Targets / budgets / recurring / break-even                          */
/* ------------------------------------------------------------------ */

export type SmartTargetProgress = {
  target: SmartTarget;
  actualMinor: number | null;
  actualCount: number | null;
  ratio: number | null;
  remainingMinor: number | null;
  note?: string;
};

export function targetProgress(
  targets: SmartTarget[],
  periodMonth: string,
  metrics: SmartMetrics,
  basis: "NET_RECEIPTS" | "GROSS_RECEIPTS",
): SmartTargetProgress[] {
  return targets
    .filter((row) => row.periodMonth === periodMonth)
    .map((target) => {
      const t = metrics.totals;
      const byMetric: Record<string, number | null> = {
        NET_RECEIPTS: metrics.net.valueMinor,
        GROSS_RECEIPTS: t.collectedRevenueMinor,
        SERVICE_REVENUE: t.serviceCollectedMinor,
        PRODUCT_REVENUE: t.productSalesMinor,
        PACKAGE_SALE: t.packageSalesMinor,
        STORED_VALUE_TOPUP: t.storedValueTopUpMinor,
        EXPENSE_TOTAL: metrics.expense.valueMinor,
        OPERATING_PROFIT: metrics.operatingProfit.valueMinor,
      };
      if (target.metric === "TRANSACTION_COUNT" || target.metric === "NEW_CUSTOMER_COUNT") {
        const actualCount =
          target.metric === "TRANSACTION_COUNT" ? metrics.transactionCount : null;
        return {
          target,
          actualMinor: null,
          actualCount,
          ratio:
            actualCount !== null && target.targetCount
              ? actualCount / target.targetCount
              : null,
          remainingMinor: null,
          note: actualCount === null ? "新客數需 analytics 會員段，資料不足" : undefined,
        };
      }
      const actualMinor =
        target.metric === "NET_RECEIPTS" && basis === "GROSS_RECEIPTS"
          ? t.collectedRevenueMinor
          : (byMetric[target.metric] ?? null);
      return {
        target,
        actualMinor,
        actualCount: null,
        ratio:
          actualMinor !== null && target.targetAmountMinor
            ? actualMinor / target.targetAmountMinor
            : null,
        remainingMinor:
          actualMinor !== null && target.targetAmountMinor !== null
            ? target.targetAmountMinor - actualMinor
            : null,
        note: actualMinor === null ? INSUFFICIENT : undefined,
      };
    });
}

export type SmartBudgetUsage = {
  budget: SmartBudget;
  label: string;
  actualMinor: number | null;
  ratio: number | null;
  overWarn: boolean;
  overBudget: boolean;
  note?: string;
};

export function budgetUsage(
  budgets: SmartBudget[],
  periodMonth: string,
  expenses: Expense[],
  expenseReady: boolean,
  categories: SmartExpenseCategorySetting[] = [],
): SmartBudgetUsage[] {
  const monthExpenses = expenses.filter((row) => row.expenseDate.startsWith(periodMonth.slice(0, 7)));
  return budgets
    .filter((row) => row.periodMonth === periodMonth)
    .map((budget) => {
      const category = categories.find((row) => row.id === budget.categoryId);
      const label = category?.name ?? (budget.systemCode ? EXPENSE_CATEGORY_LABEL[budget.systemCode as ExpenseCategory] ?? budget.systemCode : "支出總預算");
      if (!expenseReady) {
        return { budget, label, actualMinor: null, ratio: null, overWarn: false, overBudget: false, note: "支出未知，資料不足" };
      }
      // Actuals only resolve to the system enum until expenses carry
      // category_id (audit-settings §3.2) — label that basis honestly.
      const actualMinor =
        budget.systemCode === null && budget.categoryId === null
          ? monthExpenses.reduce((sum, row) => sum + row.amountMinor, 0)
          : budget.systemCode
            ? monthExpenses
                .filter((row) => row.category === budget.systemCode)
                .reduce((sum, row) => sum + row.amountMinor, 0)
            : null;
      const ratio =
        actualMinor !== null && budget.budgetAmountMinor > 0
          ? actualMinor / budget.budgetAmountMinor
          : null;
      return {
        budget,
        label,
        actualMinor,
        ratio,
        overWarn: ratio !== null && ratio * 10000 >= budget.warnThresholdBps,
        overBudget: ratio !== null && ratio > 1,
        note:
          actualMinor === null
            ? "自訂子分類實際數需 expenses.category_id（第二期），資料不足"
            : budget.categoryId
              ? "實際數以系統分類對映計算"
              : undefined,
      };
    });
}

export type SmartRecurringDue = {
  recurring: SmartRecurringExpense;
  periodMonth: string;
  dueYmd: string;
  status: "overdue" | "due-soon" | "upcoming" | "posted";
};

function addMonths(periodMonth: string, months: number): string {
  const { y, m } = parseYmd(periodMonth);
  const total = y * 12 + (m - 1) + months;
  return ymdFromParts(Math.floor(total / 12), (total % 12) + 1, 1);
}

export function recurringDueList(
  recurring: SmartRecurringExpense[],
  todayYmd: string,
  horizonMonths = 2,
): SmartRecurringDue[] {
  const out: SmartRecurringDue[] = [];
  const currentMonth = `${todayYmd.slice(0, 7)}-01`;
  for (const row of recurring) {
    if (!row.isActive) continue;
    const step = row.frequency === "MONTHLY" ? 1 : row.frequency === "QUARTERLY" ? 3 : 12;
    // Walk periods from start (bounded) up to horizon.
    let period = row.startPeriodMonth;
    for (let guard = 0; guard < 240; guard += 1) {
      if (row.endPeriodMonth && period > row.endPeriodMonth) break;
      if (period > addMonths(currentMonth, horizonMonths)) break;
      const monthEnd = monthRangeContaining(period).endYmd;
      const dueYmd = ymdFromParts(
        parseYmd(period).y,
        parseYmd(period).m,
        Math.min(row.dayOfMonth, parseYmd(monthEnd).d),
      );
      const posted = (row.postedPeriodMonths ?? []).includes(period);
      if (period >= addMonths(currentMonth, -1) || !posted) {
        out.push({
          recurring: row,
          periodMonth: period,
          dueYmd,
          status: posted
            ? "posted"
            : dueYmd < todayYmd
              ? "overdue"
              : dueYmd <= addDaysYmd(todayYmd, 7)
                ? "due-soon"
                : "upcoming",
        });
      }
      period = addMonths(period, step);
    }
  }
  return out
    .filter((row) => row.status !== "posted" || row.periodMonth >= currentMonth)
    .sort((a, b) => a.dueYmd.localeCompare(b.dueYmd));
}

export type SmartBreakEven = {
  requiredRevenueMinor: number | null;
  requiredTransactions: number | null;
  contributionMarginRatio: number | null;
  note: string;
};

/**
 * Break-even revenue = fixed costs / (1 − variable cost ratio).
 * Variable ratio comes from COGS/realized when costs are complete, or a
 * manual assumption the user types in (labelled as assumption).
 */
export function breakEven(input: {
  fixedCostMinor: number | null;
  variableCostRatio: number | null;
  averageTicketMinor: number | null;
}): SmartBreakEven {
  if (input.fixedCostMinor === null || input.fixedCostMinor < 0) {
    return { requiredRevenueMinor: null, requiredTransactions: null, contributionMarginRatio: null, note: "固定成本資料不足" };
  }
  if (input.variableCostRatio === null || input.variableCostRatio < 0 || input.variableCostRatio >= 1) {
    return {
      requiredRevenueMinor: null,
      requiredTransactions: null,
      contributionMarginRatio: null,
      note: "變動成本率資料不足或 ≥100%，算不出損益兩平（需成本設定或手動假設）",
    };
  }
  const margin = 1 - input.variableCostRatio;
  const requiredRevenueMinor = Math.ceil(input.fixedCostMinor / margin);
  return {
    requiredRevenueMinor,
    requiredTransactions:
      input.averageTicketMinor && input.averageTicketMinor > 0
        ? Math.ceil(requiredRevenueMinor / input.averageTicketMinor)
        : null,
    contributionMarginRatio: margin,
    note: "固定成本 ÷ (1 − 變動成本率)",
  };
}

export function variableCostRatio(metrics: SmartMetrics): number | null {
  if (!metrics.cost.complete || metrics.cost.cogsMinor === null) return null;
  const realized = metrics.realized.valueMinor;
  if (!realized || realized <= 0) return null;
  return metrics.cost.cogsMinor / realized;
}

/* ------------------------------------------------------------------ */
/* Income filtering / pagination / monthly annual                      */
/* ------------------------------------------------------------------ */

export type SmartIncomeFilter = {
  query?: string;
  kind?: FinanceIncomeKind | "ALL";
  paymentMethod?: PaymentMethod | "ALL";
  staffId?: string | "ALL";
  status?: "COMPLETED" | "VOIDED" | "ALL";
  minMinor?: number | null;
  maxMinor?: number | null;
  startYmd?: string | null;
  endYmd?: string | null;
};

export type SmartIncomeRow = {
  transaction: Transaction;
  ymd: string;
  incomeKind: FinanceIncomeKind;
  collectedMinor: number;
  serviceValueMinor: number;
  packageOffsetMinor: number;
  storedValueOffsetMinor: number;
  discountMinor: number;
  paymentMethods: PaymentMethod[];
  customerName: string;
  staffName: string;
  content: string;
};

export function buildSmartIncomeRows(input: {
  transactions: Transaction[];
  organizationId: string;
  locationId: string;
  range: FinanceDateRange;
  customerNameById?: Record<string, string>;
  staffNameById?: Record<string, string>;
}): SmartIncomeRow[] {
  const rows: SmartIncomeRow[] = [];
  for (const tx of input.transactions) {
    if (tx.organizationId !== input.organizationId || tx.locationId !== input.locationId) continue;
    const ymd = taipeiYmdFromInstant(tx.completedAt);
    if (!isYmdInRange(ymd, input.range)) continue;
    const m = presentFinanceTransaction(tx);
    rows.push({
      transaction: tx,
      ymd,
      incomeKind: m.incomeKind,
      collectedMinor: m.collectedMinor,
      serviceValueMinor: m.serviceValueMinor,
      packageOffsetMinor: m.packageRedemptionValueMinor,
      storedValueOffsetMinor: m.storedValueRedemptionMinor,
      discountMinor: tx.items.reduce((s, item) => s + Math.max(0, item.discountAmount), 0),
      paymentMethods: [...new Set(tx.payments.map((p) => p.method))],
      customerName: input.customerNameById?.[tx.customerId] ?? "客戶",
      staffName: input.staffNameById?.[tx.createdByStaffId] ?? "—",
      content:
        tx.items.length === 0
          ? "一般銷售"
          : tx.items.length > 1
            ? `${tx.items[0].nameSnapshot} + ${tx.items.length - 1} 項`
            : tx.items[0].nameSnapshot,
    });
  }
  return rows.sort((a, b) => b.transaction.completedAt.localeCompare(a.transaction.completedAt));
}

export function filterSmartIncomeRows(
  rows: SmartIncomeRow[],
  filter: SmartIncomeFilter,
): SmartIncomeRow[] {
  const query = (filter.query ?? "").trim().toLowerCase();
  return rows.filter((row) => {
    if (filter.kind && filter.kind !== "ALL" && row.incomeKind !== filter.kind) return false;
    if (filter.status && filter.status !== "ALL" && row.transaction.status !== filter.status) return false;
    if (filter.staffId && filter.staffId !== "ALL" && row.transaction.createdByStaffId !== filter.staffId) return false;
    if (
      filter.paymentMethod &&
      filter.paymentMethod !== "ALL" &&
      !row.paymentMethods.includes(filter.paymentMethod)
    ) {
      return false;
    }
    if (filter.minMinor !== null && filter.minMinor !== undefined && row.collectedMinor < filter.minMinor) return false;
    if (filter.maxMinor !== null && filter.maxMinor !== undefined && row.collectedMinor > filter.maxMinor) return false;
    if (filter.startYmd && row.ymd < filter.startYmd) return false;
    if (filter.endYmd && row.ymd > filter.endYmd) return false;
    if (query) {
      const haystack = [
        row.transaction.transactionNumber,
        row.customerName,
        row.content,
        row.staffName,
        ...row.transaction.items.map((item) => item.nameSnapshot),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export function paginate<T>(rows: T[], page: number, pageSize: number): {
  pageRows: T[];
  page: number;
  pageCount: number;
  total: number;
} {
  const safeSize = Math.max(1, pageSize);
  const pageCount = Math.max(1, Math.ceil(rows.length / safeSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  return {
    pageRows: rows.slice((safePage - 1) * safeSize, safePage * safeSize),
    page: safePage,
    pageCount,
    total: rows.length,
  };
}

export type SmartMonthlyRow = {
  periodMonth: string;
  label: string;
  grossMinor: number;
  refundMinor: number | null;
  netMinor: number | null;
  expenseMinor: number | null;
  cashDeltaMinor: number | null;
  realizedMinor: number;
  transactionCount: number;
};

/** 12 monthly rows for a year, from loaded transactions (note truncation). */
export function monthlyRowsForYear(
  input: SmartMetricsInput,
  year: number,
): SmartMonthlyRow[] {
  return Array.from({ length: 12 }, (_, index) => {
    const periodMonth = ymdFromParts(year, index + 1, 1);
    const range = monthRangeContaining(periodMonth);
    const m = computeSmartMetrics({ ...input, range });
    return {
      periodMonth,
      label: `${year}年${index + 1}月`,
      grossMinor: m.totals.collectedRevenueMinor,
      refundMinor: m.refund.valueMinor,
      netMinor: m.net.valueMinor,
      expenseMinor: m.expense.valueMinor,
      cashDeltaMinor: m.cashDelta.valueMinor,
      realizedMinor: m.realized.valueMinor ?? 0,
      transactionCount: m.transactionCount,
    };
  });
}

export function formatSmartPercent(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return INSUFFICIENT;
  const pct = Math.round(ratio * 1000) / 10;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

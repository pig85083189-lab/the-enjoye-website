/**
 * 營運報表 2.0 — pure calculations (no I/O, no fake data).
 *
 * Reuses the Smart Center basis (smart-metrics.ts): this module only adds
 * report-level derivations on top of already-scoped transactions/expenses
 * and SmartMetrics. It never writes, never invents a number: anything that
 * cannot be proven from the loaded data is `null` with a 資料不足 reason.
 *
 * Anti-double-count rules enforced here:
 * - Item revenue comes from transaction line snapshots only (COMPLETED).
 * - Prepaid sales (PACKAGE_PURCHASE / STORED_VALUE_TOP_UP) are excluded
 *   from service/product revenue and from COGS.
 * - Staff amounts are checkout-handler （經手人） amounts; a transaction is
 *   attributed to exactly one handler, never split/duplicated.
 * - Expense behaviour buckets are a partition of expenses (each expense in
 *   exactly one bucket); product purchase （進貨） is never also counted as
 *   sales COGS, and salary expense is never also counted as commission cost.
 */
import type { Transaction } from "@/lib/commerce/domain";
import {
  EXPENSE_CATEGORY_LABEL,
  type Expense,
  type ExpenseCategory,
  type FinanceDateRange,
} from "./domain";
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
import type {
  SmartCostVersion,
  SmartExpenseCategorySetting,
  SmartMetrics,
} from "./smart-metrics";

/* ------------------------------------------------------------------ */
/* Period presets （今日/昨日/本週/上週/本月/上月/本季/本年/去年/自訂）   */
/* ------------------------------------------------------------------ */

export type OpsPreset =
  | "today" | "yesterday" | "week" | "lastWeek" | "month" | "lastMonth"
  | "quarter" | "year" | "lastYear" | "custom";

export const OPS_PRESETS: Array<{ id: OpsPreset; label: string }> = [
  { id: "today", label: "今日" },
  { id: "yesterday", label: "昨日" },
  { id: "week", label: "本週" },
  { id: "lastWeek", label: "上週" },
  { id: "month", label: "本月" },
  { id: "lastMonth", label: "上月" },
  { id: "quarter", label: "本季" },
  { id: "year", label: "本年" },
  { id: "lastYear", label: "去年" },
  { id: "custom", label: "自訂" },
];

export function resolveOpsPreset(
  preset: OpsPreset,
  todayYmd: string,
  custom?: FinanceDateRange,
): FinanceDateRange {
  const { y, m } = parseYmd(todayYmd);
  switch (preset) {
    case "today": return { startYmd: todayYmd, endYmd: todayYmd };
    case "yesterday": { const d = addDaysYmd(todayYmd, -1); return { startYmd: d, endYmd: d }; }
    case "week": return weekRangeContaining(todayYmd);
    case "lastWeek": return weekRangeContaining(addDaysYmd(todayYmd, -7));
    case "month": return monthRangeContaining(todayYmd);
    case "lastMonth": {
      const prev = m === 1 ? ymdFromParts(y - 1, 12, 1) : ymdFromParts(y, m - 1, 1);
      return monthRangeContaining(prev);
    }
    case "quarter": {
      const startMonth = Math.floor((m - 1) / 3) * 3 + 1;
      return {
        startYmd: ymdFromParts(y, startMonth, 1),
        endYmd: monthRangeContaining(ymdFromParts(y, startMonth + 2, 1)).endYmd,
      };
    }
    case "year": return { startYmd: ymdFromParts(y, 1, 1), endYmd: ymdFromParts(y, 12, 31) };
    case "lastYear": return { startYmd: ymdFromParts(y - 1, 1, 1), endYmd: ymdFromParts(y - 1, 12, 31) };
    case "custom": {
      if (!custom) return monthRangeContaining(todayYmd);
      return custom.startYmd <= custom.endYmd
        ? custom
        : { startYmd: custom.endYmd, endYmd: custom.startYmd };
    }
  }
}

export type OpsCompareMode = "prev" | "yearAgo" | "none";

export function rangeDays(range: FinanceDateRange): number {
  return eachYmd(range).length;
}

/** Change vs a comparison value; null when either side unknown or base 0. */
export function deltaRatio(current: number | null, base: number | null): number | null {
  if (current === null || base === null || base === 0) return null;
  return (current - base) / Math.abs(base);
}

export function deltaLabel(current: number | null, base: number | null, baseLabel: string): string {
  if (current === null || base === null) return `${baseLabel}資料不足`;
  const diff = current - base;
  const ratio = deltaRatio(current, base);
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "±";
  const pct = ratio === null ? "" : `（${ratio >= 0 ? "+" : "−"}${Math.abs(ratio * 100).toFixed(1)}%）`;
  return `${baseLabel} ${sign}${Math.abs(diff).toLocaleString("zh-TW")}${pct}`;
}

/* ------------------------------------------------------------------ */
/* Per-NT$100 allocation + waterfall                                   */
/* ------------------------------------------------------------------ */

export type OpsAllocationRow = { key: string; label: string; per100: number | null; note?: string };

/**
 * Where each NT$100 of realized revenue goes. Unknown parts stay null —
 * the known rows are never rescaled to force a total of 100.
 */
export function per100Allocation(m: SmartMetrics): OpsAllocationRow[] {
  const realized = m.realizedAfterRefund.valueMinor;
  const per = (v: number | null) =>
    realized === null || realized <= 0 || v === null ? null : (v / realized) * 100;
  const direct = m.cost.complete ? m.cost.cogsMinor : null;
  const cardFee = m.cardFeeEstimate.valueMinor;
  const opex =
    m.expense.valueMinor === null ? null : m.expense.valueMinor;
  const profit = m.operatingProfit.valueMinor;
  return [
    { key: "direct", label: "直接成本", per100: per(direct), note: direct === null ? m.cost.note : undefined },
    { key: "cardFee", label: "刷卡手續費（估計）", per100: per(cardFee), note: cardFee === null ? m.cardFeeEstimate.note : undefined },
    { key: "opex", label: "營業支出", per100: per(opex), note: opex === null ? "支出讀取失敗" : "含進貨/薪資等現金支出，與直接成本口徑不同，僅供分配參考" },
    { key: "profit", label: "預估營運利益", per100: per(profit), note: profit === null ? m.operatingProfit.note : undefined },
  ];
}

export type OpsWaterfallStep = { key: string; label: string; valueMinor: number | null; kind: "total" | "plus" | "minus" };

/** Cash waterfall: gross → refunds → net → expenses → operating cash delta. */
export function cashWaterfall(m: SmartMetrics): OpsWaterfallStep[] {
  return [
    { key: "gross", label: "總收款", valueMinor: m.gross.valueMinor, kind: "total" },
    { key: "refund", label: "退款", valueMinor: m.refund.valueMinor === null ? null : -m.refund.valueMinor, kind: "minus" },
    { key: "net", label: "淨實收", valueMinor: m.cashInflow.valueMinor, kind: "total" },
    { key: "expense", label: "支出", valueMinor: m.cashOutflow.valueMinor === null ? null : -m.cashOutflow.valueMinor, kind: "minus" },
    { key: "delta", label: "營運淨現金流", valueMinor: m.cashDelta.valueMinor, kind: "total" },
  ];
}

/* ------------------------------------------------------------------ */
/* Expense behaviour （固定/變動/直接/營業）                            */
/* ------------------------------------------------------------------ */

export type ExpenseBehavior = "fixed" | "variable" | "direct" | "operating";

export const EXPENSE_BEHAVIOR_LABEL: Record<ExpenseBehavior, string> = {
  fixed: "固定成本",
  variable: "變動成本",
  direct: "直接成本（進貨/耗材）",
  operating: "營業費用",
};

/**
 * Default behaviour per system category. A store-tagged category setting
 * (costBehavior) always wins. Defaults are labelled as defaults in the UI;
 * they only partition the same expense total, never change it.
 */
export const DEFAULT_EXPENSE_BEHAVIOR: Record<ExpenseCategory, ExpenseBehavior> = {
  RENT: "fixed",
  UTILITIES: "variable",
  SUPPLIES: "direct",
  PRODUCTS: "direct",
  SALARY: "fixed",
  MARKETING: "operating",
  EQUIPMENT: "operating",
  MAINTENANCE: "operating",
  FEES: "variable",
  TAX: "operating",
  OTHER: "operating",
};

export function expenseBehaviorOf(
  category: ExpenseCategory,
  settings: SmartExpenseCategorySetting[] | null,
): { behavior: ExpenseBehavior; source: "setting" | "default" } {
  const tagged = settings?.find(
    (row) => row.isActive && row.costBehavior && (row.systemCode === category || row.code === category),
  );
  if (tagged?.costBehavior) return { behavior: tagged.costBehavior, source: "setting" };
  return { behavior: DEFAULT_EXPENSE_BEHAVIOR[category], source: "default" };
}

export type OpsExpenseBehaviorRow = {
  behavior: ExpenseBehavior;
  label: string;
  amountMinor: number;
  share: number | null;
  count: number;
  categories: Array<{ category: ExpenseCategory; label: string; amountMinor: number; count: number; source: "setting" | "default" }>;
};

export function expenseByBehavior(
  expenses: Expense[],
  range: FinanceDateRange,
  organizationId: string,
  locationId: string,
  settings: SmartExpenseCategorySetting[] | null,
): { rows: OpsExpenseBehaviorRow[]; totalMinor: number; usedDefault: boolean } {
  const inRange = expenses.filter(
    (row) =>
      row.organizationId === organizationId &&
      row.locationId === locationId &&
      isYmdInRange(row.expenseDate, range),
  );
  const total = inRange.reduce((sum, row) => sum + row.amountMinor, 0);
  let usedDefault = false;
  const byBehavior = new Map<ExpenseBehavior, OpsExpenseBehaviorRow>();
  for (const row of inRange) {
    const { behavior, source } = expenseBehaviorOf(row.category, settings);
    if (source === "default") usedDefault = true;
    const bucket = byBehavior.get(behavior) ?? {
      behavior,
      label: EXPENSE_BEHAVIOR_LABEL[behavior],
      amountMinor: 0,
      share: null,
      count: 0,
      categories: [],
    };
    bucket.amountMinor += row.amountMinor;
    bucket.count += 1;
    const cat = bucket.categories.find((c) => c.category === row.category);
    if (cat) { cat.amountMinor += row.amountMinor; cat.count += 1; }
    else bucket.categories.push({
      category: row.category,
      label: EXPENSE_CATEGORY_LABEL[row.category],
      amountMinor: row.amountMinor,
      count: 1,
      source,
    });
    byBehavior.set(behavior, bucket);
  }
  const rows = [...byBehavior.values()]
    .map((row) => ({ ...row, share: total > 0 ? row.amountMinor / total : null }))
    .sort((a, b) => b.amountMinor - a.amountMinor);
  return { rows, totalMinor: total, usedDefault };
}

/* ------------------------------------------------------------------ */
/* Item detail （課程/商品） with cost, margin, repeat, attach           */
/* ------------------------------------------------------------------ */

export type OpsItemDetail = {
  key: string;
  name: string;
  type: string;
  quantity: number;
  transactionCount: number;
  customerCount: number;
  revenueMinor: number;
  discountMinor: number;
  /** revenue / quantity; null when quantity 0. */
  avgPriceMinor: number | null;
  discountRate: number | null;
  /** Only when every sold unit matched a cost version. */
  costMinor: number | null;
  grossProfitMinor: number | null;
  marginRatio: number | null;
  costNote?: string;
  /** Share of this item's customers who bought it in >1 transaction. */
  repeatCustomerRatio: number | null;
  /** Share of transactions containing this item that also contain another item type. */
  attachRatio: number | null;
  /** Service minutes from cost version laborMinutes; null when unset. */
  minutesPerUnit: number | null;
  revenuePerHourMinor: number | null;
  grossProfitPerHourMinor: number | null;
};

function costVersionFor(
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
    if (item.referenceId && (cost.subjectId === item.referenceId || cost.subjectAppId === item.referenceId)) return true;
    return cost.nameSnapshot === item.nameSnapshot;
  });
  candidates.sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  return candidates[0] ?? null;
}

export function scopedCompleted(
  transactions: Transaction[],
  organizationId: string,
  locationId: string,
  range: FinanceDateRange,
): Transaction[] {
  return transactions.filter(
    (row) =>
      row.organizationId === organizationId &&
      row.locationId === locationId &&
      row.status === "COMPLETED" &&
      isYmdInRange(taipeiYmdFromInstant(row.completedAt), range),
  );
}

export function itemDetails(
  completed: Transaction[],
  costs: SmartCostVersion[] | null,
  type: "SERVICE" | "PRODUCT",
): OpsItemDetail[] {
  type Acc = {
    key: string; name: string; quantity: number; txIds: Set<string>;
    customers: Map<string, number>; revenue: number; discount: number;
    subtotal: number; cost: number; costCoveredQty: number; minutes: number | null;
    attachTx: number;
  };
  const map = new Map<string, Acc>();
  for (const tx of completed) {
    const hasOtherType = tx.items.some((i) => i.type !== type && i.quantity > 0);
    for (const item of tx.items) {
      if (item.type !== type || item.quantity <= 0) continue;
      const key = `${item.type}:${item.referenceId ?? item.nameSnapshot}`;
      const acc = map.get(key) ?? {
        key, name: item.nameSnapshot, quantity: 0, txIds: new Set<string>(),
        customers: new Map<string, number>(), revenue: 0, discount: 0,
        subtotal: 0, cost: 0, costCoveredQty: 0, minutes: null, attachTx: 0,
      };
      if (!acc.txIds.has(tx.id)) {
        acc.txIds.add(tx.id);
        if (hasOtherType) acc.attachTx += 1;
        if (tx.customerId) acc.customers.set(tx.customerId, (acc.customers.get(tx.customerId) ?? 0) + 1);
      }
      acc.quantity += item.quantity;
      acc.revenue += item.lineTotal;
      acc.discount += item.discountAmount;
      acc.subtotal += item.lineSubtotal;
      const cost = costs ? costVersionFor(item, taipeiYmdFromInstant(tx.completedAt), costs) : null;
      if (cost) {
        acc.cost += item.quantity * (cost.unitCostMinor + cost.consumablesMinor);
        acc.costCoveredQty += item.quantity;
        if (cost.laborMinutes != null && cost.laborMinutes > 0) acc.minutes = cost.laborMinutes;
      }
      map.set(key, acc);
    }
  }
  return [...map.values()]
    .map((acc) => {
      const costComplete = acc.quantity > 0 && acc.costCoveredQty === acc.quantity;
      const grossProfit = costComplete ? acc.revenue - acc.cost : null;
      const repeatCustomers = [...acc.customers.values()].filter((n) => n > 1).length;
      const totalMinutes = acc.minutes === null ? null : acc.minutes * acc.quantity;
      return {
        key: acc.key,
        name: acc.name,
        type,
        quantity: acc.quantity,
        transactionCount: acc.txIds.size,
        customerCount: acc.customers.size,
        revenueMinor: acc.revenue,
        discountMinor: acc.discount,
        avgPriceMinor: acc.quantity > 0 ? Math.round(acc.revenue / acc.quantity) : null,
        discountRate: acc.subtotal > 0 ? acc.discount / acc.subtotal : null,
        costMinor: costComplete ? acc.cost : null,
        grossProfitMinor: grossProfit,
        marginRatio: grossProfit !== null && acc.revenue > 0 ? grossProfit / acc.revenue : null,
        costNote: costComplete
          ? undefined
          : costs === null || costs.length === 0
            ? "尚未設定成本"
            : `成本只覆蓋 ${acc.costCoveredQty}/${acc.quantity} 單位`,
        repeatCustomerRatio: acc.customers.size > 0 ? repeatCustomers / acc.customers.size : null,
        attachRatio: acc.txIds.size > 0 ? acc.attachTx / acc.txIds.size : null,
        minutesPerUnit: acc.minutes,
        revenuePerHourMinor:
          totalMinutes !== null && totalMinutes > 0 ? Math.round((acc.revenue / totalMinutes) * 60) : null,
        grossProfitPerHourMinor:
          totalMinutes !== null && totalMinutes > 0 && grossProfit !== null
            ? Math.round((grossProfit / totalMinutes) * 60)
            : null,
      } satisfies OpsItemDetail;
    })
    .sort((a, b) => b.revenueMinor - a.revenueMinor);
}

/* ------------------------------------------------------------------ */
/* Quadrant （明星/潛力/人氣/待改善）                                   */
/* ------------------------------------------------------------------ */

export type OpsQuadrant = "star" | "potential" | "popular" | "improve" | "insufficient";

export const OPS_QUADRANT_LABEL: Record<OpsQuadrant, string> = {
  star: "明星",
  potential: "潛力",
  popular: "人氣",
  improve: "待改善",
  insufficient: "樣本不足",
};

export function classifyQuadrant(
  item: Pick<OpsItemDetail, "quantity" | "marginRatio">,
  thresholds: { minQuantity: number; marginThreshold: number; popularityThreshold: number },
): OpsQuadrant {
  if (item.quantity < thresholds.minQuantity || item.marginRatio === null) return "insufficient";
  const popular = item.quantity >= thresholds.popularityThreshold;
  const profitable = item.marginRatio >= thresholds.marginThreshold;
  if (popular && profitable) return "star";
  if (!popular && profitable) return "potential";
  if (popular && !profitable) return "popular";
  return "improve";
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/* ------------------------------------------------------------------ */
/* Member behaviour from transactions (loaded history only)            */
/* ------------------------------------------------------------------ */

export type OpsMemberStats = {
  /** Distinct customers with a completed transaction in range. */
  activeCustomers: number;
  /** First-ever (in loaded history) transaction falls in range. */
  newCustomers: number;
  returningCustomers: number;
  /** New customers whose first purchase is in range and who bought again within N days. */
  conversion: Array<{ days: number; converted: number; base: number; ratio: number | null }>;
  avgTicketMinor: number | null;
  avgFrequency: number | null;
  /** Median days between consecutive purchases (customers with ≥2 in history). */
  medianReturnDays: number | null;
  /** Average collected per active customer in range. */
  valuePerCustomerMinor: number | null;
  health: Array<{ key: string; label: string; count: number; note: string }>;
  careList: Array<{
    customerId: string;
    lastYmd: string;
    daysSinceLast: number;
    transactionCount: number;
    collectedMinor: number;
    reason: string;
  }>;
  historyNote: string;
};

export function memberStats(input: {
  allTransactions: Transaction[];
  organizationId: string;
  locationId: string;
  range: FinanceDateRange;
  todayYmd: string;
  collectedOf: (tx: Transaction) => number;
  careDaysThreshold?: number;
}): OpsMemberStats {
  const history = input.allTransactions.filter(
    (row) =>
      row.organizationId === input.organizationId &&
      row.locationId === input.locationId &&
      row.status === "COMPLETED" &&
      row.customerId,
  );
  const byCustomer = new Map<string, Transaction[]>();
  for (const tx of history) {
    const list = byCustomer.get(tx.customerId) ?? [];
    list.push(tx);
    byCustomer.set(tx.customerId, list);
  }
  const ymdOf = (tx: Transaction) => taipeiYmdFromInstant(tx.completedAt);
  for (const list of byCustomer.values()) list.sort((a, b) => ymdOf(a).localeCompare(ymdOf(b)));

  const inRange = history.filter((tx) => isYmdInRange(ymdOf(tx), input.range));
  const activeIds = new Set(inRange.map((tx) => tx.customerId));
  let newCustomers = 0;
  const newFirstYmd = new Map<string, string>();
  for (const id of activeIds) {
    const first = byCustomer.get(id)?.[0];
    if (first && isYmdInRange(ymdOf(first), input.range)) {
      newCustomers += 1;
      newFirstYmd.set(id, ymdOf(first));
    }
  }
  const conversion = [30, 60, 90].map((days) => {
    let converted = 0;
    let base = 0;
    for (const [id, firstYmd] of newFirstYmd) {
      // Only judge when the full window has elapsed.
      if (addDaysYmd(firstYmd, days) > input.todayYmd) continue;
      base += 1;
      const again = (byCustomer.get(id) ?? []).some(
        (tx) => ymdOf(tx) > firstYmd && ymdOf(tx) <= addDaysYmd(firstYmd, days),
      );
      if (again) converted += 1;
    }
    return { days, converted, base, ratio: base > 0 ? converted / base : null };
  });

  const collectedInRange = inRange.reduce((sum, tx) => sum + input.collectedOf(tx), 0);
  const gaps: number[] = [];
  for (const list of byCustomer.values()) {
    for (let i = 1; i < list.length; i += 1) {
      const gap =
        (Date.parse(`${ymdOf(list[i]!)}T00:00:00Z`) - Date.parse(`${ymdOf(list[i - 1]!)}T00:00:00Z`)) / 86400000;
      if (gap > 0) gaps.push(gap);
    }
  }

  const careThreshold = input.careDaysThreshold ?? 60;
  const careList: OpsMemberStats["careList"] = [];
  let healthy = 0, watch = 0, dormant = 0;
  for (const [id, list] of byCustomer) {
    const last = list[list.length - 1]!;
    const lastYmd = ymdOf(last);
    const daysSince =
      (Date.parse(`${input.todayYmd}T00:00:00Z`) - Date.parse(`${lastYmd}T00:00:00Z`)) / 86400000;
    if (daysSince <= 30) healthy += 1;
    else if (daysSince <= careThreshold) watch += 1;
    else dormant += 1;
    if (daysSince > careThreshold && list.length >= 2) {
      careList.push({
        customerId: id,
        lastYmd,
        daysSinceLast: daysSince,
        transactionCount: list.length,
        collectedMinor: list.reduce((sum, tx) => sum + input.collectedOf(tx), 0),
        reason: `已 ${daysSince} 天未消費（曾消費 ${list.length} 次）`,
      });
    }
  }
  careList.sort((a, b) => b.collectedMinor - a.collectedMinor);

  return {
    activeCustomers: activeIds.size,
    newCustomers,
    returningCustomers: activeIds.size - newCustomers,
    conversion,
    avgTicketMinor: inRange.length > 0 ? Math.round(collectedInRange / inRange.length) : null,
    avgFrequency: activeIds.size > 0 ? inRange.length / activeIds.size : null,
    medianReturnDays: median(gaps),
    valuePerCustomerMinor:
      activeIds.size > 0 ? Math.round(collectedInRange / activeIds.size) : null,
    health: [
      { key: "healthy", label: "活躍（30 天內消費）", count: healthy, note: "以最後消費日計" },
      { key: "watch", label: `留意（31–${careThreshold} 天）`, count: watch, note: "以最後消費日計" },
      { key: "dormant", label: `沉睡（超過 ${careThreshold} 天）`, count: dormant, note: "以最後消費日計" },
    ],
    careList: careList.slice(0, 30),
    historyNote:
      "新客/回訪以目前載入的交易歷史判斷；歷史若未全量載入，早期客戶可能被誤判為新客。待關懷名單僅供人工聯繫，不會自動發送 LINE。",
  };
}

/* ------------------------------------------------------------------ */
/* Forecast / target scenarios                                         */
/* ------------------------------------------------------------------ */

export type OpsForecastInput = {
  /** Month-to-date net receipts (null = unknown). */
  monthToDateMinor: number | null;
  elapsedDays: number;
  totalDays: number;
  targetMinor: number | null;
  averageTicketMinor: number | null;
  /** Remaining bookable capacity in transactions, when known. */
  remainingCapacityTx: number | null;
};

export type OpsForecast = {
  dailyPaceMinor: number | null;
  projectedMonthEndMinor: number | null;
  remainingToTargetMinor: number | null;
  requiredDailyMinor: number | null;
  requiredTxPerDay: number | null;
  achievementRatio: number | null;
  capacityNote: string;
  scenarios: Array<{ key: string; label: string; factor: number; projectedMinor: number | null }>;
};

export function forecast(input: OpsForecastInput, factors = { conservative: 0.85, base: 1, growth: 1.15 }): OpsForecast {
  const { monthToDateMinor: mtd, elapsedDays, totalDays, targetMinor } = input;
  const remainingDays = Math.max(0, totalDays - elapsedDays);
  const dailyPace = mtd !== null && elapsedDays > 0 ? Math.round(mtd / elapsedDays) : null;
  const projected =
    mtd !== null && dailyPace !== null ? mtd + dailyPace * remainingDays : null;
  const remainingToTarget =
    mtd !== null && targetMinor !== null ? Math.max(0, targetMinor - mtd) : null;
  const requiredDaily =
    remainingToTarget !== null && remainingDays > 0
      ? Math.ceil(remainingToTarget / remainingDays)
      : remainingToTarget === 0
        ? 0
        : null;
  const requiredTxPerDay =
    requiredDaily !== null && input.averageTicketMinor !== null && input.averageTicketMinor > 0
      ? Math.ceil(requiredDaily / input.averageTicketMinor)
      : null;
  return {
    dailyPaceMinor: dailyPace,
    projectedMonthEndMinor: projected,
    remainingToTargetMinor: remainingToTarget,
    requiredDailyMinor: requiredDaily,
    requiredTxPerDay,
    achievementRatio:
      mtd !== null && targetMinor !== null && targetMinor > 0 ? mtd / targetMinor : null,
    capacityNote:
      input.remainingCapacityTx === null
        ? "剩餘可預約容量資料不足（預約/排班連結未啟用），不估算容量是否足夠。"
        : `剩餘容量約 ${input.remainingCapacityTx} 筆。`,
    scenarios: [
      { key: "conservative", label: "保守", factor: factors.conservative, projectedMinor: projected === null ? null : Math.round(mtd! + dailyPace! * factors.conservative * remainingDays) },
      { key: "base", label: "基準", factor: factors.base, projectedMinor: projected === null ? null : Math.round(mtd! + dailyPace! * factors.base * remainingDays) },
      { key: "growth", label: "成長", factor: factors.growth, projectedMinor: projected === null ? null : Math.round(mtd! + dailyPace! * factors.growth * remainingDays) },
    ],
  };
}

/** Revenue needed for a target profit given fixed cost + variable ratio. */
export function targetProfitRevenue(input: {
  fixedCostMinor: number | null;
  variableCostRatio: number | null;
  targetProfitMinor: number;
}): { requiredRevenueMinor: number | null; note: string } {
  if (input.fixedCostMinor === null) return { requiredRevenueMinor: null, note: "固定成本資料不足" };
  if (input.variableCostRatio === null || input.variableCostRatio >= 1)
    return { requiredRevenueMinor: null, note: "變動成本率資料不足或 ≥100%，無法試算" };
  return {
    requiredRevenueMinor: Math.ceil(
      (input.fixedCostMinor + input.targetProfitMinor) / (1 - input.variableCostRatio),
    ),
    note: "（固定成本＋目標利益）÷（1－變動成本率）",
  };
}

/* ------------------------------------------------------------------ */
/* Diagnosis rules                                                     */
/* ------------------------------------------------------------------ */

export type OpsDiagnosis = {
  id: string;
  area: "財務" | "課程商品" | "美容師" | "會員" | "活動" | "排班營運";
  severity: "high" | "medium" | "low";
  title: string;
  evidence: string;
  comparison: string;
  suggestion: string;
  detailTab: string;
};

export type OpsDiagnosisThresholds = {
  refundRateWarn: number;
  expenseRatioWarn: number;
  costCoverageWarn: number;
  discountRateWarn: number;
  minSampleTx: number;
};

export const DEFAULT_DIAGNOSIS_THRESHOLDS: OpsDiagnosisThresholds = {
  refundRateWarn: 0.05,
  expenseRatioWarn: 0.7,
  costCoverageWarn: 0.8,
  discountRateWarn: 0.15,
  minSampleTx: 10,
};

export function diagnose(input: {
  metrics: SmartMetrics;
  previous: SmartMetrics | null;
  serviceItems: OpsItemDetail[];
  productItems: OpsItemDetail[];
  members: OpsMemberStats | null;
  thresholds?: OpsDiagnosisThresholds;
}): OpsDiagnosis[] {
  const t = input.thresholds ?? DEFAULT_DIAGNOSIS_THRESHOLDS;
  const m = input.metrics;
  const out: OpsDiagnosis[] = [];
  const enoughSample = m.transactionCount >= t.minSampleTx;

  if (enoughSample && m.refundRate !== null && m.refundRate > t.refundRateWarn) {
    out.push({
      id: "refund-rate", area: "財務", severity: m.refundRate > t.refundRateWarn * 2 ? "high" : "medium",
      title: "退款率偏高",
      evidence: `退款率 ${(m.refundRate * 100).toFixed(1)}%（門檻 ${(t.refundRateWarn * 100).toFixed(0)}%）`,
      comparison: input.previous?.refundRate != null ? `上期 ${(input.previous.refundRate * 100).toFixed(1)}%` : "上期資料不足",
      suggestion: "查看收入紀錄的退款原因，確認是否為單一事件或流程問題。",
      detailTab: "pnl",
    });
  }
  if (enoughSample && m.expenseRatio !== null && m.expenseRatio > t.expenseRatioWarn) {
    out.push({
      id: "expense-ratio", area: "財務", severity: "medium",
      title: "支出占淨實收偏高",
      evidence: `支出比 ${(m.expenseRatio * 100).toFixed(1)}%（門檻 ${(t.expenseRatioWarn * 100).toFixed(0)}%）`,
      comparison: input.previous?.expenseRatio != null ? `上期 ${(input.previous.expenseRatio * 100).toFixed(1)}%` : "上期資料不足",
      suggestion: "到成本支出看分類排行與預算超支，先處理最大宗。",
      detailTab: "cost",
    });
  }
  if (m.cost.coverageRatio !== null && m.cost.coverageRatio < t.costCoverageWarn && m.cost.soldItemCount >= t.minSampleTx) {
    out.push({
      id: "cost-coverage", area: "財務", severity: "medium",
      title: "成本設定不完整，毛利看不到",
      evidence: `成本完整率 ${(m.cost.coverageRatio * 100).toFixed(0)}%（${m.cost.coveredItemCount}/${m.cost.soldItemCount}）`,
      comparison: `未覆蓋：${m.cost.uncoveredNames.slice(0, 5).join("、") || "—"}`,
      suggestion: "在成本設定補齊未覆蓋課程/產品成本，毛利與利益才會顯示。",
      detailTab: "cost",
    });
  }
  const lowMargin = [...input.serviceItems, ...input.productItems].filter(
    (item) => item.quantity >= t.minSampleTx && item.marginRatio !== null && item.marginRatio < 0.1,
  );
  for (const item of lowMargin.slice(0, 3)) {
    out.push({
      id: `low-margin-${item.key}`, area: "課程商品", severity: item.marginRatio! < 0 ? "high" : "medium",
      title: `「${item.name}」毛利率偏低`,
      evidence: `毛利率 ${(item.marginRatio! * 100).toFixed(1)}%，售出 ${item.quantity} 單位`,
      comparison: `折扣率 ${item.discountRate === null ? "資料不足" : `${(item.discountRate * 100).toFixed(1)}%`}`,
      suggestion: "檢查定價、折扣與成本設定是否正確，再決定調價或調整組合。",
      detailTab: "items",
    });
  }
  const highDiscount = [...input.serviceItems, ...input.productItems].filter(
    (item) => item.quantity >= t.minSampleTx && item.discountRate !== null && item.discountRate > t.discountRateWarn,
  );
  for (const item of highDiscount.slice(0, 2)) {
    out.push({
      id: `discount-${item.key}`, area: "課程商品", severity: "low",
      title: `「${item.name}」折扣率偏高`,
      evidence: `折扣率 ${(item.discountRate! * 100).toFixed(1)}%（門檻 ${(t.discountRateWarn * 100).toFixed(0)}%）`,
      comparison: `售出 ${item.quantity} 單位`,
      suggestion: "確認折扣是活動設計還是結帳習慣，避免長期侵蝕毛利。",
      detailTab: "items",
    });
  }
  if (input.members && input.members.careList.length >= 5) {
    out.push({
      id: "care-list", area: "會員", severity: "medium",
      title: "待關懷會員累積",
      evidence: `${input.members.careList.length} 位曾消費 ≥2 次的會員已超過關懷天數未回訪`,
      comparison: `沉睡會員 ${input.members.health.find((h) => h.key === "dormant")?.count ?? "資料不足"} 位`,
      suggestion: "到會員經營看待關懷名單，人工聯繫（系統不會自動發 LINE）。",
      detailTab: "members",
    });
  }
  if (enoughSample && input.previous && m.cashInflow.valueMinor !== null && input.previous.cashInflow.valueMinor !== null) {
    const ratio = deltaRatio(m.cashInflow.valueMinor, input.previous.cashInflow.valueMinor);
    if (ratio !== null && ratio < -0.2) {
      out.push({
        id: "net-drop", area: "財務", severity: "high",
        title: "淨實收較上期明顯下降",
        evidence: `本期淨實收較上期 ${(ratio * 100).toFixed(1)}%`,
        comparison: "等長上期比較",
        suggestion: "先看課程商品與會員分頁，確認是客數、客單還是單一品項造成。",
        detailTab: "pnl",
      });
    }
  }
  const rank = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/* ------------------------------------------------------------------ */
/* Completeness                                                        */
/* ------------------------------------------------------------------ */

export type OpsCompletenessRow = { key: string; label: string; status: "ok" | "warn" | "missing"; detail: string };

export function completenessRows(input: {
  metrics: SmartMetrics;
  refundAvailability: "ready" | "unavailable";
  expenseAvailability: "ready" | "unavailable";
  storedValueAvailability: "ready" | "unavailable";
  analyticsAvailability: "ready" | "unavailable" | null;
  settingsAvailability: "ready" | "unavailable" | null;
  truncated: boolean;
  generatedAt: string | null;
}): { rows: OpsCompletenessRow[]; completeRatio: number } {
  const m = input.metrics;
  const rows: OpsCompletenessRow[] = [
    {
      key: "updated", label: "資料更新時間",
      status: input.generatedAt ? "ok" : "warn",
      detail: input.generatedAt ?? "分析段尚未回傳更新時間",
    },
    {
      key: "refund", label: "退款來源",
      status: input.refundAvailability === "ready" ? "ok" : "missing",
      detail: input.refundAvailability === "ready" ? "Finance 退款事件已載入，作廢不重複扣" : "退款讀取失敗，淨實收資料不足",
    },
    {
      key: "expense", label: "支出來源",
      status: input.expenseAvailability === "ready" ? "ok" : "missing",
      detail: input.expenseAvailability === "ready" ? "Finance 支出表已載入" : "支出讀取失敗，支出/現金流資料不足",
    },
    {
      key: "storedValue", label: "儲值來源",
      status: input.storedValueAvailability === "ready" ? "ok" : "missing",
      detail: input.storedValueAvailability === "ready" ? "儲值入帳已載入" : "儲值入帳讀取失敗，實收可能少計",
    },
    {
      key: "cost", label: "成本完整率",
      status: m.cost.complete ? "ok" : m.cost.coverageRatio === null ? "missing" : "warn",
      detail: m.cost.note,
    },
    {
      key: "analytics", label: "進階分析（預收/活動/會員）",
      status: input.analyticsAvailability === "ready" ? "ok" : "missing",
      detail: input.analyticsAvailability === "ready" ? "Finance analytics 已回傳（部分段可能仍標資料不足）" : "analytics 尚未回傳或不可用",
    },
    {
      key: "settings", label: "目標/預算/成本設定",
      status: input.settingsAvailability === "ready" ? "ok" : "missing",
      detail: input.settingsAvailability === "ready" ? "財務設定已載入" : "財務設定不可用（可能需跑 SQL）",
    },
    {
      key: "truncation", label: "載入截斷",
      status: input.truncated ? "warn" : "ok",
      detail: input.truncated ? "資料達載入上限，合計可能不完整" : "未截斷",
    },
    {
      key: "attribution", label: "美容師歸屬",
      status: "warn",
      detail: "金額為結帳經手人歸屬（每筆只歸一人）；服務美容師歸屬連結未啟用，待確認，不作薪資依據",
    },
    {
      key: "memberLink", label: "會員連結",
      status: m.customerCount > 0 ? "ok" : "warn",
      detail: m.customerCount > 0 ? `本期 ${m.customerCount} 位客戶有交易連結` : "本期無客戶交易連結",
    },
  ];
  const okCount = rows.filter((row) => row.status === "ok").length;
  return { rows, completeRatio: rows.length ? okCount / rows.length : 0 };
}

/* ------------------------------------------------------------------ */
/* Reading focus （日/週/月/年）                                        */
/* ------------------------------------------------------------------ */

export function readingFocus(preset: OpsPreset): string[] {
  switch (preset) {
    case "today": case "yesterday":
      return ["今日淨實收與支出", "退款是否異常", "待關懷/待審核事項"];
    case "week": case "lastWeek":
      return ["本週淨實收 vs 上週", "課程/商品排行變化", "會員回訪與新客轉換"];
    case "month": case "lastMonth":
      return ["損益與每 100 元分配", "成本完整率與預算超支", "目標達成與月底預估", "月封存前完整性檢查"];
    case "quarter":
      return ["季趨勢與來源結構", "明星/待改善品項", "活動成效與回訪"];
    case "year": case "lastYear":
      return ["年累計損益與成長", "品項四象限調整", "年封存與來年目標"];
    default:
      return ["淨實收/已實現/支出", "與上期及去年同期比較", "完整性區塊"];
  }
}

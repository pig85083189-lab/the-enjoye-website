/**
 * Remote transaction void guard (transaction workspace).
 *
 * The workspace reads merged Booking + Finance receipts, but voiding was
 * only wired to the local prototype store, so in Production
 * (commerceRemoteReadPilot) canVoid was always false and the detail panel
 * showed no void button at all.
 *
 * This guard is deliberately fail-closed: only a plain external-payment
 * receipt (cash / card / transfer / other) with no package redemption,
 * stored-value tender, package purchase, stored-value top-up, product
 * lines on a Booking receipt, or discount/ticket deduction may be voided
 * directly. Anything with a ledger effect behind it must go through its
 * own reversal flow so balances, sessions and tickets are returned
 * together instead of being orphaned by a status flip.
 */

export type TransactionVoidSource = "booking" | "finance";

export interface TransactionVoidCandidate {
  status: string;
  totalMinor: number;
  discountTotalMinor: number;
  packageRedemption: unknown;
  itemTypes: readonly string[];
  paymentMethods: readonly string[];
}

export type TransactionVoidDecision =
  | { ok: true }
  | { ok: false; message: string };

const EXTERNAL_METHODS: ReadonlySet<string> = new Set([
  "CASH",
  "CARD",
  "TRANSFER",
  "OTHER",
]);

function hasPackageRedemption(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const sessions = (value as { sessions?: unknown }).sessions;
  return typeof sessions !== "number" || sessions > 0;
}

export function evaluateTransactionVoid(
  source: TransactionVoidSource,
  candidate: TransactionVoidCandidate,
): TransactionVoidDecision {
  if (candidate.status === "VOIDED") {
    return { ok: false, message: "這筆交易已經作廢了" };
  }
  if (candidate.status !== "COMPLETED") {
    return { ok: false, message: "這筆交易目前不能作廢" };
  }
  if (hasPackageRedemption(candidate.packageRedemption)) {
    return {
      ok: false,
      message: "這筆有扣套票堂數，不能直接作廢，請先由主管確認堂數退回方式",
    };
  }
  if (candidate.paymentMethods.some((method) => !EXTERNAL_METHODS.has(method))) {
    return {
      ok: false,
      message: "這筆有儲值金或套票抵用，不能直接作廢，請先由主管確認餘額退回方式",
    };
  }
  if (candidate.itemTypes.includes("PACKAGE_PURCHASE")) {
    return {
      ok: false,
      message: "這筆是套票購買，請走套票退款，不要直接作廢",
    };
  }
  if (candidate.itemTypes.includes("STORED_VALUE_TOP_UP")) {
    return {
      ok: false,
      message: "這筆是儲值入帳，不能直接作廢，請先由主管確認儲值餘額處理方式",
    };
  }
  if (source === "booking" && candidate.itemTypes.includes("PRODUCT")) {
    return {
      ok: false,
      message: "這筆有商品，請到下方「商品及福袋交易管理」作廢，票券才會一起退回",
    };
  }
  if (source === "finance" && candidate.itemTypes.includes("SERVICE")) {
    return {
      ok: false,
      message: "這筆療程交易請在交易總覽作廢原單，不要直接作廢這筆",
    };
  }
  if (candidate.discountTotalMinor > 0) {
    return {
      ok: false,
      message: "這筆有折扣或票券抵用，不能直接作廢，請先由主管確認票券退回方式",
    };
  }
  return { ok: true };
}

/** Workspace transaction id -> void source. Ledger event rows cannot void. */
export function parseTransactionVoidTarget(
  transactionId: string,
): { source: TransactionVoidSource; id: string } | null {
  const id = transactionId.trim();
  if (!id || id.startsWith("wallet:") || id.startsWith("package:")) return null;
  if (id.startsWith("finance:")) {
    const financeId = id.slice("finance:".length).trim();
    return financeId ? { source: "finance", id: financeId } : null;
  }
  return { source: "booking", id };
}

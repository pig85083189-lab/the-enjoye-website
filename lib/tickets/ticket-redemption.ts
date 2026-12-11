/**
 * 新票券結帳核銷計價（伺服器端使用，前端只顯示結果）。
 *
 * 規則（白話）：
 * - 一次結帳只用一張票。
 * - 產品折扣券：適用產品整筆打折；不限次數的券不扣次數，
 *   有次數上限的券一次結帳扣 1 次。
 * - 課程券：固定單堂價或折扣，只算適用課程；買幾堂扣幾堂，
 *   不能超過剩餘堂數，可混不同適用課程。不適用課程原價。
 * - 儲值折扣券：比照舊活動儲值批次，折扣只用在課程，
 *   折後金額直接扣這張票綁定的本金餘額（不扣一般儲值金）。
 *   例：儲值 6,600 抽到 82 折，上 1,800 的課扣 1,476，
 *   餘額從 6,600 變 5,124；餘額扣到 0 票失效，無期限。
 *   餘額不足付折後金額時不能用（不混合付款，與舊批次相同）。
 */
import type { TicketDefinition } from "./ticket-definitions";

export type RedemptionLine = {
  name: string;
  unitPrice: number;
  quantity: number;
};

export type RedemptionQuote = {
  originalTotal: number;
  discountTotal: number;
  payableTotal: number;
  /** 本次扣掉的次數／堂數（不限次數為 0） */
  usesConsumed: number;
  /** 本次扣掉的儲值可用金額（非儲值券為 0） */
  balanceConsumed: number;
  /** 核銷後剩餘次數／堂數；null = 不限 */
  remainingUsesAfter: number | null;
  /** 核銷後儲值可用金額；null = 非儲值券 */
  remainingBalanceAfter: number | null;
  lines: (RedemptionLine & { applicable: boolean; payable: number })[];
};

const categoryWildcards = ["課程", "精油全部", "全部", "全部適用"];

export function lineApplies(ticket: TicketDefinition, lineName: string): boolean {
  if (ticket.appliesTo.length === 0) return true;
  const name = lineName.trim();
  return ticket.appliesTo.some((scope) => {
    const item = scope.trim();
    return categoryWildcards.includes(item) || name.includes(item) || item.includes(name);
  });
}

export function validateRedemptionLines(lines: unknown): RedemptionLine[] | string {
  if (!Array.isArray(lines) || lines.length === 0) return "請至少填一項商品或課程";
  if (lines.length > 50) return "一次結帳最多 50 項";
  const clean: RedemptionLine[] = [];
  for (const line of lines) {
    if (!line || typeof line !== "object") return "結帳品項格式不正確";
    const item = line as Record<string, unknown>;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const unitPrice = Number(item.unitPrice);
    const quantity = Number(item.quantity);
    if (!name || name.length > 80) return "請填商品或課程名稱";
    if (!Number.isInteger(unitPrice) || unitPrice < 0 || unitPrice > 1000000)
      return "單價請填 0 到 1000000 的整數";
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999)
      return "數量／堂數請填 1 到 999 的整數";
    clean.push({ name, unitPrice, quantity });
  }
  if (clean.every((line) => line.unitPrice === 0)) return "結帳金額不能全部是 0";
  return clean;
}

export function quoteTicketRedemption(input: {
  ticket: TicketDefinition;
  remainingUses: number | null;
  remainingBalance: number | null;
  lines: RedemptionLine[];
  today: string;
}): RedemptionQuote | string {
  const { ticket, lines } = input;
  if (ticket.expiresOn && input.today > ticket.expiresOn) return "這張票已經到期，不能使用";
  const priced = lines.map((line) => ({ ...line, applicable: lineApplies(ticket, line.name) }));
  if (!priced.some((line) => line.applicable)) return "這張票不適用這次結帳的品項";
  const originalTotal = priced.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);

  if (ticket.kind === "stored_value") {
    if (ticket.payRate == null) return "這張儲值券沒有設定折扣";
    if (input.remainingBalance == null)
      return "這張儲值券還沒有綁定儲值金額，請先執行票券核銷 SQL 後重新發券，或改用新發的券";
    if (input.remainingBalance <= 0) return "這張儲值券的金額已經用完";
    if (priced.some((line) => !line.applicable))
      return "儲值票只適用課程，先移除其他品項";
    const resultLines = priced.map((line) => {
      const amount = line.unitPrice * line.quantity;
      return { ...line, payable: Math.round((amount * ticket.payRate!) / 100) };
    });
    const payableTotal = resultLines.reduce((sum, line) => sum + line.payable, 0);
    if (payableTotal > input.remainingBalance)
      return `儲值票餘額不足，差 $${(payableTotal - input.remainingBalance).toLocaleString()}`;
    const balanceConsumed = payableTotal;
    const balanceLeft = input.remainingBalance - balanceConsumed;
    return {
      originalTotal,
      discountTotal: originalTotal - payableTotal,
      payableTotal,
      usesConsumed: 0,
      balanceConsumed,
      remainingUsesAfter: input.remainingUses,
      remainingBalanceAfter: balanceLeft,
      lines: resultLines,
    };
  }

  if (ticket.kind === "course") {
    const sessions = priced
      .filter((line) => line.applicable)
      .reduce((sum, line) => sum + line.quantity, 0);
    if (input.remainingUses != null && sessions > input.remainingUses)
      return `這張券只剩 ${input.remainingUses} 堂，這次買 ${sessions} 堂超過上限`;
    if (ticket.sessionPrice == null && ticket.payRate == null)
      return "這張課程券沒有設定單堂價或折扣";
    const resultLines = priced.map((line) => {
      const amount = line.unitPrice * line.quantity;
      if (!line.applicable) return { ...line, payable: amount };
      const payable =
        ticket.sessionPrice != null
          ? ticket.sessionPrice * line.quantity
          : Math.round((amount * ticket.payRate!) / 100);
      return { ...line, payable };
    });
    const payableTotal = resultLines.reduce((sum, line) => sum + line.payable, 0);
    return {
      originalTotal,
      discountTotal: originalTotal - payableTotal,
      payableTotal,
      usesConsumed: input.remainingUses == null ? 0 : sessions,
      balanceConsumed: 0,
      remainingUsesAfter:
        input.remainingUses == null ? null : input.remainingUses - sessions,
      remainingBalanceAfter: null,
      lines: resultLines,
    };
  }

  // product
  if (ticket.payRate == null) return "這張產品券沒有設定折扣";
  if (input.remainingUses != null && input.remainingUses < 1) return "這張票的使用次數已經用完";
  const resultLines = priced.map((line) => {
    const amount = line.unitPrice * line.quantity;
    return {
      ...line,
      payable: line.applicable ? Math.round((amount * ticket.payRate!) / 100) : amount,
    };
  });
  const payableTotal = resultLines.reduce((sum, line) => sum + line.payable, 0);
  return {
    originalTotal,
    discountTotal: originalTotal - payableTotal,
    payableTotal,
    usesConsumed: input.remainingUses == null ? 0 : 1,
    balanceConsumed: 0,
    remainingUsesAfter: input.remainingUses == null ? null : input.remainingUses - 1,
    remainingBalanceAfter: null,
    lines: resultLines,
  };
}

export type CourseTicketPurchaseQuote = {
  quantity: number;
  unitPrice: number;
  total: number;
  maxPurchaseQuantity: number;
};

/**
 * 課程價格券購買堂數試算（白話）：
 * 抽到單堂價券後，結帳時選要買幾堂（1 到最多可以買幾堂，預設 20），
 * 總額 = 單堂價 × 堂數。付款後這張抽到的票用完，
 * 買到的堂數另外入帳，之後上課一堂一堂扣。
 */
export function quoteCourseTicketPurchase(input: {
  ticket: TicketDefinition;
  quantity: number;
  today: string;
}): CourseTicketPurchaseQuote | string {
  const { ticket, quantity } = input;
  if (ticket.kind !== "course" || ticket.sessionPrice == null || ticket.sessionPrice <= 0)
    return "這張票不是課程單堂價格券，不能用來買堂數";
  if (ticket.expiresOn && input.today > ticket.expiresOn)
    return "這張票已經到期，不能使用";
  const maxPurchaseQuantity =
    ticket.maxPurchaseQuantity != null &&
    Number.isInteger(ticket.maxPurchaseQuantity) &&
    ticket.maxPurchaseQuantity >= 1
      ? ticket.maxPurchaseQuantity
      : 20;
  if (!Number.isInteger(quantity) || quantity < 1)
    return "請選要買幾堂（至少 1 堂）";
  if (quantity > maxPurchaseQuantity)
    return `這張票最多可以買 ${maxPurchaseQuantity} 堂，請選 ${maxPurchaseQuantity} 堂以內`;
  return {
    quantity,
    unitPrice: ticket.sessionPrice,
    total: ticket.sessionPrice * quantity,
    maxPurchaseQuantity,
  };
}

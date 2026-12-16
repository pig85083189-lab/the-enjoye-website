/**
 * 自製票券（唯一的活動票券模型）。
 *
 * 票券定義是乾淨的新模型，欄位刻意對應既有獎品政策
 * （lib/special-activities/award-policy.ts），方便下一步串接：
 * - 儲值折扣券 → percent_coupon + topUpOnly，amount = 100 - 實付%
 * - 產品折扣券 → percent_coupon + oilPurchaseLimit（null = 不限量）
 * - 課程折扣券 → fixed_price / package_price，amount = 單堂價格
 * 結帳核銷見 ticket-redemption.ts；範例模板見 ticket-templates.ts。
 */
export type TicketKind = "stored_value" | "product" | "course";

export type TicketDefinition = {
  id: string;
  kind: TicketKind;
  name: string;
  /** 實付百分比（85 = 85折）；課程固定價券不用此欄位時為 null */
  payRate: number | null;
  /** 課程單堂固定價格（NT$）；折扣券為 null */
  sessionPrice: number | null;
  /** 適用課程／產品名稱（店家自選，可複選；空陣列 = 全部適用） */
  appliesTo: string[];
  /** 使用上限：堂數或次數；null = 不限。課程價格券預設 1（一張票一次機會） */
  usageLimit: number | null;
  /**
   * 課程價格券「最多可以買幾堂」（預設 20）。
   * 這是購買數量上限，和 usageLimit（一張票用幾堂）分開：
   * 抽到單堂 $1,240 券，可選買 1–20 堂，總額 = 1,240 × 堂數。
   * 非課程價格券為 null。
   */
  maxPurchaseQuantity?: number | null;
  /** 到期日 YYYY-MM-DD；null = 無期限 */
  expiresOn: string | null;
  /** 可發行張數（庫存） */
  stock: number;
  /** 是否為範例（可複製修改，不會寫入正式活動） */
  isExample?: boolean;
};

export const ticketKindLabels: Record<TicketKind, string> = {
  stored_value: "儲值折扣券",
  product: "產品折扣券",
  course: "課程折扣券",
};

export const ticketKindHints: Record<TicketKind, string> = {
  stored_value: "例：儲值 8 折券。上課用這筆儲值金付時打折，金額用完自動失效。",
  product: "例：精油 7 折券。買適用產品時整筆打折，可設定不限品項、不限數量。",
  course: "例：課程單堂 $1,240 券。結帳時選這張票、選要買幾堂（最多可以買幾堂可設定，預設 20 堂），付單堂價 × 堂數，買到的堂數之後上課再一堂一堂扣。",
};

function example(
  kind: TicketKind,
  name: string,
  payRate: number | null,
  sessionPrice: number | null,
  appliesTo: string[],
  usageLimit: number | null,
  stock: number,
  maxPurchaseQuantity: number | null = null,
): TicketDefinition {
  return {
    id: `example-${kind}-${name}`,
    kind,
    name,
    payRate,
    sessionPrice,
    appliesTo,
    usageLimit,
    maxPurchaseQuantity,
    expiresOn: null,
    stock,
    isExample: true,
  };
}

/** 範例票券：只是可複製修改的範例，不會寫入正式獎池或活動。 */
export const exampleTickets: TicketDefinition[] = [
  example("stored_value", "儲值 85 折券", 85, null, ["課程"], null, 60),
  example("stored_value", "儲值 82 折券", 82, null, ["課程"], null, 30),
  example("stored_value", "儲值 8 折券", 80, null, ["課程"], null, 10),
  example("stored_value", "儲值 10,000・75 折券", 75, null, ["課程"], null, 60),
  example("stored_value", "儲值 10,000・72 折券", 72, null, ["課程"], null, 30),
  example("stored_value", "儲值 10,000・7 折券", 70, null, ["課程"], null, 10),
  example("stored_value", "儲值 20,000・75 折券", 75, null, ["課程"], null, 60),
  example("stored_value", "儲值 20,000・7 折券", 70, null, ["課程"], null, 30),
  example("stored_value", "儲值 20,000・68 折券", 68, null, ["課程"], null, 10),
  example("product", "精油 8 折券", 80, null, ["精油全部"], null, 40),
  example("product", "精油 75 折券", 75, null, ["精油全部"], null, 30),
  example("product", "精油 7 折券", 70, null, ["精油全部"], null, 20),
  example("product", "精油 6 折券", 60, null, ["精油全部"], null, 10),
  example("course", "課程單堂 $1,440 券", null, 1440, [], 1, 40, 20),
  example("course", "課程單堂 $1,340 券", null, 1340, [], 1, 30, 20),
  example("course", "課程單堂 $1,240 券", null, 1240, [], 1, 20, 20),
  example("course", "課程單堂 $1,140 券", null, 1140, [], 1, 10, 20),
];

export function validateTicket(ticket: TicketDefinition): string | null {
  if (!ticket.name.trim()) return "請填票券名稱";
  if (ticket.name.length > 60) return "票券名稱太長（最多 60 字）";
  if (ticket.kind === "course" && ticket.sessionPrice != null) {
    if (!Number.isInteger(ticket.sessionPrice) || ticket.sessionPrice < 1 || ticket.sessionPrice > 100000)
      return "單堂價格請填 1 到 100000 的整數";
  } else {
    if (ticket.payRate == null || !Number.isInteger(ticket.payRate) || ticket.payRate < 1 || ticket.payRate > 99)
      return "折扣請填實付百分比，例如 85 代表 85 折（1 到 99）";
  }
  if (
    ticket.maxPurchaseQuantity != null &&
    (!Number.isInteger(ticket.maxPurchaseQuantity) ||
      ticket.maxPurchaseQuantity < 1 ||
      ticket.maxPurchaseQuantity > 999)
  )
    return "最多可以買幾堂請填 1 到 999 的整數";
  if (ticket.usageLimit != null && (!Number.isInteger(ticket.usageLimit) || ticket.usageLimit < 1 || ticket.usageLimit > 9999))
    return "使用上限請填正整數，或選不限";
  if (!Number.isInteger(ticket.stock) || ticket.stock < 0 || ticket.stock > 100000)
    return "庫存請填 0 到 100000 的整數";
  if (ticket.expiresOn != null && !/^\d{4}-\d{2}-\d{2}$/.test(ticket.expiresOn))
    return "到期日格式不正確";
  // 適用課程改為勾選現有課程後，一張票可能勾很多堂課，上限放寬到 200 堂。
  if (ticket.appliesTo.length > 200 || ticket.appliesTo.some((item) => !item.trim() || item.length > 80))
    return "適用品項最多 200 個，每個最多 80 字";
  return null;
}

export function ticketSummary(ticket: TicketDefinition): string {
  const value =
    ticket.kind === "course" && ticket.sessionPrice != null
      ? `單堂 $${ticket.sessionPrice.toLocaleString()}`
      : ticket.payRate != null
        ? `${ticket.payRate / 10} 折`.replace(".0 ", " ")
        : "";
  const scope = ticket.appliesTo.length
    ? ticket.appliesTo.length > 6
      ? `${ticket.appliesTo.slice(0, 6).join("、")}…等 ${ticket.appliesTo.length} 項`
      : ticket.appliesTo.join("、")
    : "全部適用";
  const limit =
    ticket.usageLimit == null
      ? ticket.kind === "stored_value"
        ? "金額用完失效"
        : "不限次數／數量"
      : ticket.kind === "course" && ticket.usageLimit === 1
        ? "一張票用一堂、用完失效"
        : `限 ${ticket.usageLimit} ${ticket.kind === "course" ? "堂" : "次"}`;
  const expiry = ticket.expiresOn ? `到期 ${ticket.expiresOn}` : "無期限";
  const maxBuy =
    ticket.kind === "course" && ticket.sessionPrice != null && ticket.sessionPrice > 0
      ? `最多可以買 ${courseMaxPurchaseQuantity(ticket)} 堂`
      : "";
  return [value, scope, limit, maxBuy, expiry, `庫存 ${ticket.stock} 張`]
    .filter(Boolean)
    .join(" · ");
}

/** 課程價格券最多可以買幾堂；沒設定時預設 20 堂。 */
export function courseMaxPurchaseQuantity(ticket: TicketDefinition): number {
  const value = ticket.maxPurchaseQuantity;
  return value != null && Number.isInteger(value) && value >= 1 ? value : 20;
}

/** 對應既有獎品政策的摘要（下一步串接活動獎品池時使用）。 */
export function ticketAwardPolicyHint(ticket: TicketDefinition): string {
  if (ticket.kind === "stored_value")
    return `percent_coupon + topUpOnly，amount=${ticket.payRate == null ? "?" : 100 - ticket.payRate}`;
  if (ticket.kind === "product")
    return `percent_coupon，amount=${ticket.payRate == null ? "?" : 100 - ticket.payRate}，oilPurchaseLimit=${ticket.usageLimit ?? "null（不限量）"}`;
  return `fixed_price，amount=${ticket.sessionPrice ?? "?"}，限 ${ticket.usageLimit ?? "不限"} 堂`;
}

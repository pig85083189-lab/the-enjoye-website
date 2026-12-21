/** 體驗價共用判斷（純函式，前後端共用；金額 NT$ 整數）。 */

export interface TrialPriceStatus {
  /** 這堂課是否開啟體驗價且有金額 */
  enabled: boolean;
  trialPriceMinor: number | null;
  originalPriceMinor: number | null;
  /** 全店共用總次數（每位客人） */
  totalLimit: number;
  used: number;
  remaining: number;
  /** 這位客人已體驗過這堂課 */
  alreadyTried: boolean;
  /** 結帳單目前已套體驗價單價 */
  applied: boolean;
  eligible: boolean;
  /** 不能選體驗價的白話原因；可選時為空字串 */
  reason: string;
}

export function trialPriceReason(input: {
  enabled: boolean;
  trialPriceMinor: number | null;
  totalLimit: number;
  remaining: number;
  alreadyTried: boolean;
}): string {
  if (!input.enabled || input.trialPriceMinor == null) {
    return "這堂課尚未開啟體驗價，只能原價結帳。";
  }
  if (input.alreadyTried) {
    return "這位客人已體驗過這堂課，只能原價結帳。";
  }
  if (input.totalLimit <= 0) {
    return "尚未設定全店體驗總次數，請先到服務項目頁上方設定。";
  }
  if (input.remaining <= 0) {
    return `體驗次數已用完（共 ${input.totalLimit} 次），只能原價結帳。`;
  }
  return "";
}

export function buildTrialPriceStatus(input: {
  enabled: boolean;
  trialPriceMinor: number | null;
  originalPriceMinor: number | null;
  totalLimit: number;
  used: number;
  remaining: number;
  alreadyTried: boolean;
  currentUnitPriceMinor: number | null;
}): TrialPriceStatus {
  const reason = trialPriceReason(input);
  const applied =
    input.enabled &&
    input.trialPriceMinor != null &&
    input.currentUnitPriceMinor === input.trialPriceMinor &&
    input.trialPriceMinor !== input.originalPriceMinor;
  return {
    enabled: input.enabled,
    trialPriceMinor: input.trialPriceMinor,
    originalPriceMinor: input.originalPriceMinor,
    totalLimit: input.totalLimit,
    used: input.used,
    remaining: input.remaining,
    alreadyTried: input.alreadyTried,
    applied,
    eligible: reason === "",
    reason,
  };
}

/** 資料庫錯誤代碼 → 白話（顯示在結帳按鈕旁，不收款）。 */
export function trialPriceErrorMessage(raw: string): string {
  if (raw.includes("trial_price_quota_exhausted")) {
    return "體驗次數已用完，只能原價結帳，先不要收款。";
  }
  if (raw.includes("trial_price_already_tried")) {
    return "這位客人已體驗過這堂課，只能原價結帳，先不要收款。";
  }
  if (raw.includes("trial_price_not_available")) {
    return "這堂課體驗價已關閉或未設定金額，請改原價結帳，先不要收款。";
  }
  if (raw.includes("trial_price_amount_mismatch")) {
    return "結帳金額與體驗價不符，請改回原價再重新選體驗價，先不要收款。";
  }
  if (raw.includes("trial_checkout_not_found") || raw.includes("trial_transaction_not_found")) {
    return "找不到結帳資料，請重新整理後再試，先不要收款。";
  }
  if (raw.includes("沒有權限")) return "沒有權限結帳";
  if (raw.includes("資料已更新")) return "資料已更新，請重新整理後再試";
  return "體驗價結帳未完成，請重新整理後再試，先不要收款。";
}

export function parseTrialTotalLimit(value: unknown): number | null {
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    value = Number(value.trim());
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  if (value < 0 || value > 999) return null;
  return value;
}

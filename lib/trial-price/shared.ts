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
  /** A+B 體驗套餐 */
  isTrialPackage: boolean;
  /** 套餐包含課程名稱（A、B 順序）；非套餐為空陣列 */
  componentNames: string[];
  /** 套餐包含課程設定失效（少於兩堂啟用中的非套餐主課程） */
  componentsInvalid: boolean;
}

/** 後台體驗套餐列表一筆（server route 回傳）。 */
export interface TrialPackageSummary {
  /** services.app_id */
  serviceId: string;
  name: string;
  durationMinutes: number;
  priceMinor: number | null;
  trialPriceEnabled: boolean;
  trialPriceMinor: number | null;
  isActive: boolean;
  components: Array<{
    /** 主要課程為 services.app_id；加購課程為 addon:<booking_addons.id> */
    serviceId: string;
    kind: "service" | "addon";
    name: string;
    durationMinutes: number;
    priceMinor: number | null;
    isActive: boolean;
    isTrialPackage: boolean;
  }>;
}

export function trialPriceReason(input: {
  enabled: boolean;
  trialPriceMinor: number | null;
  totalLimit: number;
  remaining: number;
  alreadyTried: boolean;
  isTrialPackage?: boolean;
  componentNames?: string[];
  triedComponentNames?: string[];
  componentsInvalid?: boolean;
}): string {
  if (!input.enabled || input.trialPriceMinor == null) {
    return input.isTrialPackage
      ? "這個體驗套餐尚未開啟體驗價，只能原價結帳。"
      : "這堂課尚未開啟體驗價，只能原價結帳。";
  }
  if (input.isTrialPackage && input.componentsInvalid) {
    return "這個體驗套餐包含的課程設定不完整（需要兩堂啟用中的課程（主要或加購）），請先到服務項目→體驗套餐修正，只能原價結帳。";
  }
  if (input.alreadyTried) {
    const tried = (input.triedComponentNames ?? []).filter(Boolean);
    if (input.isTrialPackage && tried.length > 0) {
      return `這位客人已體驗過包含的「${tried.join("、")}」，這個套餐只能原價結帳。`;
    }
    return input.isTrialPackage
      ? "這位客人已體驗過這個套餐，只能原價結帳。"
      : "這位客人已體驗過這堂課，只能原價結帳。";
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
  isTrialPackage?: boolean;
  componentNames?: string[];
  triedComponentNames?: string[];
  componentsInvalid?: boolean;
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
    isTrialPackage: input.isTrialPackage === true,
    componentNames: input.componentNames ?? [],
    componentsInvalid: input.componentsInvalid === true,
  };
}

/**
 * 資料庫錯誤代碼 → 白話（顯示在結帳按鈕旁，不收款）。
 * code 為 PostgREST 錯誤碼（如 PGRST202 = 找不到 RPC）。
 */
export function trialPriceErrorMessage(raw: string, code?: string | null): string {
  // 修復 SQL 未跑：4 參數版 settle_checkout_with_trial 不存在，fail-closed。
  if (
    code === "PGRST202" ||
    /could not find the function/i.test(raw) ||
    (raw.includes("settle_checkout_with_trial") &&
      /schema cache|does not exist|not found/i.test(raw))
  ) {
    return "體驗價結帳修復尚未完成，先不要收款，請通知主管跑修復 SQL（Booking 專案），跑完重新整理再結帳。";
  }
  if (raw.includes("trial_checkout_actor_not_authorized")) {
    return "目前登入帳號在這家店沒有可結帳的員工身分或角色，請確認登入帳號與分店範圍，或請主管檢查員工設定，先不要收款。";
  }
  if (raw.includes("trial_package_components_invalid")) {
    return "這個體驗套餐包含的課程設定不完整（需要兩堂啟用中的課程（主要或加購）），請先到服務項目→體驗套餐修正，只能原價結帳，先不要收款。";
  }
  if (raw.includes("trial_price_quota_exhausted")) {
    return "體驗次數已用完，只能原價結帳，先不要收款。";
  }
  if (raw.includes("trial_price_already_tried")) {
    return "這位客人已體驗過這堂課（或套餐包含的課程），只能原價結帳，先不要收款。";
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
  if (raw.includes("沒有權限")) {
    return "結帳權限驗證未通過：請確認目前登入帳號是這家店可結帳的員工角色、且在這家分店範圍內；若帳號與分店都正確，請通知主管檢查員工設定，先不要收款。";
  }
  if (code === "23505") {
    return "結帳單尚未完成，但可能已收款或已體驗過這堂課（或套餐包含的課程）。請先查交易紀錄與儲值餘額確認，先不要重複收款，也不要作廢已收款紀錄。";
  }
  if (raw.includes("資料已更新")) return "結帳資料剛被更新，尚未收款。請重新確認金額與付款方式後再按確認收款。";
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

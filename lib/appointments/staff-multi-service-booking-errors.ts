const messages = {
  ORIGIN_DENIED: "預約請求來源未通過驗證，請重新整理後再試。",
  UNAUTHORIZED: "登入已失效，請重新登入後再建立預約。",
  SCOPE_DENIED: "您沒有權限在此分店建立預約。",
  TOO_LARGE: "預約內容過長，請縮短備註後再試。",
  INVALID_INPUT: "請核對開始時間、課程、加購及備註格式。",
  LOCATION_UNAVAILABLE: "找不到此分店，請重新選擇。",
  CUSTOMER_UNAVAILABLE: "顧客資料未啟用或無法唯一對應，請重新選擇顧客。",
  SERVICE_UNAVAILABLE: "部分課程已停用、價格或時間未設定，或總課程時間超過 480 分鐘。",
  ADDON_UNAVAILABLE: "部分加購不適用、已停用，或課程與加購合計超過 480 分鐘。",
  STAFF_SERVICE_NOT_QUALIFIED: "這位美容師無法提供其中一項課程，請調整課程或改選美容師。",
  STAFF_MEMBERSHIP_UNVERIFIED: "無法確認這位美容師在此分店的有效身分，請重新選擇。",
  STAFF_TIME_CONFLICT: "此時段美容師已有預約，請改選時間。",
  STAFF_BREAK_OR_LEAVE: "此預約與美容師的休息或排休時段重疊，請改選時間。",
  LEGACY_LEAVE_UNVERIFIED: "此時段有尚待確認的排休，請改選時間。",
  STAFF_RECURRING_BREAK: "此預約與美容師的固定休息時段重疊，請改選時間。",
  SLOT_OUTSIDE_SUPPORTED_SCHEDULE: "多項服務預約須整點或半點開始，並在同一天結束。",
  WORKING_HOURS_AMBIGUOUS: "此日班表缺少或有重複設定，請先核對班表。",
  OUTSIDE_STAFF_WORKING_HOURS: "課程及加購的完整時間超出美容師班表，請改選時段。",
  CALENDAR_DISPLAY_UNVERIFIED: "無法確認顧客或美容師的顯示名稱，請核對資料。",
  INVALID_BOOKING_INPUT: "請選擇 61 天內尚未開始的時段，並確認課程資料。",
  INVALID_ADDONS: "加購資料無效，請重新選擇。",
  IDEMPOTENCY_KEY_REUSED: "此預約識別碼已有不同內容，請先查看行事曆確認原預約。",
  IDEMPOTENCY_ADDONS_MISMATCH: "原預約的加購已變更，請先查看行事曆確認。",
  IDEMPOTENCY_SERVICES_MISMATCH: "原預約的課程已變更，請先查看行事曆確認。",
  BOOKING_UNAVAILABLE: "尚無法確認預約結果，請保留原內容再試一次。",
  BOOKING_BEFORE_OPEN: "上班日 10:00 開始接客，請選 10:00 之後的時間。",
  BOOKING_AFTER_LAST_START: "最後接客 19:00，預約最晚 19:00 開始，請改選較早的時間。",
  BOOKING_END_AFTER_CLOSE: "課程加 30 分鐘緩衝要在 20:30 前結束，請改選較早的時間或較短的課程。",
  BOOKING_NO_OVERTIME: "這位美容師這天已標記不加班，晚間時段不可預約，請改選較早的時間或其他美容師。",
  BOOKING_BUFFER_CONFLICT: "與其他預約太接近：每筆預約後要留 30 分鐘緩衝，請改選時間。",
  STAFF_DAY_OFF_OR_LEAVE: "這天是休假日，整天不可預約，也不能加班。請改選其他日期或美容師。",
} as const;

export type StaffMultiServiceBookingErrorCode = keyof typeof messages;

export function isStaffMultiServiceBookingErrorCode(code: unknown): code is StaffMultiServiceBookingErrorCode {
  return typeof code === "string" && Object.hasOwn(messages, code);
}

export class StaffMultiServiceBookingError extends Error {
  constructor(readonly code: StaffMultiServiceBookingErrorCode) {
    super(messages[code]);
  }
}

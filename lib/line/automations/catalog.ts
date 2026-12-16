import type {
  LineAutomationDefinition,
  LineAutomationId,
  LineAutomationTab,
  LineAutomationTemplateCard,
} from "./types";

export const LINE_AUTOMATION_TABS: ReadonlyArray<{
  id: LineAutomationTab;
  label: string;
}> = [
  { id: "overview", label: "通知管理" },
  { id: "appointment_reminder", label: "預約提醒" },
  { id: "birthday_greeting", label: "生日祝福" },
  { id: "holiday_greeting", label: "節慶祝福" },
  { id: "satisfaction_survey", label: "滿意度調查" },
  { id: "coupon_expiry", label: "優惠券到期提醒" },
  { id: "history", label: "發送紀錄" },
];

export const LINE_AUTOMATION_CATALOG: readonly LineAutomationDefinition[] = [
  {
    id: "appointment_reminder",
    title: "預約提醒",
    tabLabel: "預約提醒",
    badge: "建置啟用中",
    description: "預約前自動提醒客人到店",
    icon: "calendar",
    timings: [
      { id: "day_before_morning", label: "預約前1天 上午", builtin: true },
      { id: "hours_before_3", label: "預約前3小時", builtin: true },
    ],
    defaultTimingIds: ["day_before_morning", "hours_before_3"],
    addTimingLabel: "+ 新增提醒時間",
    previewTitle: "預約提醒範本",
    // Editable variables are rendered per appointment at send time;
    // balance variables read that customer's own Finance balances
    // (unknown = whole line hidden, known zero = NT$0 / 0 堂 / 0 張);
    // the confirm buttons below the text ask 時間方便前來嗎？是／否.
    demoTemplate: [
      "{{顧客姓名}}您好😊",
      "{{相對日期}}您有預約，時間方便前來嗎？",
      "",
      "📅預約時間：{{預約日期}} {{預約時間}}",
      "📍課程項目：{{課程}}",
      "💆美容師：{{美容師}}",
      "💰儲值餘額：{{儲值餘額}}",
      "🎟️套票剩餘：{{套票剩餘堂數}}",
      "🎁優惠券：{{優惠券張數}}",
      "{{店名}}",
      "",
      "請按下方「方便前來」或「不方便，需改期」回覆我們，謝謝❤️",
    ].join("\n"),
    quickReplies: [
      { id: "yes", label: "方便前來" },
      { id: "no", label: "不方便，需改期" },
    ],
    setupHint:
      "預約提醒已接上正式發送：開關開啟後，依店家正式發送設定在預約前1天上午與前3小時發送，客人可用是／否按鈕回覆。",
    templateVariables: [],
    sendLive: true,
  },
  {
    id: "birthday_greeting",
    title: "生日祝福",
    tabLabel: "生日祝福",
    badge: "提升回訪",
    description: "客人生日當天送上祝福",
    icon: "cake",
    timings: [
      { id: "birthday_morning", label: "生日當天早上 10:00", builtin: true },
      { id: "days_before_3", label: "提前3天早上 10:00", builtin: true },
    ],
    defaultTimingIds: ["birthday_morning"],
    addTimingLabel: "+ 新增提醒時間",
    previewTitle: "生日祝福範本",
    demoTemplate: [
      "{{顧客姓名}}您好🎂",
      "生日快樂！",
      "",
      "{{店名}}為您準備了生日專屬優惠，",
      "歡迎預約回來享受屬於您的放鬆時光。",
      "",
      "祝您天天美麗、心情愉快 💐",
    ].join("\n"),
    quickReplies: [
      { id: "book", label: "我要預約" },
      { id: "thanks", label: "謝謝" },
      { id: "contact", label: "聯絡我們" },
    ],
    setupHint:
      "資料來源：顧客資料裡的生日（沒有填生日或未綁定 LINE 的客人不會收到）。已接上正式發送：開關開啟後，依店家正式發送設定在生日當天早上 10:00 發送。",
    templateVariables: [
      { token: "{{顧客姓名}}", label: "顧客姓名", previewValue: "小美" },
      { token: "{{店名}}", label: "店名", previewValue: "THE ENJOYE" },
    ],
    sendLive: true,
  },
  {
    id: "holiday_greeting",
    title: "節慶祝福",
    tabLabel: "節慶祝福",
    badge: null,
    description: "重要節日維持品牌溫度",
    icon: "party",
    timings: [
      { id: "cny", label: "春節早上 10:00", builtin: true },
      { id: "mid_autumn", label: "中秋節早上 10:00", builtin: true },
      { id: "christmas", label: "聖誕節早上 10:00", builtin: true },
    ],
    defaultTimingIds: ["cny"],
    addTimingLabel: "+ 新增節日",
    previewTitle: "節慶祝福範本",
    demoTemplate: [
      "{{顧客姓名}}您好，{{節日名稱}}快樂 🧧",
      "",
      "感謝您一直以來的支持與信任。",
      "{{店名}}祝您平安順心、美麗常在。",
      "",
      "期待再與您見面。",
    ].join("\n"),
    quickReplies: [
      { id: "book", label: "我要預約" },
      { id: "thanks", label: "謝謝" },
    ],
    setupHint:
      "預設只開春節，避免同一份範本在每個節日重複打擾客人；可自行加選中秋、聖誕。已接上正式發送：節日日期由系統日期表維護（農曆逐年更新），缺日期該年不發；只發已綁定 LINE 的客人。",
    templateVariables: [
      { token: "{{顧客姓名}}", label: "顧客姓名", previewValue: "小美" },
      { token: "{{節日名稱}}", label: "節日名稱", previewValue: "新年" },
      { token: "{{店名}}", label: "店名", previewValue: "THE ENJOYE" },
    ],
    sendLive: true,
  },
  {
    id: "satisfaction_survey",
    title: "滿意度調查",
    tabLabel: "滿意度調查",
    badge: "提升服務品質",
    description: "課程結束後收集客人回饋",
    icon: "message",
    timings: [
      { id: "hours_after_2", label: "療程完成後2小時", builtin: true },
      { id: "days_after_1", label: "療程完成後1天", builtin: true },
    ],
    defaultTimingIds: ["hours_after_2"],
    addTimingLabel: "+ 新增提醒時間",
    previewTitle: "滿意度調查範本",
    demoTemplate: [
      "{{顧客姓名}}您好，感謝您今天來{{店名}} 🤍",
      "",
      "想請您花 30 秒告訴我們這次的體驗如何？",
      "直接回覆這則訊息就可以，您的回饋能幫助我們把服務做得更好。",
      "",
      "謝謝您 🙏",
    ].join("\n"),
    quickReplies: [
      { id: "good", label: "很滿意" },
      { id: "ok", label: "普通" },
      { id: "contact", label: "聯絡我們" },
    ],
    setupHint:
      "預設只在療程完成後2小時問一次，不會隔天再問第二次。已接上正式發送（只發已綁定 LINE 的客人）；客人回覆目前還不會自動收集統計（待確認），先請客人直接回覆訊息。",
    templateVariables: [
      { token: "{{顧客姓名}}", label: "顧客姓名", previewValue: "小美" },
      { token: "{{店名}}", label: "店名", previewValue: "THE ENJOYE" },
    ],
    sendLive: true,
  },
  {
    id: "coupon_expiry",
    title: "優惠券到期提醒",
    tabLabel: "優惠券到期提醒",
    badge: null,
    description: "優惠到期前提醒客人使用",
    icon: "percent",
    timings: [
      { id: "days_before_7", label: "到期前7天早上 10:00", builtin: true },
      { id: "days_before_3", label: "到期前3天早上 10:00", builtin: true },
      { id: "days_before_1", label: "到期前1天早上 10:00", builtin: true },
    ],
    defaultTimingIds: ["days_before_7", "days_before_1"],
    addTimingLabel: "+ 新增提醒時間",
    previewTitle: "優惠到期提醒範本",
    demoTemplate: [
      "{{顧客姓名}}您好🎁",
      "您有一張優惠券即將到期，",
      "到期日：{{優惠券到期日}}",
      "記得在期限前預約使用喔。",
      "",
      "如需安排時段，直接回覆此訊息即可。",
      "{{店名}}",
    ].join("\n"),
    quickReplies: [
      { id: "book", label: "我要預約" },
      { id: "later", label: "稍後再說" },
      { id: "contact", label: "聯絡我們" },
    ],
    setupHint:
      "預設到期前7天與前1天各提醒一次。已接上正式發送：到期日來自票券資料，沒有到期日的券不會提醒、也不會假造日期；只發已綁定 LINE 的客人。",
    templateVariables: [
      { token: "{{顧客姓名}}", label: "顧客姓名", previewValue: "小美" },
      { token: "{{優惠券到期日}}", label: "優惠券到期日", previewValue: "2027-01-31" },
      { token: "{{店名}}", label: "店名", previewValue: "THE ENJOYE" },
    ],
    sendLive: true,
  },
];

export const LINE_AUTOMATION_TEMPLATE_CARDS: readonly LineAutomationTemplateCard[] = [
  { id: "birthday_greeting", title: "Happy Birthday", caption: "生日祝福", accent: "#F3C6C4" },
  { id: "holiday_greeting", title: "新年快樂", caption: "節慶祝福", accent: "#E8B4B0" },
  { id: "satisfaction_survey", title: "溫暖評價", caption: "滿意度調查", accent: "#F1D4C8" },
  { id: "coupon_expiry", title: "優惠提醒", caption: "優惠券到期", accent: "#E7C8B8" },
];

export function lineAutomationById(
  id: LineAutomationId,
): LineAutomationDefinition {
  const found = LINE_AUTOMATION_CATALOG.find((item) => item.id === id);
  if (!found) {
    throw new Error(`Unknown LINE automation: ${id}`);
  }
  return found;
}

export function isLineAutomationId(value: string): value is LineAutomationId {
  return LINE_AUTOMATION_CATALOG.some((item) => item.id === value);
}

export function lineAutomationBuiltinTimingIds(
  automationType: string,
): readonly string[] | null {
  if (!isLineAutomationId(automationType)) return null;
  return lineAutomationById(automationType).timings.map((item) => item.id);
}

/**
 * LINE AI 客服 — pure domain rules (no DB, no network).
 *
 * Approved design (Jun, 2026-12-24):
 * - AI answers course / price / availability-inquiry / address questions only
 *   from backend data. Anything uncertain is handed to a human.
 * - Complaint / refund / body-condition / discount requests are caught by a
 *   keyword pre-filter BEFORE any AI call, answered with an apology-first
 *   handoff message, and pushed to bound managers on LINE.
 * - AI never gives discounts, never promises refunds, never guarantees
 *   efficacy, and never confirms a booking slot (supervisor review stays).
 * - Fail-closed: missing API key, AI error, unparseable or ungrounded AI
 *   output all become a polite handoff + manager notification. Prices are
 *   never invented: every NT$ amount in an AI reply must exist in the
 *   backend catalog handed to the prompt.
 */

export const LINE_AI_MODEL_DEFAULT = "claude-haiku-5-5";
export const LINE_AI_API_KEY_ENV = "ANTHROPIC_API_KEY";
export const LINE_AI_MODEL_ENV = "ANTHROPIC_MODEL";
/** Per-customer daily cap on AI replies; beyond it we hand off to a human. */
export const LINE_AI_MAX_REPLIES_PER_CUSTOMER_DAY = 50;
export const LINE_AI_REPLY_MAX_CHARS = 900;
export const LINE_AI_CUSTOMER_TEXT_MAX_CHARS = 1000;

export type LineAiCategory =
  | "course_price"
  | "store_info"
  | "booking"
  | "complaint"
  | "refund"
  | "body_condition"
  | "discount"
  | "non_text"
  | "unknown";

export type LineAiOutcome =
  | "AI_REPLIED"
  | "HANDOFF"
  | "REPLY_FAILED"
  | "SKIPPED_DISABLED"
  | "SKIPPED_STAFF"
  | "SKIPPED_OUTSIDE_HOURS";

export type LineAiSettings = {
  enabled: boolean;
  /** Taipei local "HH:MM" window in which AI may answer. */
  serviceStartTime: string;
  serviceEndTime: string;
  answerCourses: boolean;
  answerStoreInfo: boolean;
  answerAvailability: boolean;
  /** Booking intent always notifies a manager (supervisor confirms slots). */
  handoffOnBooking: boolean;
  storeAddress: string;
  storeHoursText: string;
  storePhone: string;
  toneExamples: string;
  /** Extra comma/newline separated keywords that force a handoff. */
  extraHandoffKeywords: string;
};

export const LINE_AI_DEFAULT_SETTINGS: LineAiSettings = {
  enabled: false,
  serviceStartTime: "10:00",
  serviceEndTime: "20:30",
  answerCourses: true,
  answerStoreInfo: true,
  answerAvailability: true,
  handoffOnBooking: true,
  storeAddress: "",
  storeHoursText: "",
  storePhone: "",
  toneExamples: "",
  extraHandoffKeywords: "",
};

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function normalizeLineAiSettings(
  raw: Partial<LineAiSettings> | null | undefined,
): LineAiSettings {
  const d = LINE_AI_DEFAULT_SETTINGS;
  const time = (v: unknown, fallback: string) =>
    typeof v === "string" && TIME_RE.test(v.trim()) ? v.trim() : fallback;
  const text = (v: unknown, max: number) =>
    typeof v === "string" ? v.trim().slice(0, max) : "";
  return {
    enabled: raw?.enabled === true,
    serviceStartTime: time(raw?.serviceStartTime, d.serviceStartTime),
    serviceEndTime: time(raw?.serviceEndTime, d.serviceEndTime),
    answerCourses: raw?.answerCourses !== false,
    answerStoreInfo: raw?.answerStoreInfo !== false,
    answerAvailability: raw?.answerAvailability !== false,
    handoffOnBooking: raw?.handoffOnBooking !== false,
    storeAddress: text(raw?.storeAddress, 300),
    storeHoursText: text(raw?.storeHoursText, 300),
    storePhone: text(raw?.storePhone, 60),
    toneExamples: text(raw?.toneExamples, 2000),
    extraHandoffKeywords: text(raw?.extraHandoffKeywords, 1000),
  };
}

/** Taipei local minutes-of-day for an instant (no Intl dependency on ICU data). */
export function taipeiMinutesOfDay(now: Date): number {
  const taipei = new Date(now.getTime() + 8 * 60 * 60_000);
  return taipei.getUTCHours() * 60 + taipei.getUTCMinutes();
}

function timeToMinutes(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
}

export function isWithinServiceHours(
  settings: Pick<LineAiSettings, "serviceStartTime" | "serviceEndTime">,
  now: Date,
): boolean {
  const start = timeToMinutes(settings.serviceStartTime);
  const end = timeToMinutes(settings.serviceEndTime);
  const cur = taipeiMinutesOfDay(now);
  if (start === end) return true; // equal bounds = all day, set deliberately
  if (start < end) return cur >= start && cur < end;
  return cur >= start || cur < end; // overnight window
}

/**
 * Guardrail pre-filter. Runs before any AI call. Order matters: a message
 * that is both a complaint and a refund request gets the apology-first
 * complaint handling.
 */
const GUARDRAILS: ReadonlyArray<{
  category: Extract<LineAiCategory, "complaint" | "refund" | "body_condition" | "discount">;
  keywords: readonly string[];
}> = [
  {
    category: "complaint",
    keywords: [
      "客訴", "投訴", "申訴", "不滿", "生氣", "火大", "態度差", "態度很差",
      "做壞", "弄傷", "受傷", "燙傷", "刮傷", "瘀青", "紅腫", "過敏反應",
      "沒效果", "沒有效", "騙人", "詐騙", "消保", "檢舉", "報警", "律師",
      "complaint", "complain",
    ],
  },
  {
    category: "refund",
    keywords: [
      "退款", "退費", "退錢", "退卡", "退儲值", "取消儲值", "退套票",
      "退訂", "refund",
    ],
  },
  {
    category: "body_condition",
    keywords: [
      "懷孕", "孕婦", "哺乳", "餵母奶", "手術", "開刀", "傷口", "疤痕",
      "過敏", "皮膚炎", "濕疹", "蕁麻疹", "癌症", "化療", "放療", "服藥",
      "吃藥", "藥物", "疼痛", "很痛", "腫起來", "發炎", "感染", "發燒",
      "醫生說", "診斷", "生理期", "月經", "經期", "血壓", "糖尿病",
      "心臟病", "癲癇", "凝血", "抗凝血", "植入物", "填充物", "玻尿酸",
      "肉毒", "雷射後", "術後",
    ],
  },
  {
    category: "discount",
    keywords: [
      "折扣", "打折", "便宜一點", "便宜些", "殺價", "優惠價", "特價",
      "送我", "免費送", "可以少算", "算便宜", "discount",
    ],
  },
];

export function classifyGuardrail(
  text: string,
  extraHandoffKeywords = "",
): { category: LineAiCategory; matched: string } | null {
  const haystack = text.toLowerCase();
  for (const rule of GUARDRAILS) {
    for (const keyword of rule.keywords) {
      if (haystack.includes(keyword.toLowerCase())) {
        return { category: rule.category, matched: keyword };
      }
    }
  }
  for (const keyword of extraHandoffKeywords.split(/[,，\n]/)) {
    const k = keyword.trim().toLowerCase();
    if (k && haystack.includes(k)) return { category: "unknown", matched: k };
  }
  return null;
}

/** Lightweight intent hints used only for deterministic fail-closed checks. */
export function looksLikeAddressQuestion(text: string): boolean {
  return /地址|在哪|怎麼去|怎麼走|停車|捷運|公車|地圖|address/i.test(text);
}
export function looksLikeBookingQuestion(text: string): boolean {
  return /預約|空位|有位子|有位置|可以約|想約|booking|預定|訂位/i.test(text);
}
export function looksLikePriceQuestion(text: string): boolean {
  return /價格|價錢|多少錢|費用|收費|課程|療程|價目|price/i.test(text);
}

export const LINE_AI_HANDOFF_MESSAGES: Record<string, string> = {
  complaint:
    "真的很抱歉造成您的不愉快，謝謝您願意告訴我們。我們已經通知主管，主管會親自了解並回覆您，請您稍候一下。",
  refund:
    "收到您的需求，先跟您說聲抱歉。退款需要由主管確認處理，我們已經通知主管，會盡快回覆您，請您稍候。",
  body_condition:
    "謝謝您先告訴我們。身體狀況需要由專人確認是否適合，我們已經通知主管，會由真人回覆您，請您稍候。",
  discount:
    "謝謝您的詢問。店內優惠以現場活動與票券為準，我先幫您轉給真人確認，主管會回覆您適合的方案，請您稍候。",
  booking:
    "收到，謝謝您。預約時段需要主管確認，我已經幫您轉給主管，確認後會回覆您，請您稍候。",
  non_text:
    "收到您的訊息。這個內容需要由真人確認，我們已經通知主管，會盡快回覆您，請您稍候。",
  unknown:
    "謝謝您的訊息。這個問題我先幫您轉給真人確認，主管會回覆您，請您稍候。",
  outside_hours:
    "謝謝您的訊息，現在是我們的休息時間。我們已經通知主管，營業時間內會盡快回覆您。",
  ai_unavailable:
    "謝謝您的訊息。目前客服系統忙碌中，我先幫您轉給真人，主管會回覆您，請您稍候。",
};

export function handoffMessageFor(category: LineAiCategory): string {
  return LINE_AI_HANDOFF_MESSAGES[category] ?? LINE_AI_HANDOFF_MESSAGES.unknown;
}

export type LineAiCatalogItem = {
  name: string;
  /** NT$ integer (price_minor in Booking services). Null = price not set. */
  priceTwd: number | null;
  /** First-trial price (trial_price_minor) when trial enabled; else null. */
  trialPriceTwd: number | null;
  durationMinutes: number | null;
  category: string | null;
};

export type LineAiCallResultLike =
  | { ok: true; text: string; model: string }
  | { ok: false; reason: string; model: string };

export type LineAiHistoryTurn = { customerText: string; replyText: string };

/** Staff-taught reply example: customer question + how staff would reply. */
export type LineAiReplyExample = { customerText: string; staffReply: string };
export const LINE_AI_MAX_PROMPT_EXAMPLES = 10;
export const LINE_AI_EXAMPLE_TEXT_MAX_CHARS = 500;

export function normalizeLineAiReplyExamples(
  raw: Array<Partial<LineAiReplyExample>> | null | undefined,
): LineAiReplyExample[] {
  if (!Array.isArray(raw)) return [];
  const out: LineAiReplyExample[] = [];
  for (const row of raw) {
    const customerText = typeof row?.customerText === "string"
      ? row.customerText.trim().slice(0, LINE_AI_EXAMPLE_TEXT_MAX_CHARS) : "";
    const staffReply = typeof row?.staffReply === "string"
      ? row.staffReply.trim().slice(0, LINE_AI_EXAMPLE_TEXT_MAX_CHARS) : "";
    if (customerText && staffReply) out.push({ customerText, staffReply });
    if (out.length >= LINE_AI_MAX_PROMPT_EXAMPLES) break;
  }
  return out;
}

export function buildLineAiSystemPrompt(input: {
  settings: LineAiSettings;
  catalog: LineAiCatalogItem[];
  examples?: LineAiReplyExample[];
}): string {
  const { settings, catalog } = input;
  const examples = normalizeLineAiReplyExamples(input.examples);
  const lines: string[] = [
    "你是美容 SPA 店家的 LINE 客服助理，用繁體中文、親切簡短地回覆客人。",
    "你只能根據下方「店家資料」回答。資料裡沒有的，一律不要猜測、不要編造。",
    "價格只能引用店家資料裡的金額；資料沒有價格就說需要真人確認。",
    "課程有首次體驗價時，報價要同時講原價與首次體驗價；沒有體驗價的課程不要編造體驗價。客人能不能用體驗價、剩餘次數以會員系統顯示為準，不要保證一定可用。",
    "不提供折扣、不承諾退款、不保證療效、不做醫療判斷。",
    "預約：只能詢問客人想做的課程與希望的日期時段，並說明時段需由主管確認；絕對不能說已經預約成功或保證有空位。",
    "客訴、退款、身體狀況、折扣要求：一律轉真人（confident=false）。",
    "回覆長度控制在 200 字以內，一次只回答客人問的事。",
  ];
  if (settings.toneExamples) {
    lines.push(`語氣範例（模仿語氣即可，不要複製裡面的價格或承諾）：\n${settings.toneExamples}`);
  }
  if (examples.length) {
    lines.push(
      "店家教的回覆範例（客人問類似問題時，參考這種語氣與寫法；範例裡的價格、活動、承諾都不可複製，價格一律以下方店家資料為準）：",
    );
    for (const ex of examples) {
      lines.push(`客人問：${ex.customerText}\n我們會這樣回：${ex.staffReply}`);
    }
  }
  lines.push("--- 店家資料（唯一可信來源）---");
  if (settings.answerCourses && catalog.length) {
    lines.push("課程與價格（後台資料）：");
    for (const item of catalog) {
      const price = item.priceTwd === null ? "價格需真人確認" : `原價 NT$${item.priceTwd.toLocaleString("en-US")}`;
      const trial = item.trialPriceTwd === null || item.trialPriceTwd === undefined ? "" : `，首次體驗價 NT$${item.trialPriceTwd.toLocaleString("en-US")}（能否使用與剩餘次數以會員系統顯示為準）`;
      const duration = item.durationMinutes ? `，約 ${item.durationMinutes} 分鐘` : "";
      const category = item.category ? `（${item.category}）` : "";
      lines.push(`- ${item.name}${category}：${price}${trial}${duration}`);
    }
  } else {
    lines.push("課程與價格：目前沒有可提供的資料，相關問題請轉真人。");
  }
  if (settings.answerStoreInfo) {
    if (settings.storeAddress) lines.push(`店家地址：${settings.storeAddress}`);
    if (settings.storeHoursText) lines.push(`營業時間：${settings.storeHoursText}`);
    if (settings.storePhone) lines.push(`聯絡電話：${settings.storePhone}`);
    if (!settings.storeAddress && !settings.storeHoursText && !settings.storePhone) {
      lines.push("地址／營業時間：目前沒有可提供的資料，相關問題請轉真人。");
    }
  }
  lines.push(`AI 服務時間：${settings.serviceStartTime}–${settings.serviceEndTime}（台北時間）`);
  lines.push(
    '輸出格式：只輸出一個 JSON 物件，不要加任何其他文字：{"reply":"給客人的回覆","confident":true,"intent":"course_price|store_info|booking|other"}。' +
      "只要資料不足、不確定、或屬於轉真人情況，confident 必須是 false，reply 寫一句禮貌的轉真人說明即可。",
  );
  return lines.join("\n");
}

export type LineAiParsedReply = {
  reply: string;
  confident: boolean;
  intent: LineAiCategory;
};

export function parseLineAiReply(raw: string): LineAiParsedReply | null {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as Record<string, unknown>;
  const reply = typeof row.reply === "string" ? row.reply.trim() : "";
  if (!reply || reply.length > LINE_AI_REPLY_MAX_CHARS) return null;
  const intentRaw = typeof row.intent === "string" ? row.intent : "other";
  const intent: LineAiCategory =
    intentRaw === "course_price" || intentRaw === "store_info" || intentRaw === "booking"
      ? intentRaw
      : "unknown";
  return { reply, confident: row.confident === true, intent };
}

/** Phrases an AI reply must never contain (discount / refund / efficacy / booking promise). */
const FORBIDDEN_REPLY_PATTERNS: readonly RegExp[] = [
  /保證(有效|見效|改善|瘦|白)/,
  /一定(會|能)(好|改善|瘦|有效)/,
  /療效保證/,
  /退款給您|退給您|會退款|保證退款/,
  /給您(折扣|優惠)|幫您打折|算您便宜/,
  /\d+\s*折/,
  /預約成功|已幫您預約|幫您保留(時段|位子|位置)|確定有空位|保證有位/,
];

export function findForbiddenReplyPhrase(reply: string): string | null {
  for (const pattern of FORBIDDEN_REPLY_PATTERNS) {
    const match = reply.match(pattern);
    if (match) return match[0];
  }
  return null;
}

/**
 * Price grounding: every amount that looks like money (NT$1,200 / $1200 /
 * 1200元) must be one of the catalog prices. Returns the offending amount.
 */
export function findUngroundedPrice(
  reply: string,
  catalog: LineAiCatalogItem[],
): number | null {
  const allowed = new Set(
    catalog
      .flatMap((i) => [i.priceTwd, i.trialPriceTwd])
      .filter((v): v is number => v !== null && v !== undefined),
  );
  const pattern = /(?:NT\$|\$)\s*([\d,]+)|([\d,]+)\s*元/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(reply)) !== null) {
    const amount = Number((match[1] ?? match[2]).replace(/,/g, ""));
    if (Number.isFinite(amount) && !allowed.has(amount)) return amount;
  }
  return null;
}

export type LineAiValidation =
  | { ok: true }
  | { ok: false; reason: string };

export function validateLineAiReply(
  parsed: LineAiParsedReply,
  catalog: LineAiCatalogItem[],
): LineAiValidation {
  if (!parsed.confident) return { ok: false, reason: "ai_not_confident" };
  const forbidden = findForbiddenReplyPhrase(parsed.reply);
  if (forbidden) return { ok: false, reason: `forbidden_phrase:${forbidden}` };
  const ungrounded = findUngroundedPrice(parsed.reply, catalog);
  if (ungrounded !== null) return { ok: false, reason: `ungrounded_price:${ungrounded}` };
  return { ok: true };
}

/** Extract message events (text + non-text) with reply tokens from a webhook payload. */
export type LineAiWebhookEvent = {
  eventId: string | null;
  isRedelivery: boolean;
  userId: string | null;
  replyToken: string | null;
  messageType: string | null;
  text: string | null;
};

export function extractLineAiWebhookEvents(payload: unknown): LineAiWebhookEvent[] {
  if (!payload || typeof payload !== "object") return [];
  const events = (payload as { events?: unknown }).events;
  if (!Array.isArray(events)) return [];
  const out: LineAiWebhookEvent[] = [];
  for (const event of events) {
    const row = event && typeof event === "object" ? (event as Record<string, unknown>) : {};
    if (row.type !== "message") continue;
    const source = row.source && typeof row.source === "object"
      ? (row.source as Record<string, unknown>) : {};
    if (source.type !== "user") continue;
    const message = row.message && typeof row.message === "object"
      ? (row.message as Record<string, unknown>) : {};
    const delivery = row.deliveryContext && typeof row.deliveryContext === "object"
      ? (row.deliveryContext as Record<string, unknown>) : {};
    out.push({
      eventId: typeof row.webhookEventId === "string" ? row.webhookEventId : null,
      isRedelivery: delivery.isRedelivery === true,
      userId: typeof source.userId === "string" ? source.userId : null,
      replyToken: typeof row.replyToken === "string" ? row.replyToken : null,
      messageType: typeof message.type === "string" ? message.type : null,
      text: typeof message.text === "string" ? message.text : null,
    });
  }
  return out;
}

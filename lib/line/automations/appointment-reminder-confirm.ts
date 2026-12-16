/**
* Appointment reminder "方便前來嗎？是／否" confirm flow (pure core).
*
* The reminder itself stays in preview mode: nothing here sends LINE.
* Sending is gated server-side by an explicit env switch (default closed)
* plus the store's own appointment_reminder rule switch, and the customer
* answer is only recorded through the Booking RPC in
* supabase/appointment_reminder_confirm.review.sql (not yet executed).
* Postback data carries only the appointment id; identity is re-verified
* server-side from the bound LINE user, never trusted from the payload.
*/

export const APPOINTMENT_REMINDER_PUSH_OPEN_ENV =
"BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_OPEN";
export const APPOINTMENT_REMINDER_PUSH_ORG_ENV =
"BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_ORG";
export const RECORD_APPOINTMENT_REMINDER_RESPONSE_RPC =
"record_appointment_reminder_response";

export const APPOINTMENT_REMINDER_YES_LABEL = "方便前來";
export const APPOINTMENT_REMINDER_NO_LABEL = "不方便，需改期";
export const APPOINTMENT_REMINDER_QUESTION = "時間方便前來嗎？";

/** Variables a store can put in the editable reminder template. */
export const APPOINTMENT_REMINDER_TEMPLATE_VARIABLES = [
{ token: "{{顧客姓名}}", label: "顧客姓名"},
{ token: "{{相對日期}}", label: "相對日期（今天／明天）"},
{ token: "{{預約日期}}", label: "預約日期"},
{ token: "{{預約時間}}", label: "預約時間"},
{ token: "{{課程}}", label: "課程"},
{ token: "{{美容師}}", label: "美容師（沒有時整行不顯示）"},
{ token: "{{店名}}", label: "店名（沒有時整行不顯示）"},
{ token: "{{儲值餘額}}", label: "儲值餘額（客人本人；有餘額才顯示，0 或查不到整行不顯示）"},
{ token: "{{套票剩餘堂數}}", label: "套票剩餘堂數（客人本人；有剩餘才顯示，0 或查不到整行不顯示）"},
{ token: "{{優惠券張數}}", label: "優惠券張數（客人本人未使用票券；有票券才顯示，0 或查不到整行不顯示）"},
] as const;

/** Balance variables read Finance at send time; only queried when used. */
export const APPOINTMENT_REMINDER_BALANCE_VARIABLE_TOKENS = [
"{{儲值餘額}}", "{{套票剩餘堂數}}", "{{優惠券張數}}",
"{{stored_value_balance}}", "{{package_sessions_remaining}}",
"{{coupon_count}}",
] as const;

export function templateUsesReminderBalances(template: string): boolean {
return /\{\{\s*(儲值餘額|套票剩餘堂數|優惠券張數|stored_value_balance|package_sessions_remaining|coupon_count)\s*\}\}/.test(template);
}

/**
* One customer's own balances, resolved server-side from Finance.
* null = unknown (identity unresolved / query failed / truncated):
* the template line is dropped, never shown as a fake 0.
* Only a positive balance renders; zero, negative and unknown all drop
* the template line (store decision: 有餘額才顯示).
*/
export type AppointmentReminderBalances = {
storedValueBalanceMinor: number | null;
packageSessionsRemaining: number | null;
couponCount: number | null;
};

export const UNKNOWN_REMINDER_BALANCES: AppointmentReminderBalances = {
storedValueBalanceMinor: null,
packageSessionsRemaining: null,
couponCount: null,
};

export function formatStoredValueBalance(minor: number | null): string {
if (minor == null || !Number.isSafeInteger(minor) || minor <= 0) return "";
return `NT$${minor.toLocaleString("en-US")}`;
}

export function formatPackageSessionsRemaining(sessions: number | null): string {
if (sessions == null || !Number.isSafeInteger(sessions) || sessions <= 0) return "";
return `${sessions.toLocaleString("en-US")} 堂`;
}

export function formatCouponCount(count: number | null): string {
if (count == null || !Number.isSafeInteger(count) || count <= 0) return "";
return `${count.toLocaleString("en-US")} 張`;
}

export const APPOINTMENT_REMINDER_DEFAULT_TEMPLATE = [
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
].join("\n");

export type AppointmentReminderTemplateVars = {
customerName: string;
relativeDayLabel: string;
appointmentDate: string;
appointmentTime: string;
serviceName: string;
staffName: string;
storeName: string;
storedValueBalance: string;
packageSessionsRemaining: string;
couponCount: string;
};

const VARIABLE_ALIASES: Record<string, keyof AppointmentReminderTemplateVars> = {
"顧客姓名": "customerName",
customer_name: "customerName",
"相對日期": "relativeDayLabel",
relative_day: "relativeDayLabel",
"預約日期": "appointmentDate",
appointment_date: "appointmentDate",
"預約時間": "appointmentTime",
appointment_time: "appointmentTime",
"課程": "serviceName",
service_name: "serviceName",
"美容師": "staffName",
staff_name: "staffName",
"店名": "storeName",
store_name: "storeName",
"儲值餘額": "storedValueBalance",
stored_value_balance: "storedValueBalance",
"套票剩餘堂數": "packageSessionsRemaining",
package_sessions_remaining: "packageSessionsRemaining",
"優惠券張數": "couponCount",
coupon_count: "couponCount",
};

/**
* Render the store-edited template. A line whose variable has no value
* (e.g. no beautician assigned yet) is dropped entirely instead of
* showing a blank label. Unknown {{...}} tokens are left untouched so a
* typo stays visible in preview instead of silently vanishing.
*/
export function renderAppointmentReminderTemplate(
template: string,
vars: AppointmentReminderTemplateVars,
): string {
const source = template.trim()? template: APPOINTMENT_REMINDER_DEFAULT_TEMPLATE;
const lines = source.split("\n").flatMap((line) => {
let missing = false;
const rendered = line.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (whole, rawKey: string) => {
const key = VARIABLE_ALIASES[rawKey.trim()];
if (!key) return whole;
const value = vars[key].trim();
if (!value) missing = true;
return value;
});
return missing? []: [rendered];
});
return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function taipeiYmd(date: Date): string {
return new Intl.DateTimeFormat("en-CA", {
timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
}).format(date);
}

/** 今天／明天／後天 relative to Asia/Taipei, otherwise the plain date. */
export function reminderRelativeDayLabel(startsAt: string, now: Date = new Date()): string {
const start = new Date(startsAt);
if (!Number.isFinite(start.getTime())) return "";
const diffDays = Math.round(
(Date.parse(`${taipeiYmd(start)}T00:00:00Z`) - Date.parse(`${taipeiYmd(now)}T00:00:00Z`))
/ 86_400_000,
);
if (diffDays === 0) return "今天";
if (diffDays === 1) return "明天";
if (diffDays === 2) return "後天";
return formatReminderDate(startsAt);
}

export function formatReminderDate(startsAt: string): string {
const start = new Date(startsAt);
if (!Number.isFinite(start.getTime())) return "";
return new Intl.DateTimeFormat("zh-TW", {
timeZone: "Asia/Taipei", year: "numeric", month: "numeric", day: "numeric",
weekday: "short",
}).format(start);
}

export function formatReminderTime(startsAt: string): string {
const start = new Date(startsAt);
if (!Number.isFinite(start.getTime())) return "";
return new Intl.DateTimeFormat("zh-TW", {
timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false,
}).format(start);
}

export function appointmentReminderTemplateVars(input: {
customerName: string;
serviceName: string;
staffName: string;
storeName: string;
startsAt: string;
now?: Date;
balances?: AppointmentReminderBalances;
}): AppointmentReminderTemplateVars {
return {
customerName: input.customerName.trim() || "您好",
relativeDayLabel: reminderRelativeDayLabel(input.startsAt, input.now),
appointmentDate: formatReminderDate(input.startsAt),
appointmentTime: formatReminderTime(input.startsAt),
serviceName: input.serviceName.trim(),
staffName: input.staffName.trim(),
storeName: input.storeName.trim(),
storedValueBalance: formatStoredValueBalance(
input.balances?.storedValueBalanceMinor ?? null),
packageSessionsRemaining: formatPackageSessionsRemaining(
input.balances?.packageSessionsRemaining ?? null),
couponCount: formatCouponCount(input.balances?.couponCount ?? null),
};
}

/** Sample values so the settings preview shows the real shape, not {{...}}. */
export const APPOINTMENT_REMINDER_PREVIEW_VARS: AppointmentReminderTemplateVars = {
customerName: "王小美",
relativeDayLabel: "明天",
appointmentDate: "2026/10/13（週二）",
appointmentTime: "16:00",
serviceName: "美胸 SPA",
staffName: "宜欣",
storeName: "THE ENJOYE",
// Sample numbers for the settings preview only; real sends read Finance.
storedValueBalance: "NT$6,600",
packageSessionsRemaining: "8 堂",
couponCount: "3 張",
};

// ---------------------------------------------------------------------------
// Postback payload: apr:v1:yes:<appointment uuid> / apr:v1:no:<uuid>
// ---------------------------------------------------------------------------

export type AppointmentReminderAnswer = "CONFIRMED" | "RESCHEDULE_REQUESTED";

const POSTBACK_PREFIX = "apr:v1:";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function appointmentReminderPostbackData(
answer: AppointmentReminderAnswer,
appointmentId: string,
): string {
return `${POSTBACK_PREFIX}${answer === "CONFIRMED"? "yes": "no"}:${appointmentId}`;
}

export function parseAppointmentReminderPostback(
data: string | null | undefined,
): { answer: AppointmentReminderAnswer; appointmentId: string} | null {
const parts = (data?? "").trim().split(":");
if (parts.length!== 4 || `${parts[0]}:${parts[1]}:`!== POSTBACK_PREFIX) return null;
if (parts[2]!== "yes" && parts[2]!== "no") return null;
if (!UUID_RE.test(parts[3]?? "")) return null;
return {
answer: parts[2] === "yes"? "CONFIRMED": "RESCHEDULE_REQUESTED",
appointmentId: parts[3]!,
};
}

function clip(text: string, max: number): string {
const t = text.trim();
return t.length <= max? t: `${t.slice(0, max - 1)}…`;
}

/**
* LINE messages for one reminder: the rendered template as text, then a
* confirm template (text <=240 chars, two postback actions) asking
* 「時間方便前來嗎？」. The confirm bubble stays short on purpose so the
* buttons never squeeze the appointment details.
*/
export function buildAppointmentReminderMessages(input: {
appointmentId: string;
renderedText: string;
}): Record<string, unknown>[] {
const text = clip(input.renderedText, 2000);
return [
{ type: "text", text},
{
type: "template",
altText: `${APPOINTMENT_REMINDER_QUESTION}請回覆「${APPOINTMENT_REMINDER_YES_LABEL}」或「${APPOINTMENT_REMINDER_NO_LABEL}」。`,
template: {
type: "confirm",
text: APPOINTMENT_REMINDER_QUESTION,
actions: [
{
type: "postback",
label: APPOINTMENT_REMINDER_YES_LABEL,
data: appointmentReminderPostbackData("CONFIRMED", input.appointmentId),
displayText: APPOINTMENT_REMINDER_YES_LABEL,
},
{
type: "postback",
label: APPOINTMENT_REMINDER_NO_LABEL,
data: appointmentReminderPostbackData("RESCHEDULE_REQUESTED", input.appointmentId),
displayText: APPOINTMENT_REMINDER_NO_LABEL,
},
],
},
},
];
}

/** Fail-closed: reminder push only when explicitly opened for this org. */
export function isAppointmentReminderPushOpen(
organizationId: string,
env: NodeJS.Dict<string> = process.env,
): boolean {
return env[APPOINTMENT_REMINDER_PUSH_OPEN_ENV] === "1"
&& (env[APPOINTMENT_REMINDER_PUSH_ORG_ENV]?? "").trim() === organizationId
&& organizationId.length > 0;
}

export type ReminderResponseDecision =
| { outcome: "RECORD"; answer: AppointmentReminderAnswer}
| { outcome: "ALREADY_RESPONDED"; answer: AppointmentReminderAnswer}
| { outcome: "EXPIRED"}
| { outcome: "CANCELLED"}
| { outcome: "PENDING_APPROVAL"}
| { outcome: "UNBOUND"};

/**
* Pure guard for one customer tap. The DB RPC is still the atomic
* anti-duplicate authority; this decides what is even worth recording.
*/
export function evaluateReminderResponse(input: {
answer: AppointmentReminderAnswer;
appointmentStatus: string;
approvalStatus: string | null;
startsAt: string;
existingAnswer: AppointmentReminderAnswer | null;
bindingMatchesCustomer: boolean;
now?: Date;
}): ReminderResponseDecision {
if (!input.bindingMatchesCustomer) return { outcome: "UNBOUND"};
if (input.existingAnswer) {
return { outcome: "ALREADY_RESPONDED", answer: input.existingAnswer};
}
if (input.appointmentStatus === "CANCELLED" || input.approvalStatus === "REJECTED") {
return { outcome: "CANCELLED"};
}
if (input.approvalStatus === "PENDING") return { outcome: "PENDING_APPROVAL"};
if (input.appointmentStatus!== "BOOKED" && input.appointmentStatus!== "CONFIRMED") {
return { outcome: "CANCELLED"};
}
const startMs = Date.parse(input.startsAt);
const nowMs = (input.now?? new Date()).getTime();
if (!Number.isFinite(startMs) || startMs <= nowMs) return { outcome: "EXPIRED"};
return { outcome: "RECORD", answer: input.answer};
}

export function reminderResponseReplyText(
decision: ReminderResponseDecision,
): string {
switch (decision.outcome) {
case "RECORD":
return decision.answer === "CONFIRMED"
? "謝謝您，已確認您會前來，期待見到您😊"
: "已收到，我們會請店家與您聯絡改期，謝謝您先告訴我們。";
case "ALREADY_RESPONDED":
return decision.answer === "CONFIRMED"
? "已收到您先前的回覆：方便前來。如需更改，請直接聯絡店家。"
: "已收到您先前的回覆：不方便，需改期。店家會與您聯絡；如需更改，請直接聯絡店家。";
case "EXPIRED":
return "這筆預約的時間已過，無法再回覆確認。如需預約，歡迎聯絡店家。";
case "CANCELLED":
return "這筆預約已取消，無法再回覆確認。如需預約，歡迎聯絡店家。";
case "PENDING_APPROVAL":
return "這筆預約尚待店家確認，確認成立後我們會再提醒您。";
case "UNBOUND":
return "無法確認這筆預約的身分，請直接聯絡店家，謝謝。";
}
}

/** Manager notice when a customer taps 不方便，需改期. */
export function buildManagerRescheduleMessage(input: {
customerName: string;
staffName: string;
serviceName: string;
startsAt: string;
endsAt: string;
appUrl?: string | null;
}): string {
const base = (input.appUrl?? "").trim().replace(/\/$/, "");
const range = `${formatReminderDate(input.startsAt)} ${formatReminderTime(input.startsAt)}`
+ (input.endsAt? `–${formatReminderTime(input.endsAt)}`: "");
return [
"",
`客人：${input.customerName || "（未填）"}`,
`美容師：${input.staffName || "（未填）"}`,
`時間：${range}`,
`課程：${input.serviceName || "（未填）"}`,
"客人點了預約提醒的「不方便，需改期」，請聯絡客人改期。",
`行事曆：${base? `${base}/staff/calendar`: "/staff/calendar"}`,
].join("\n");
}

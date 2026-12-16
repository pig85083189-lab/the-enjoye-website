import { describe, expect, it} from "vitest";
import {
APPOINTMENT_REMINDER_DEFAULT_TEMPLATE, APPOINTMENT_REMINDER_PREVIEW_VARS,
APPOINTMENT_REMINDER_TEMPLATE_VARIABLES,
appointmentReminderPostbackData, appointmentReminderTemplateVars,
buildAppointmentReminderMessages, buildManagerRescheduleMessage,
evaluateReminderResponse, isAppointmentReminderPushOpen,
parseAppointmentReminderPostback, reminderRelativeDayLabel,
reminderResponseReplyText, renderAppointmentReminderTemplate,
templateUsesReminderBalances, UNKNOWN_REMINDER_BALANCES,
} from "./appointment-reminder-confirm";
import { lineAutomationById} from "./catalog";

const UUID = "123e4567-e89b-12d3-a456-426614174000";
// 2026-10-13 16:00 Asia/Taipei
const STARTS_AT = "2026-10-13T08:00:00.000Z";

describe("appointment reminder confirm template", () => {
it("renders customer/date/time/course/beautician variables", () => {
const vars = appointmentReminderTemplateVars({
customerName: "王小美", serviceName: "美胸 SPA", staffName: "宜欣",
storeName: "THE ENJOYE", startsAt: STARTS_AT,
now: new Date("2026-10-12T02:00:00.000Z"), // 10/12 10:00 Taipei
});
const text = renderAppointmentReminderTemplate(
APPOINTMENT_REMINDER_DEFAULT_TEMPLATE, vars);
expect(text).toContain("王小美您好");
expect(text).toContain("明天您有預約，時間方便前來嗎？");
expect(text).toContain("16:00");
expect(text).toContain("美胸 SPA");
expect(text).toContain("美容師：宜欣");
});

it("drops the beautician/store lines when there is no value", () => {
const vars = appointmentReminderTemplateVars({
customerName: "王小美", serviceName: "美胸 SPA", staffName: "",
storeName: "", startsAt: STARTS_AT,
now: new Date("2026-10-13T02:00:00.000Z"),
});
const text = renderAppointmentReminderTemplate(
APPOINTMENT_REMINDER_DEFAULT_TEMPLATE, vars);
expect(text).toContain("今天您有預約");
expect(text).not.toContain("美容師");
expect(text).not.toContain("{{");
});

it("keeps unknown variables visible and falls back to the default template", () => {
const vars = appointmentReminderTemplateVars({
customerName: "王小美", serviceName: "", staffName: "", storeName: "",
startsAt: STARTS_AT,
});
expect(renderAppointmentReminderTemplate("{{不存在的變數}}", vars))
.toContain("{{不存在的變數}}");
expect(renderAppointmentReminderTemplate("", vars)).toContain("王小美");
});

it("relative day label uses Asia/Taipei calendar days", () => {
expect(reminderRelativeDayLabel(STARTS_AT, new Date("2026-10-13T15:30:00.000Z")))
.toBe("今天"); // 23:30 Taipei on 10/13
expect(reminderRelativeDayLabel(STARTS_AT, new Date("2026-10-12T02:00:00.000Z")))
.toBe("明天");
});

it("catalog default template and buttons match the confirm flow", () => {
const definition = lineAutomationById("appointment_reminder");
expect(definition.demoTemplate).toContain("{{顧客姓名}}");
expect(definition.demoTemplate).toContain("時間方便前來嗎？");
expect(definition.quickReplies.map((r) => r.label))
.toEqual(["方便前來", "不方便，需改期"]);
expect(definition.defaultTimingIds)
.toEqual(["day_before_morning", "hours_before_3"]);
});
});

describe("appointment reminder confirm message", () => {
it("builds text + confirm template with yes/no postbacks", () => {
const messages = buildAppointmentReminderMessages({
appointmentId: UUID, renderedText: "王小美您好，明天您有預約",
});
expect(messages).toHaveLength(2);
expect(messages[0]).toEqual({ type: "text", text: "王小美您好，明天您有預約"});
const confirm = messages[1] as {
type: string; altText: string;
template: { type: string; text: string; actions: Array<Record<string, string>>};
};
expect(confirm.type).toBe("template");
expect(confirm.template.type).toBe("confirm");
expect(confirm.template.text).toBe("時間方便前來嗎？");
expect(confirm.template.text.length).toBeLessThanOrEqual(240);
expect(confirm.template.actions.map((a) => a.label))
.toEqual(["方便前來", "不方便，需改期"]);
expect(confirm.template.actions[0]!.data)
.toBe(appointmentReminderPostbackData("CONFIRMED", UUID));
expect(confirm.template.actions[1]!.data)
.toBe(appointmentReminderPostbackData("RESCHEDULE_REQUESTED", UUID));
});

it("parses only well-formed reminder postbacks", () => {
expect(parseAppointmentReminderPostback(`apr:v1:yes:${UUID}`))
.toEqual({ answer: "CONFIRMED", appointmentId: UUID});
expect(parseAppointmentReminderPostback(`apr:v1:no:${UUID}`))
.toEqual({ answer: "RESCHEDULE_REQUESTED", appointmentId: UUID});
expect(parseAppointmentReminderPostback(`bka:v1:approve:${UUID}`)).toBeNull();
expect(parseAppointmentReminderPostback("apr:v1:yes:not-a-uuid")).toBeNull();
expect(parseAppointmentReminderPostback(null)).toBeNull();
});
});

describe("reminder response guard", () => {
const base = {
answer: "CONFIRMED" as const,
appointmentStatus: "BOOKED",
approvalStatus: "APPROVED",
startsAt: STARTS_AT,
existingAnswer: null,
bindingMatchesCustomer: true,
now: new Date("2026-10-12T02:00:00.000Z"),
};

it("records a first yes/no from the bound customer", () => {
expect(evaluateReminderResponse(base))
.toEqual({ outcome: "RECORD", answer: "CONFIRMED"});
expect(evaluateReminderResponse({...base, answer: "RESCHEDULE_REQUESTED"}))
.toEqual({ outcome: "RECORD", answer: "RESCHEDULE_REQUESTED"});
// Staff-created bookings carry no approval state: still recordable.
expect(evaluateReminderResponse({...base, approvalStatus: null}).outcome)
.toBe("RECORD");
});

it("duplicate tap keeps the first answer", () => {
const decision = evaluateReminderResponse({
...base, answer: "RESCHEDULE_REQUESTED", existingAnswer: "CONFIRMED",
});
expect(decision).toEqual({ outcome: "ALREADY_RESPONDED", answer: "CONFIRMED"});
expect(reminderResponseReplyText(decision)).toContain("方便前來");
});

it("expired, cancelled, pending and unbound taps are not recorded", () => {
expect(evaluateReminderResponse({
...base, now: new Date("2026-10-13T09:00:00.000Z"),
}).outcome).toBe("EXPIRED");
expect(evaluateReminderResponse({...base, appointmentStatus: "CANCELLED"}).outcome)
.toBe("CANCELLED");
expect(evaluateReminderResponse({...base, approvalStatus: "REJECTED"}).outcome)
.toBe("CANCELLED");
expect(evaluateReminderResponse({...base, approvalStatus: "PENDING"}).outcome)
.toBe("PENDING_APPROVAL");
expect(evaluateReminderResponse({...base, bindingMatchesCustomer: false}).outcome)
.toBe("UNBOUND");
});
});

describe("reminder push gate and manager notice", () => {
it("fails closed unless explicitly opened for exactly this org", () => {
expect(isAppointmentReminderPushOpen("org-the-enjoye", {})).toBe(false);
expect(isAppointmentReminderPushOpen("org-the-enjoye", {
BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_OPEN: "1",
})).toBe(false);
expect(isAppointmentReminderPushOpen("org-the-enjoye", {
BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_OPEN: "1",
BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_ORG: "org-other",
})).toBe(false);
expect(isAppointmentReminderPushOpen("org-the-enjoye", {
BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_OPEN: "1",
BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_ORG: "org-the-enjoye",
})).toBe(true);
});

it("manager reschedule message carries customer/time/course", () => {
const text = buildManagerRescheduleMessage({
customerName: "王小美", staffName: "宜欣", serviceName: "美胸 SPA",
startsAt: STARTS_AT, endsAt: "2026-10-13T09:30:00.000Z",
});
expect(text).toContain("");
expect(text).toContain("王小美");
expect(text).toContain("美胸 SPA");
expect(text).toContain("16:00–17:30");
});
});

describe("appointment reminder balance variables", () => {
const base = {
customerName: "王小美", serviceName: "美胸 SPA", staffName: "宜欣",
storeName: "THE ENJOYE", startsAt: STARTS_AT,
now: new Date("2026-10-12T02:00:00.000Z"),
};

it("renders the customer's own balances in the default template", () => {
const vars = appointmentReminderTemplateVars({...base, balances: {
storedValueBalanceMinor: 6600, packageSessionsRemaining: 8, couponCount: 3,
}});
const text = renderAppointmentReminderTemplate(
APPOINTMENT_REMINDER_DEFAULT_TEMPLATE, vars);
expect(text).toContain("儲值餘額：NT$6,600");
expect(text).toContain("套票剩餘：8 堂");
expect(text).toContain("優惠券：3 張");
});

it("zero balances drop their lines, only positive balances show", () => {
const vars = appointmentReminderTemplateVars({...base, balances: {
storedValueBalanceMinor: 0, packageSessionsRemaining: 0, couponCount: 0,
}});
const text = renderAppointmentReminderTemplate(
APPOINTMENT_REMINDER_DEFAULT_TEMPLATE, vars);
expect(text).not.toContain("儲值餘額");
expect(text).not.toContain("套票剩餘");
expect(text).not.toContain("優惠券：");
expect(text).not.toContain("NT$0");
expect(text).toContain("方便前來");
});

it("mixed balances show only the positive lines", () => {
const vars = appointmentReminderTemplateVars({...base, balances: {
storedValueBalanceMinor: 3200, packageSessionsRemaining: 0, couponCount: 2,
}});
const text = renderAppointmentReminderTemplate(
APPOINTMENT_REMINDER_DEFAULT_TEMPLATE, vars);
expect(text).toContain("儲值餘額：NT$3,200");
expect(text).not.toContain("套票剩餘");
expect(text).toContain("優惠券：2 張");
});

it("unknown balances drop their lines instead of faking zero", () => {
const vars = appointmentReminderTemplateVars(
{...base, balances: UNKNOWN_REMINDER_BALANCES});
const text = renderAppointmentReminderTemplate(
APPOINTMENT_REMINDER_DEFAULT_TEMPLATE, vars);
expect(text).not.toContain("儲值餘額");
expect(text).not.toContain("套票剩餘");
expect(text).not.toContain("優惠券：");
expect(text).not.toContain("{{");
expect(text).toContain("方便前來");
});

it("variables are insertable and preview shows sample numbers", () => {
const tokens = APPOINTMENT_REMINDER_TEMPLATE_VARIABLES.map((v) => v.token);
expect(tokens).toContain("{{儲值餘額}}");
expect(tokens).toContain("{{套票剩餘堂數}}");
expect(tokens).toContain("{{優惠券張數}}");
const preview = renderAppointmentReminderTemplate(
lineAutomationById("appointment_reminder").demoTemplate,
APPOINTMENT_REMINDER_PREVIEW_VARS);
expect(preview).toContain("NT$6,600");
expect(preview).toContain("8 堂");
expect(preview).toContain("3 張");
});

it("detects balance variables so Finance is only read when used", () => {
expect(templateUsesReminderBalances("儲值 {{儲值餘額}}")).toBe(true);
expect(templateUsesReminderBalances("{{ coupon_count }}")).toBe(true);
expect(templateUsesReminderBalances("{{顧客姓名}}您好")).toBe(false);
});
});

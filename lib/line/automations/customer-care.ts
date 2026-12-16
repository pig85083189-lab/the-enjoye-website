/**
 * Customer-care LINE automations (pure core): birthday greeting,
 * holiday greeting, satisfaction survey, coupon-expiry reminder.
 *
 * Sending follows the appointment-reminder pattern: an explicit env
 * gate (default closed, one organization) AND the store's own rule
 * switch must both be on, only verified-bound customers are ever
 * recipients, and every send is claimed through the
 * line_automation_deliveries outbox (Booking SQL:
 * supabase/line_automations_customer_care.review.sql) whose unique
 * dedupe key makes cron re-scans idempotent. Until the SQL runs and
 * the env gate is opened, every path fails closed.
 * LINE_AUTOMATION_SEND_OPEN stays false and is not reused here.
 *
 * Satisfaction replies are NOT collected yet (待確認): the message
 * asks the customer to reply directly; no survey system is built.
 * Coupon expiry never invents a date: tickets without
 * ticket_definitions.expires_on are simply not reminded.
 */
import { lineAutomationById } from "@/lib/line/automations/catalog";
import {
  renderLineAutomationTemplate,
  unresolvedTemplateTokens,
} from "@/lib/line/automations/template-variables";
import type { LineAutomationId } from "@/lib/line/automations/types";

export const CUSTOMER_CARE_PUSH_OPEN_ENV =
  "BEAUTY_OS_LINE_AUTOMATIONS_PUSH_OPEN";
export const CUSTOMER_CARE_PUSH_ORG_ENV =
  "BEAUTY_OS_LINE_AUTOMATIONS_PUSH_ORG";

export const CUSTOMER_CARE_AUTOMATION_IDS = [
  "birthday_greeting",
  "holiday_greeting",
  "satisfaction_survey",
  "coupon_expiry",
] as const satisfies readonly LineAutomationId[];

export type CustomerCareAutomationId =
  (typeof CUSTOMER_CARE_AUTOMATION_IDS)[number];

export function isCustomerCareAutomationId(
  value: string,
): value is CustomerCareAutomationId {
  return (CUSTOMER_CARE_AUTOMATION_IDS as readonly string[]).includes(value);
}

/** Fail-closed: push only when explicitly opened for exactly this org. */
export function isCustomerCarePushOpen(
  organizationId: string,
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return (
    env[CUSTOMER_CARE_PUSH_OPEN_ENV] === "1" &&
    (env[CUSTOMER_CARE_PUSH_ORG_ENV] ?? "").trim() === organizationId &&
    organizationId.length > 0
  );
}

// ---------------------------------------------------------------------------
// Taipei calendar helpers (UTC+8, no DST)
// ---------------------------------------------------------------------------

const TAIPEI_OFFSET_MS = 8 * 60 * 60_000;

export function taipeiYmd(now: Date): string {
  return new Date(now.getTime() + TAIPEI_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
}

export function taipeiHour(now: Date): number {
  return new Date(now.getTime() + TAIPEI_OFFSET_MS).getUTCHours();
}

export function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const probe = new Date(Date.UTC(y!, m! - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === m! - 1 &&
    probe.getUTCDate() === d
  );
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** 10:00 Asia/Taipei on a calendar date, as epoch ms. */
export function taipeiMorningMs(ymd: string): number {
  return Date.parse(`${ymd}T10:00:00+08:00`);
}

/**
 * Morning automations (birthday / holiday / coupon) are due from
 * 10:00 Taipei on the target date for a 12h grace window; a greeting
 * a day late is worse than none, so misses are not sent next day.
 */
export function isMorningDue(targetYmd: string, now: Date): boolean {
  if (!isValidYmd(targetYmd)) return false;
  const fire = taipeiMorningMs(targetYmd);
  const t = now.getTime();
  return t >= fire && t < fire + 12 * 60 * 60_000;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Birthday occurrence (month/day) in a year; Feb 29 -> Feb 28. */
export function birthdayOccurrenceYmd(
  birthdayYmd: string,
  year: number,
): string | null {
  if (!isValidYmd(birthdayYmd)) return null;
  const month = birthdayYmd.slice(5, 7);
  const day = birthdayYmd.slice(8, 10);
  if (month === "02" && day === "29" && !isLeapYear(year)) {
    return `${year}-02-28`;
  }
  const ymd = `${year}-${month}-${day}`;
  return isValidYmd(ymd) ? ymd : null;
}

/**
 * Which birthday occurrence (if any) is due now for a timing.
 * Checks this Taipei year and the next, so a Jan 1 birthday's
 * 3-days-before reminder can fire on Dec 29 of the previous year.
 */
export function dueBirthdayOccurrence(input: {
  birthdayYmd: string | null | undefined;
  timingId: string;
  now: Date;
}): string | null {
  const birthday = (input.birthdayYmd ?? "").slice(0, 10);
  if (!isValidYmd(birthday)) return null;
  const advanceDays =
    input.timingId === "birthday_morning"
      ? 0
      : input.timingId === "days_before_3"
        ? 3
        : null;
  if (advanceDays == null) return null;
  const thisYear = Number(taipeiYmd(input.now).slice(0, 4));
  for (const year of [thisYear, thisYear + 1]) {
    const occurrence = birthdayOccurrenceYmd(birthday, year);
    if (!occurrence) continue;
    const target = addDaysYmd(occurrence, -advanceDays);
    if (isMorningDue(target, input.now)) return occurrence;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Holiday dates: maintained in line_holiday_dates (Booking), never
// hard-coded in code. Lunar dates (春節/中秋) change yearly; a missing
// row means fail-closed, no send that year.
// ---------------------------------------------------------------------------

export const HOLIDAY_IDS = ["cny", "mid_autumn", "christmas"] as const;
export type HolidayId = (typeof HOLIDAY_IDS)[number];

export const HOLIDAY_LABELS: Record<HolidayId, string> = {
  cny: "春節",
  mid_autumn: "中秋節",
  christmas: "聖誕節",
};

export type HolidayDateRow = {
  organizationId: string | null;
  holidayId: string;
  occursOn: string;
  label: string | null;
};

/**
 * Resolve today's holiday occurrence from date-table rows.
 * A store-specific row wins over the platform row (organization_id
 * null); no row for today = null = do not send.
 */
export function dueHoliday(input: {
  rows: readonly HolidayDateRow[];
  organizationId: string;
  selectedTimingIds: readonly string[];
  now: Date;
}): { holidayId: HolidayId; occursOn: string; label: string } | null {
  const today = taipeiYmd(input.now);
  for (const holidayId of HOLIDAY_IDS) {
    if (!input.selectedTimingIds.includes(holidayId)) continue;
    const candidates = input.rows.filter(
      (row) =>
        row.holidayId === holidayId &&
        row.occursOn === today &&
        (row.organizationId === input.organizationId ||
          row.organizationId == null),
    );
    if (!candidates.length) continue;
    const row =
      candidates.find((r) => r.organizationId === input.organizationId) ??
      candidates[0]!;
    if (!isMorningDue(row.occursOn, input.now)) continue;
    return {
      holidayId,
      occursOn: row.occursOn,
      label: row.label?.trim() || HOLIDAY_LABELS[holidayId],
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Satisfaction: once per completed treatment. Quiet hours keep a
// 01:00 message from waking the customer; it waits until 08:00.
// ---------------------------------------------------------------------------

export function satisfactionFireMs(input: {
  completedAt: string | null | undefined;
  timingId: string;
}): number | null {
  const completed = Date.parse(input.completedAt ?? "");
  if (!Number.isFinite(completed)) return null;
  if (input.timingId === "hours_after_2") return completed + 2 * 60 * 60_000;
  if (input.timingId === "days_after_1") return completed + 24 * 60 * 60_000;
  return null;
}

export function isSatisfactionDue(input: {
  completedAt: string | null | undefined;
  timingId: string;
  now: Date;
}): boolean {
  const fire = satisfactionFireMs(input);
  if (fire == null) return false;
  const t = input.now.getTime();
  if (t < fire) return false;
  // Grace: 6h after fire, extended through quiet hours to 10:00 next
  // morning so a late-night completion still gets its one message.
  const hour = taipeiHour(input.now);
  if (hour < 8 || hour >= 22) return false;
  const graceEnd = Math.max(fire + 6 * 60 * 60_000, nextTaipeiMorningMs(fire));
  return t < graceEnd;
}

function nextTaipeiMorningMs(fromMs: number): number {
  const ymd = taipeiYmd(new Date(fromMs));
  const sameDay = Date.parse(`${ymd}T10:00:00+08:00`);
  return sameDay > fromMs ? sameDay : sameDay + 24 * 60 * 60_000;
}

// ---------------------------------------------------------------------------
// Coupon expiry: only tickets with a real expires_on. Target date is
// expires_on minus the timing's days, at 10:00 Taipei.
// ---------------------------------------------------------------------------

export function couponAdvanceDays(timingId: string): number | null {
  if (timingId === "days_before_7") return 7;
  if (timingId === "days_before_3") return 3;
  if (timingId === "days_before_1") return 1;
  return null;
}

export function isCouponDue(input: {
  expiresOn: string | null | undefined;
  timingId: string;
  now: Date;
}): boolean {
  const expiresOn = (input.expiresOn ?? "").slice(0, 10);
  if (!isValidYmd(expiresOn)) return false; // no expiry date: never send
  const days = couponAdvanceDays(input.timingId);
  if (days == null) return false;
  return isMorningDue(addDaysYmd(expiresOn, -days), input.now);
}

// ---------------------------------------------------------------------------
// Dedupe keys + template rendering (fail-closed on unknown tokens)
// ---------------------------------------------------------------------------

export function customerCareDedupeKey(input: {
  automationType: CustomerCareAutomationId;
  customerId: string;
  timingId: string;
  eventKey: string;
}): string {
  return [
    input.automationType,
    input.customerId,
    input.timingId,
    input.eventKey,
  ].join(":");
}

export function customerCareRequestId(dedupeKey: string): string {
  return `lca-${dedupeKey}`;
}

export type CustomerCareRenderResult =
  | { ok: true; text: string }
  | { ok: false; reason: "unknown_token" | "empty" };

export function renderCustomerCareTemplate(input: {
  automationType: CustomerCareAutomationId;
  template: string;
  customerName: string;
  storeName: string;
  holidayLabel?: string | null;
  couponExpiresOn?: string | null;
}): CustomerCareRenderResult {
  const definition = lineAutomationById(input.automationType);
  const template = input.template.trim() || definition.demoTemplate;
  if (unresolvedTemplateTokens(template, definition.templateVariables).length) {
    return { ok: false, reason: "unknown_token" };
  }
  const text = renderLineAutomationTemplate(
    template,
    definition.templateVariables,
    {
      "{{顧客姓名}}": input.customerName.trim() || null,
      "{{店名}}": input.storeName.trim() || null,
      "{{節日名稱}}": input.holidayLabel?.trim() || null,
      "{{優惠券到期日}}": input.couponExpiresOn?.trim() || null,
    },
  );
  if (!text.trim()) return { ok: false, reason: "empty" };
  return { ok: true, text: text.slice(0, 2000) };
}

/** Outbox statuses that may be (re)attempted on a later cron run. */
export function canRetryCustomerCareDelivery(
  status: string | null | undefined,
): boolean {
  return (
    status === "QUEUED" ||
    status === "FAILED" ||
    status === "UNBOUND" ||
    status === "SEND_CLOSED"
  );
}

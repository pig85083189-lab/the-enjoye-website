/**
 * Booking approval semantics shared with the member site.
 * No new appointment_status enum value: the existing enum has no
 * PENDING_APPROVAL (writing/querying it fails with 22P02), and CONFIRMED
 * is not confirmed to exist in the DB enum, so approval keeps BOOKED.
 * Member-created bookings: status=BOOKED + approval_status=PENDING
 * (slot held by BOOKED) -> BOOKED + APPROVED, or
 * CANCELLED + approval_status=REJECTED (slot released).
 * Staff acknowledgement is independent: staff_ack_status PENDING/ACKNOWLEDGED.
 */
export const BOOKING_APPROVAL_PUSH_OPEN_ENV = "BEAUTY_OS_BOOKING_APPROVAL_LINE_PUSH_OPEN";
export const BOOKING_APPROVAL_PUSH_ORG_ENV = "BEAUTY_OS_BOOKING_APPROVAL_LINE_PUSH_ORG";
export const BOOKING_APPROVAL_REMIND_MINUTES_ENV = "BEAUTY_OS_BOOKING_APPROVAL_REMIND_MINUTES";
export const BOOKING_APPROVAL_APP_URL_ENV = "BEAUTY_OS_BOOKING_APPROVAL_APP_URL";

export type BookingApprovalStatus = "PENDING" | "APPROVED" | "REJECTED";
export type BookingLineNotificationStatus =
  | "QUEUED" | "SENDING" | "ACCEPTED" | "FAILED" | "SEND_CLOSED" | "UNBOUND";
export type BookingLineNotificationKind =
  | "STAFF_APPROVED" | "MANAGER_OVERDUE" | "MANAGER_NEW" | "CUSTOMER_REJECTED"
  // Appointment reminder 是/否 flow (supabase/appointment_reminder_confirm
  // .review.sql extends the kind check; until it runs, enqueue fails closed).
  | "CUSTOMER_REMINDER_DAY_BEFORE" | "CUSTOMER_REMINDER_HOURS_BEFORE_3"
  | "MANAGER_RESCHEDULE";

export function isCustomerReminderKind(kind: string): boolean {
  return kind === "CUSTOMER_REMINDER_DAY_BEFORE"
    || kind === "CUSTOMER_REMINDER_HOURS_BEFORE_3";
}

export function isPendingApproval(row: {
  status?: string | null;
  appId?: string | null;
  approvalStatus?: string | null;
}): boolean {
  // Display-only compatibility for a legacy in-memory status string.
  // Never query or write status=PENDING_APPROVAL: it is not a DB enum value.
  if (row.status === "PENDING_APPROVAL") return true;
  return row.status === "BOOKED"
    && typeof row.appId === "string" && row.appId.startsWith("apt-member-")
    && row.approvalStatus === "PENDING";
}

/**
 * PostgREST or-filter for the approval center. Must never reference
 * status PENDING_APPROVAL (not a DB enum value; eq on it errors 22P02).
 * Before the approval SQL runs, approval_status does not exist and this
 * query errors, which callers surface as not-enabled (fail-closed).
 */
export const BOOKING_APPROVAL_LIST_OR_FILTER =
  "and(status.eq.BOOKED,approval_status.eq.PENDING,app_id.like.apt-member-*),approval_status.in.(APPROVED,REJECTED)";

export function approvalRemindMinutes(env: NodeJS.Dict<string> = process.env): number {
  const n = Number(env[BOOKING_APPROVAL_REMIND_MINUTES_ENV]);
  return Number.isFinite(n) && n >= 5 && n <= 1440 ? Math.floor(n) : 30;
}

export function isApprovalOverdue(
  requestedAt: string | null | undefined,
  now: Date = new Date(),
  remindMinutes: number = approvalRemindMinutes(),
): boolean {
  if (!requestedAt) return false;
  const t = new Date(requestedAt).getTime();
  return Number.isFinite(t) && now.getTime() - t >= remindMinutes * 60_000;
}

/** Fail-closed: push only when explicitly opened for exactly this organization. */
export function isBookingApprovalLinePushOpen(
  organizationId: string,
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[BOOKING_APPROVAL_PUSH_OPEN_ENV] === "1"
    && (env[BOOKING_APPROVAL_PUSH_ORG_ENV] ?? "").trim() === organizationId
    && organizationId.length > 0;
}

export function bookingLineRequestId(
  appointmentId: string,
  kind: BookingLineNotificationKind,
  recipientStaffId: string,
): string {
  return `bka-${kind.toLowerCase()}-${appointmentId}-${recipientStaffId}`;
}

export function formatTaipeiRange(startsAt: string, endsAt: string): string {
  const fmt = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", month: "numeric", day: "numeric", weekday: "short",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const endFmt = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  return `${fmt.format(new Date(startsAt))}–${endFmt.format(new Date(endsAt))}`;
}

export function calendarHref(appUrl: string | null | undefined): string {
  const base = (appUrl ?? "").trim().replace(/\/$/, "");
  return base ? `${base}/staff/calendar` : "/staff/calendar";
}

/**
 * Party info carried in the customer_note prefix (no schema dependency).
 * Canonical member-site write format for a 2-person group booking (two
 * appointments, same time, each guest picks own course/staff):
 *   【同行2人・第1位｜同行：課程名／美容師名】  (companion = the other guest)
 *   【同行2人・第2位｜同行：課程名／美容師名】
 * The companion segment is optional. Legacy single-booking prefix
 * 【預約人數：N人】 stays readable. Parsing tolerates ・/·, ｜/|, ／/ and
 * spaces so a small writer variation never hides the group from managers.
 */
export type PartyInfo = {
  partySize: number | null;
  partyIndex: number | null; // 1 | 2 within a 2-person group, else null
  companionServiceName: string | null;
  companionStaffName: string | null;
};
const PARTY_PREFIX_RE =
  /^【\s*(?:同行\s*2\s*人\s*[・·\-]\s*第\s*([12])\s*位(?:\s*[｜|]\s*同行\s*[:：]\s*([^】]*))?|預約人數\s*[:：]\s*([12])\s*人)\s*】\s*/;
export function partyInfoFromNote(note: string | null | undefined): PartyInfo {
  const m = (note ?? "").match(PARTY_PREFIX_RE);
  if (!m) return { partySize: null, partyIndex: null, companionServiceName: null, companionStaffName: null };
  if (m[3]) return { partySize: Number(m[3]), partyIndex: null, companionServiceName: null, companionStaffName: null };
  const companion = (m[2] ?? "").trim();
  const [service, ...rest] = companion.split(/[／/]/);
  return {
    partySize: 2, partyIndex: Number(m[1]),
    companionServiceName: service?.trim() || null,
    companionStaffName: rest.join("／").trim() || null,
  };
}
export function partySizeFromNote(note: string | null | undefined): number | null {
  return partyInfoFromNote(note).partySize;
}
/** Note text with the party prefix removed (for the plain 備註 display). */
export function stripPartyPrefix(note: string | null | undefined): string {
  return (note ?? "").replace(PARTY_PREFIX_RE, "");
}
export type PartyFields = {
  partySize?: number | null; partyIndex?: number | null;
  companionServiceName?: string | null; companionStaffName?: string | null;
};
function partyLines(input: PartyFields): string[] {
  if (input.partySize === 2 && (input.partyIndex === 1 || input.partyIndex === 2)) {
    const companion = [input.companionServiceName, input.companionStaffName]
      .map((v) => (v ?? "").trim()).filter(Boolean).join("／");
    return [`同行2人・第${input.partyIndex}位`,
      ...(companion ? [`同行另一位：${companion}`] : [])];
  }
  return input.partySize === 1 || input.partySize === 2
    ? [`預約人數：${input.partySize} 人`] : [];
}
export function buildStaffApprovedMessage(input: {
  customerName: string; serviceName: string; startsAt: string; endsAt: string;
  partySize?: number | null; partyIndex?: number | null;
  companionServiceName?: string | null; companionStaffName?: string | null; appUrl?: string | null;
}): string {
  return [
    "【預約已通過審核】",
    `客人：${input.customerName || "（未填）"}`,
    `時間：${formatTaipeiRange(input.startsAt, input.endsAt)}`,
    `課程：${input.serviceName || "（未填）"}`,
    ...partyLines(input),
    `行事曆：${calendarHref(input.appUrl)}`,
  ].join("\n");
}

export function buildManagerOverdueMessage(input: {
  customerName: string; staffName: string; serviceName: string;
  startsAt: string; endsAt: string; partySize?: number | null; partyIndex?: number | null;
  companionServiceName?: string | null; companionStaffName?: string | null; appUrl?: string | null;
}): string {
  const base = (input.appUrl ?? "").trim().replace(/\/$/, "");
  return [
    "【預約待審核逾時提醒】",
    `客人：${input.customerName || "（未填）"}`,
    `被預約員工：${input.staffName || "（未填）"}`,
    `時間：${formatTaipeiRange(input.startsAt, input.endsAt)}`,
    `課程：${input.serviceName || "（未填）"}`,
    ...partyLines(input),
    `審核：${base ? `${base}/staff/booking-approvals` : "/staff/booking-approvals"}`,
  ].join("\n");
}

export function canRetryNotification(status: string | null | undefined): boolean {
  return status === "FAILED" || status === "SEND_CLOSED" || status === "UNBOUND" || status === "QUEUED";
}

/**
 * Cron auto-retry policy for MANAGER_NEW. Each manager has an independent
 * outbox row: an UNBOUND manager must never block a bound manager, and a
 * permanent LINE rejection must not spin every minute. Manual retry from
 * the approval list always remains available via canRetryNotification.
 *
 * Legacy rows written before the text fallback existed say only
 * "LINE 推播失敗（HTTP 400）" with no error detail; allow exactly that
 * shape one automatic re-attempt after deployment so the already-pending
 * booking is resent (template, then plain-text fallback on another 400)
 * without asking the customer to book again. New failures record the LINE
 * error detail plus "文字備援", so they fall through to the bounded policy.
 */
export function shouldAutoRetryManagerNew(input: {
  status: string | null | undefined;
  attempts?: number | null;
  lastError?: string | null;
  updatedAt?: string | null;
}, now: Date = new Date()): boolean {
  const status = input.status ?? "";
  if (status === "QUEUED" || status === "SEND_CLOSED") return true;
  const updatedMs = input.updatedAt ? Date.parse(input.updatedAt) : Number.NaN;
  const ageMs = Number.isFinite(updatedMs) ? now.getTime() - updatedMs : Number.POSITIVE_INFINITY;
  if (status === "UNBOUND") return ageMs >= 10 * 60_000;
  if (status !== "FAILED") return false;
  const lastError = input.lastError ?? "";
  if (lastError.includes("HTTP 400") && !lastError.includes("文字備援")) return true;
  return Number(input.attempts ?? 0) < 3 && ageMs >= 5 * 60_000;
}

// ---------------------------------------------------------------------------
// Manager approval inside LINE (postback buttons).
// New pending booking -> push bound OWNER/MANAGER a buttons template ->
// manager taps 確定通過/拒絕 -> webhook postback -> shared decide logic ->
// staff push (approved) / customer notice (rejected). Postback data carries
// only the appointment id; identity/role are re-verified server-side from the
// bound LINE user, never trusted from the payload.
// ---------------------------------------------------------------------------

export type BookingApprovalPostback = {
  decision: "APPROVED" | "REJECTED";
  appointmentId: string;
};

const POSTBACK_PREFIX = "bka:v1:";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function bookingApprovalPostbackData(
  decision: "APPROVED" | "REJECTED", appointmentId: string,
): string {
  return `${POSTBACK_PREFIX}${decision === "APPROVED" ? "approve" : "reject"}:${appointmentId}`;
}

export function parseBookingApprovalPostback(
  data: string | null | undefined,
): BookingApprovalPostback | null {
  const parts = (data ?? "").trim().split(":");
  if (parts.length !== 4 || `${parts[0]}:${parts[1]}:` !== POSTBACK_PREFIX) return null;
  if (parts[2] !== "approve" && parts[2] !== "reject") return null;
  if (!UUID_RE.test(parts[3] ?? "")) return null;
  return {
    decision: parts[2] === "approve" ? "APPROVED" : "REJECTED",
    appointmentId: parts[3]!,
  };
}

export type LinePostbackEvent = {
  eventId: string | null;
  isRedelivery: boolean;
  sourceType: string | null;
  userId: string | null;
  replyToken: string | null;
  data: string | null;
};

/** Extract postback events from a signature-verified LINE webhook payload. */
export function extractLinePostbackEvents(payload: unknown): LinePostbackEvent[] {
  if (!payload || typeof payload !== "object") return [];
  const events = (payload as { events?: unknown }).events;
  if (!Array.isArray(events)) return [];
  return events.flatMap((event) => {
    const row = event && typeof event === "object" ? (event as Record<string, unknown>) : {};
    if (row.type !== "postback") return [];
    const source = row.source && typeof row.source === "object"
      ? (row.source as Record<string, unknown>) : {};
    const postback = row.postback && typeof row.postback === "object"
      ? (row.postback as Record<string, unknown>) : {};
    const delivery = row.deliveryContext && typeof row.deliveryContext === "object"
      ? (row.deliveryContext as Record<string, unknown>) : {};
    return [{
      eventId: typeof row.webhookEventId === "string" ? row.webhookEventId : null,
      isRedelivery: delivery.isRedelivery === true,
      sourceType: typeof source.type === "string" ? source.type : null,
      userId: typeof source.userId === "string" ? source.userId : null,
      replyToken: typeof row.replyToken === "string" ? row.replyToken : null,
      data: typeof postback.data === "string" ? postback.data : null,
    }];
  });
}

export function buildManagerNewMessage(input: {
  customerName: string; staffName: string; serviceName: string;
  startsAt: string; endsAt: string; partySize?: number | null; partyIndex?: number | null;
  companionServiceName?: string | null; companionStaffName?: string | null; appUrl?: string | null;
}): string {
  const base = (input.appUrl ?? "").trim().replace(/\/$/, "");
  return [
    "【新預約待審核】",
    `客人：${input.customerName || "（未填）"}`,
    `被預約員工：${input.staffName || "（未填）"}`,
    `時間：${formatTaipeiRange(input.startsAt, input.endsAt)}`,
    `課程：${input.serviceName || "（未填）"}`,
    ...partyLines(input),
    "請按下方「確定通過」或「拒絕」；通過後會自動推播員工。",
    `後台審核：${base ? `${base}/staff/booking-approvals` : "/staff/booking-approvals"}`,
  ].join("\n");
}

/** Plain-text fallback when LINE rejects the buttons template (HTTP 400). */
export function buildManagerApprovalTextFallbackMessage(input: {
  customerName: string; staffName: string; serviceName: string;
  startsAt: string; endsAt: string; partySize?: number | null; partyIndex?: number | null;
  companionServiceName?: string | null; companionStaffName?: string | null; overdue?: boolean; appUrl?: string | null;
}): string {
  const base = (input.appUrl ?? "").trim().replace(/\/$/, "");
  return [
    input.overdue ? "【預約待審核逾時提醒】" : "【新預約待審核】",
    `客人：${input.customerName || "（未填）"}`,
    `被預約員工：${input.staffName || "（未填）"}`,
    `時間：${formatTaipeiRange(input.startsAt, input.endsAt)}`,
    `課程：${input.serviceName || "（未填）"}`,
    ...partyLines(input),
    "按鈕訊息無法送出，請到後台「預約審核」按確定通過或拒絕；通過後會自動推播員工。",
    `後台審核：${base ? `${base}/staff/booking-approvals` : "/staff/booking-approvals"}`,
  ].join("\n");
}

export function buildCustomerRejectedMessage(input: {
  customerName: string; serviceName: string; startsAt: string; endsAt: string;
  reason?: string | null;
}): string {
  const lines = [
    "【預約未成立】",
    `${input.customerName || "您好"}，您預約的${input.serviceName || "課程"}（${formatTaipeiRange(input.startsAt, input.endsAt)}）經店家確認無法安排，該時段已取消。`,
  ];
  if (input.reason?.trim()) lines.push(`原因：${input.reason.trim()}`);
  lines.push("歡迎改約其他時段，或聯絡店家協助安排。");
  return lines.join("\n");
}

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

/**
 * LINE confirm template — same shape as the appointment-reminder
 * yes/no message that LINE accepts in production (confirm template,
 * two postback actions, displayText). The previous buttons template
 * was rejected with HTTP 400 on 2026-12-22 while plain text to the
 * same recipient succeeded, so manager approval now uses the proven
 * confirm format. Confirm text <=240 chars, action label <=20,
 * postback data <=300, altText <=400.
 */
export function buildManagerApprovalTemplateMessage(input: {
  appointmentId: string;
  customerName: string; staffName: string; serviceName: string;
  startsAt: string; endsAt: string; partySize?: number | null; partyIndex?: number | null;
  companionServiceName?: string | null; companionStaffName?: string | null; overdue?: boolean;
}): Record<string, unknown> {
  const heading = input.overdue ? "【預約待審核逾時提醒】" : "【新預約待審核】";
  const question = "確定通過這筆預約嗎？";
  const body = [
    heading,
    `客人：${input.customerName || "（未填）"}`,
    `員工：${input.staffName || "（未填）"}`,
    `時間：${formatTaipeiRange(input.startsAt, input.endsAt)}`,
    `課程：${input.serviceName || "（未填）"}`,
    ...partyLines(input),
  ].join("\n");
  // Confirm text cap 240: clip the body, never the question itself, so a
  // long companion course/staff line cannot push the prompt off-screen.
  const text = `${clip(body, 240 - question.length - 1)}\n${question}`;
  return {
    type: "template",
    altText: clip(`${text}\n請回覆「確定通過」或「拒絕」。`, 400),
    template: {
      type: "confirm",
      text,
      actions: [
        {
          type: "postback", label: "確定通過",
          data: bookingApprovalPostbackData("APPROVED", input.appointmentId),
          displayText: "確定通過",
        },
        {
          type: "postback", label: "拒絕",
          data: bookingApprovalPostbackData("REJECTED", input.appointmentId),
          displayText: "拒絕",
        },
      ],
    },
  };
}

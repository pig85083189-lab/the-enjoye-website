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
export type BookingLineNotificationKind = "STAFF_APPROVED" | "MANAGER_OVERDUE";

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

export function buildStaffApprovedMessage(input: {
  customerName: string; serviceName: string; startsAt: string; endsAt: string;
  appUrl?: string | null;
}): string {
  return [
    "【預約已通過審核】",
    `客人：${input.customerName || "（未填）"}`,
    `時間：${formatTaipeiRange(input.startsAt, input.endsAt)}`,
    `課程：${input.serviceName || "（未填）"}`,
    `行事曆：${calendarHref(input.appUrl)}`,
    "請到後台「預約審核」按「員工已確認」。",
  ].join("\n");
}

export function buildManagerOverdueMessage(input: {
  customerName: string; staffName: string; serviceName: string;
  startsAt: string; endsAt: string; appUrl?: string | null;
}): string {
  const base = (input.appUrl ?? "").trim().replace(/\/$/, "");
  return [
    "【預約待審核逾時提醒】",
    `客人：${input.customerName || "（未填）"}`,
    `被預約員工：${input.staffName || "（未填）"}`,
    `時間：${formatTaipeiRange(input.startsAt, input.endsAt)}`,
    `課程：${input.serviceName || "（未填）"}`,
    `審核：${base ? `${base}/staff/booking-approvals` : "/staff/booking-approvals"}`,
  ].join("\n");
}

export function canRetryNotification(status: string | null | undefined): boolean {
  return status === "FAILED" || status === "SEND_CLOSED" || status === "UNBOUND" || status === "QUEUED";
}

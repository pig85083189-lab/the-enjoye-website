/**
 * Server-only booking approval + LINE push.
 * Authorization is checked in Next (staff membership) before any service-role
 * Booking DB access. Push fails closed: gate env, org allowlist, staff binding,
 * official-account token cipher and credential key must all be present;
 * otherwise the notification row records SEND_CLOSED/UNBOUND, never "sent".
 */
import { randomBytes } from "node:crypto";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedStaffMembership, getServerStaffAuthUser } from "@/lib/staff-auth/server";
import { decryptLineCredential } from "@/lib/line/line-crypto";
import { hashLineBindCode, isLineUserId } from "@/lib/line/line-bind";
import { executeLineTestPushHttp } from "@/lib/line/line-push-adapter";
import {
  BOOKING_APPROVAL_APP_URL_ENV, approvalRemindMinutes, bookingLineRequestId,
  buildManagerOverdueMessage, buildStaffApprovedMessage, canRetryNotification,
  BOOKING_APPROVAL_LIST_OR_FILTER, isApprovalOverdue,
  isBookingApprovalLinePushOpen, isPendingApproval,
  type BookingLineNotificationKind,
} from "./domain";

export const BOOKING_APPROVAL_SQL_HINT =
  "尚未啟用：請先在 Booking Supabase 執行 booking_approval_line_push.review.sql（一次一支），再重新整理。";

type Db = NonNullable<ReturnType<typeof createServiceRoleClient>>;
export type ApprovalActor = {
  organizationId: string; staffId: string; role: string; displayName: string;
};

export async function requireApprovalActor(
  roles: readonly string[],
): Promise<{ ok: true; actor: ApprovalActor } | { ok: false; status: number; message: string }> {
  const user = await getServerStaffAuthUser();
  const resolved = await getAuthenticatedStaffMembership({});
  if (!user || resolved.status !== "ok" || !resolved.membership.isActive
      || resolved.membership.authUserId !== user.id
      || !roles.includes(resolved.membership.role)) {
    return { ok: false, status: 403, message: "只有主管（OWNER／MANAGER）可以審核預約" };
  }
  return { ok: true, actor: {
    organizationId: resolved.membership.organizationId,
    staffId: resolved.membership.userId,
    role: resolved.membership.role,
    displayName: resolved.membership.displayName,
  } };
}

function db(): Db | null { return createServiceRoleClient(); }

async function orgUuid(client: Db, organizationId: string): Promise<string | null> {
  const { data, error } = await client.from("organizations")
    .select("id").eq("app_id", organizationId).maybeSingle();
  return error || !data ? null : String((data as { id: string }).id);
}

const APPT_COLUMNS = "id,app_id,organization_id,staff_id,staff_name_snapshot,customer_name_snapshot,service_name_snapshot,starts_at,ends_at,status,customer_note,created_at,approval_status,approval_requested_at,approval_decided_at,approval_decided_by_staff_id,rejection_reason,staff_ack_status,staff_ack_at,staff_ack_by_staff_id";

function mapAppointment(row: Record<string, unknown>) {
  const requestedAt = (row.approval_requested_at as string | null) ?? (row.created_at as string);
  return {
    id: String(row.id), appId: String(row.app_id ?? ""),
    staffId: String(row.staff_id ?? ""), staffName: String(row.staff_name_snapshot ?? ""),
    customerName: String(row.customer_name_snapshot ?? ""),
    serviceName: String(row.service_name_snapshot ?? ""),
    startsAt: String(row.starts_at), endsAt: String(row.ends_at),
    status: String(row.status), customerNote: (row.customer_note as string | null) ?? null,
    approvalStatus: (row.approval_status as string | null) ?? null,
    requestedAt, overdue: isApprovalOverdue(requestedAt),
    decidedAt: (row.approval_decided_at as string | null) ?? null,
    decidedBy: (row.approval_decided_by_staff_id as string | null) ?? null,
    rejectionReason: (row.rejection_reason as string | null) ?? null,
    staffAckStatus: (row.staff_ack_status as string | null) ?? null,
    staffAckAt: (row.staff_ack_at as string | null) ?? null,
  };
}
export type ApprovalAppointment = ReturnType<typeof mapAppointment>;

export async function listBookingApprovals(actor: ApprovalActor) {
  const client = db();
  if (!client) return { ok: false as const, status: 503, message: "伺服器尚未設定 SUPABASE_SERVICE_ROLE_KEY" };
  const uuid = await orgUuid(client, actor.organizationId);
  if (!uuid) return { ok: false as const, status: 503, message: BOOKING_APPROVAL_SQL_HINT };
  const appts = await client.from("appointments").select(APPT_COLUMNS)
    .eq("organization_id", uuid)
    // BOOKED+PENDING = awaiting approval. Before the approval SQL runs the
    // approval_* columns do not exist, this errors, and we fail closed with
    // the SQL hint below instead of pretending there is nothing to review.
    .or(BOOKING_APPROVAL_LIST_OR_FILTER)
    .order("starts_at", { ascending: true }).limit(200);
  if (appts.error) return { ok: false as const, status: 503, message: BOOKING_APPROVAL_SQL_HINT };
  const rows: ApprovalAppointment[] = ((appts.data ?? []) as Record<string, unknown>[]).map(mapAppointment);
  const pending = rows.filter((r: ApprovalAppointment) => isPendingApproval(r));
  const decided = rows.filter((r: ApprovalAppointment) => !isPendingApproval(r))
    .sort((a: ApprovalAppointment, b: ApprovalAppointment) => String(b.decidedAt ?? "").localeCompare(String(a.decidedAt ?? ""))).slice(0, 30);
  const ids = [...pending, ...decided].map((r: ApprovalAppointment) => r.id);
  const notifs = ids.length
    ? await client.from("booking_line_notifications")
        .select("id,appointment_id,kind,recipient_staff_id,status,attempts,last_error,http_status,line_request_id,sent_at,updated_at")
        .eq("organization_id", actor.organizationId).in("appointment_id", ids)
        .order("updated_at", { ascending: false })
    : { data: [], error: null };
  const bindings = await client.from("line_staff_recipients")
    .select("staff_id,line_user_id_hint,status,bound_at")
    .eq("organization_id", actor.organizationId);
  const members = await client.from("staff_auth_memberships")
    .select("user_id,display_name,role,is_active")
    .eq("organization_id", actor.organizationId).eq("is_active", true);
  return { ok: true as const, data: {
    pending, decided,
    notifications: notifs.error ? [] : (notifs.data ?? []),
    bindings: bindings.error ? [] : (bindings.data ?? []),
    staff: members.error ? [] : (members.data ?? []),
    pushOpen: isBookingApprovalLinePushOpen(actor.organizationId),
    remindMinutes: approvalRemindMinutes(),
    sqlReady: !notifs.error && !bindings.error,
  } };
}

async function attemptPush(client: Db, organizationId: string, notificationId: string) {
  const { data: notif, error } = await client.from("booking_line_notifications")
    .select("*").eq("id", notificationId).eq("organization_id", organizationId).maybeSingle();
  if (error || !notif) return { status: "FAILED", message: "找不到推播紀錄" };
  const n = notif as Record<string, unknown>;
  if (n.status === "ACCEPTED") return { status: "ACCEPTED", message: "已推播，不重複發送" };
  if (!canRetryNotification(String(n.status)) && n.status !== "SENDING") {
    return { status: String(n.status), message: "此推播狀態不可重試" };
  }
  const finish = async (status: string, message: string, extra: Record<string, unknown> = {}) => {
    await client.from("booking_line_notifications").update({
      status, last_error: status === "ACCEPTED" ? null : message,
      attempts: Number(n.attempts ?? 0) + 1, updated_at: new Date().toISOString(),
      ...(status === "ACCEPTED" ? { sent_at: new Date().toISOString() } : {}), ...extra,
    }).eq("id", notificationId).neq("status", "ACCEPTED");
    return { status, message };
  };
  if (!isBookingApprovalLinePushOpen(organizationId)) {
    return finish("SEND_CLOSED",
      "LINE 推播開關未開啟（BEAUTY_OS_BOOKING_APPROVAL_LINE_PUSH_OPEN／ORG），尚未發送");
  }
  const binding = await client.from("line_staff_recipients")
    .select("line_user_id_cipher,status")
    .eq("organization_id", organizationId)
    .eq("staff_id", String(n.recipient_staff_id)).maybeSingle();
  const cipher = (binding.data as { line_user_id_cipher?: string } | null)?.line_user_id_cipher ?? "";
  if (binding.error || !cipher.startsWith("v1.")
      || (binding.data as { status?: string } | null)?.status !== "active") {
    return finish("UNBOUND", "被預約員工尚未綁定官方 LINE，尚未發送");
  }
  const secret = await client.from("line_official_account_secrets")
    .select("channel_access_token_cipher").eq("organization_id", organizationId).maybeSingle();
  const tokenCipher = (secret.data as { channel_access_token_cipher?: string } | null)
    ?.channel_access_token_cipher ?? "";
  if (secret.error || !tokenCipher.startsWith("v1.")) {
    return finish("FAILED", "找不到官方 LINE 憑證（line_official_account_secrets），尚未發送");
  }
  const token = decryptLineCredential(tokenCipher);
  const userId = decryptLineCredential(cipher);
  if (!token.ok || !userId.ok || !isLineUserId(userId.plaintext)) {
    return finish("FAILED", "LINE 憑證解密失敗（檢查 BEAUTY_OS_LINE_CREDENTIAL_KEY），尚未發送");
  }
  // Claim: only one concurrent attempt may move QUEUED/FAILED/... -> SENDING.
  const claimed = await client.from("booking_line_notifications")
    .update({ status: "SENDING", claimed_at: new Date().toISOString() })
    .eq("id", notificationId).eq("status", String(n.status)).select("id");
  if (claimed.error || !claimed.data?.length) {
    return { status: "SENDING", message: "另一位主管正在發送，未重複推播" };
  }
  const result = await executeLineTestPushHttp({
    accessToken: token.plaintext, lineUserId: userId.plaintext,
    textBody: String(n.message_text ?? ""), requestId: String(n.request_id),
    testPushOpen: true, // our own fail-closed gate above replaces the test-push gate
  });
  if (result.httpOk) {
    return finish("ACCEPTED", "LINE 已接受推播", {
      line_request_id: result.lineRequestId, http_status: result.httpStatus,
    });
  }
  return finish("FAILED",
    result.timedOut ? "LINE 推播逾時，結果未確認；可用同一紀錄重試（Retry-Key 相同）"
      : `LINE 推播失敗（HTTP ${result.httpStatus ?? "—"}），可重試`,
    { line_request_id: result.lineRequestId, http_status: result.httpStatus });
}

export async function decideBookingApproval(
  actor: ApprovalActor, appointmentId: string,
  decision: "APPROVED" | "REJECTED", reason: string | null,
) {
  const client = db();
  if (!client) return { ok: false as const, status: 503, message: "伺服器尚未設定 SUPABASE_SERVICE_ROLE_KEY" };
  const { data, error } = await client.rpc("decide_booking_approval", {
    p_appointment_id: appointmentId, p_organization_id: actor.organizationId,
    p_actor_staff_id: actor.staffId, p_decision: decision, p_reason: reason,
  });
  if (error) return { ok: false as const, status: 503, message: BOOKING_APPROVAL_SQL_HINT };
  const outcome = (data ?? {}) as Record<string, unknown>;
  if (outcome.outcome === "NOT_FOUND") return { ok: false as const, status: 404, message: "找不到這筆待審核預約" };
  if (outcome.outcome === "ALREADY_DECIDED") {
    return { ok: true as const, message: "這筆預約已審核過，未重複推播", push: null };
  }
  let push: { status: string; message: string } | null = null;
  if (decision === "APPROVED") {
    const notificationId = await enqueue(client, {
      organizationId: actor.organizationId, appointmentId,
      kind: "STAFF_APPROVED", recipientStaffId: String(outcome.staff_id ?? ""),
      message: buildStaffApprovedMessage({
        customerName: String(outcome.customer_name ?? ""),
        serviceName: String(outcome.service_name ?? ""),
        startsAt: String(outcome.starts_at ?? ""), endsAt: String(outcome.ends_at ?? ""),
        appUrl: process.env[BOOKING_APPROVAL_APP_URL_ENV],
      }),
    });
    push = notificationId
      ? await attemptPush(client, actor.organizationId, notificationId)
      : { status: "FAILED", message: "推播紀錄建立失敗，請到清單重試" };
  }
  return { ok: true as const,
    message: decision === "APPROVED" ? "已通過，預約成立" : "已拒絕，時段已釋放", push };
}

export async function retryBookingLinePush(actor: ApprovalActor, notificationId: string) {
  const client = db();
  if (!client) return { ok: false as const, status: 503, message: "伺服器尚未設定 SUPABASE_SERVICE_ROLE_KEY" };
  const push = await attemptPush(client, actor.organizationId, notificationId);
  return { ok: push.status === "ACCEPTED", status: push.status === "ACCEPTED" ? 200 : 409,
    message: push.message, push };
}

export async function acknowledgeBooking(actor: ApprovalActor, appointmentId: string) {
  const client = db();
  if (!client) return { ok: false as const, status: 503, message: "伺服器尚未設定 SUPABASE_SERVICE_ROLE_KEY" };
  const { data, error } = await client.rpc("acknowledge_booking_staff", {
    p_appointment_id: appointmentId, p_organization_id: actor.organizationId,
    p_staff_id: actor.staffId, p_is_manager: actor.role === "OWNER" || actor.role === "MANAGER",
  });
  if (error) return { ok: false as const, status: 503, message: BOOKING_APPROVAL_SQL_HINT };
  const outcome = String((data as Record<string, unknown> | null)?.outcome ?? "");
  if (outcome === "NOT_FOUND") return { ok: false as const, status: 404, message: "找不到已通過的預約" };
  if (outcome === "FORBIDDEN") return { ok: false as const, status: 403, message: "只有被預約員工或主管可以確認" };
  return { ok: true as const, message: "員工已確認" };
}

export async function startStaffLineBind(actor: ApprovalActor, staffId: string) {
  const client = db();
  if (!client) return { ok: false as const, status: 503, message: "伺服器尚未設定 SUPABASE_SERVICE_ROLE_KEY" };
  const code = randomBytes(4).toString("hex").toUpperCase();
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  const { error } = await client.rpc("start_line_staff_bind_challenge", {
    p_organization_id: actor.organizationId, p_staff_id: staffId,
    p_code_hash: hashLineBindCode(actor.organizationId, code), p_expires_at: expiresAt,
  });
  if (error) return { ok: false as const, status: 503, message: BOOKING_APPROVAL_SQL_HINT };
  return { ok: true as const, code, expiresAt,
    message: "請員工在 10 分鐘內把這組碼傳到官方 LINE" };
}

async function enqueue(client: Db, input: {
  organizationId: string; appointmentId: string; kind: BookingLineNotificationKind;
  recipientStaffId: string; message: string;
}): Promise<string | null> {
  const requestId = bookingLineRequestId(input.appointmentId, input.kind, input.recipientStaffId);
  const inserted = await client.from("booking_line_notifications").insert({
    organization_id: input.organizationId, appointment_id: input.appointmentId,
    kind: input.kind, recipient_staff_id: input.recipientStaffId,
    request_id: requestId, message_text: input.message, status: "QUEUED",
  }).select("id").maybeSingle();
  if (!inserted.error && inserted.data) return String((inserted.data as { id: string }).id);
  const existing = await client.from("booking_line_notifications").select("id")
    .eq("request_id", requestId).maybeSingle();
  return existing.data ? String((existing.data as { id: string }).id) : null;
}

/** Overdue reminder: in-app list always shows it; LINE goes to bound managers. */
export async function runOverdueReminders(organizationId: string) {
  const client = db();
  if (!client) return { ok: false as const, message: "config missing", reminded: 0 };
  const uuid = await orgUuid(client, organizationId);
  if (!uuid) return { ok: false as const, message: "org mapping missing", reminded: 0 };
  const cutoff = new Date(Date.now() - approvalRemindMinutes() * 60_000).toISOString();
  const appts = await client.from("appointments").select(APPT_COLUMNS)
    .eq("organization_id", uuid).eq("status", "BOOKED")
    .eq("approval_status", "PENDING").like("app_id", "apt-member-%")
    .is("approval_reminded_at", null).lte("approval_requested_at", cutoff).limit(50);
  if (appts.error) return { ok: false as const, message: BOOKING_APPROVAL_SQL_HINT, reminded: 0 };
  const managers = await client.from("staff_auth_memberships")
    .select("user_id").eq("organization_id", organizationId)
    .eq("is_active", true).in("role", ["OWNER", "MANAGER"]);
  const managerIds = ((managers.data ?? []) as { user_id: string }[]).map((m) => String(m.user_id));
  let reminded = 0;
  for (const row of appts.data ?? []) {
    const a = mapAppointment(row as Record<string, unknown>);
    for (const managerId of managerIds) {
      const id = await enqueue(client, {
        organizationId, appointmentId: a.id, kind: "MANAGER_OVERDUE",
        recipientStaffId: managerId,
        message: buildManagerOverdueMessage({ ...a, appUrl: process.env[BOOKING_APPROVAL_APP_URL_ENV] }),
      });
      if (id) await attemptPush(client, organizationId, id);
    }
    await client.from("appointments")
      .update({ approval_reminded_at: new Date().toISOString() }).eq("id", a.id);
    reminded += 1;
  }
  return { ok: true as const, message: "done", reminded };
}

export { buildStaffApprovedMessage };

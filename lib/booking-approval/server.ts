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
import { hashLineBindCode, hashLineUserId, isLineUserId } from "@/lib/line/line-bind";
import {
  executeLinePushMessagesHttp, executeLineReplyHttp, executeLineTestPushHttp,
} from "@/lib/line/line-push-adapter";
import {
  BOOKING_APPROVAL_APP_URL_ENV, approvalRemindMinutes, bookingLineRequestId,
  buildCustomerRejectedMessage, buildManagerApprovalTemplateMessage,
  buildManagerApprovalTextFallbackMessage, shouldAutoRetryManagerNew,
  buildManagerNewMessage, buildManagerOverdueMessage, buildStaffApprovedMessage,
  partyInfoFromNote, stripPartyPrefix,
  canRetryNotification, parseBookingApprovalPostback,
  BOOKING_APPROVAL_LIST_OR_FILTER, isApprovalOverdue,
  isBookingApprovalLinePushOpen, isCustomerReminderKind, isPendingApproval,
  type BookingLineNotificationKind,
} from "./domain";
import {
  appointmentReminderTemplateVars, buildAppointmentReminderMessages,
  buildManagerRescheduleMessage, isAppointmentReminderPushOpen,
  renderAppointmentReminderTemplate, templateUsesReminderBalances,
  UNKNOWN_REMINDER_BALANCES,
} from "@/lib/line/automations/appointment-reminder-confirm";
import { resolveAppointmentReminderBalances } from "@/lib/line/automations/appointment-reminder-balances-server";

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

const APPT_COLUMNS = "id,app_id,organization_id,customer_id,staff_id,staff_name_snapshot,customer_name_snapshot,service_name_snapshot,starts_at,ends_at,status,customer_note,created_at,approval_status,approval_requested_at,approval_decided_at,approval_decided_by_staff_id,rejection_reason,staff_ack_status,staff_ack_at,staff_ack_by_staff_id";

function mapAppointment(row: Record<string, unknown>) {
  const requestedAt = (row.approval_requested_at as string | null) ?? (row.created_at as string);
  // 同行2人・第N位 (+ companion course/staff) or legacy 預約人數 prefix.
  const party = partyInfoFromNote(row.customer_note as string | null);
  return {
    id: String(row.id), appId: String(row.app_id ?? ""),
    staffId: String(row.staff_id ?? ""), staffName: String(row.staff_name_snapshot ?? ""),
    customerName: String(row.customer_name_snapshot ?? ""),
    serviceName: String(row.service_name_snapshot ?? ""),
    startsAt: String(row.starts_at), endsAt: String(row.ends_at),
    status: String(row.status), ...party,
    customerNote: stripPartyPrefix(row.customer_note as string | null) || null,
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
  // Owner binding from the existing LINE owner-bind flow (one per org).
  // Read may fail before the manager-approval SQL grants service_role;
  // surface as "unknown" instead of pretending bound/unbound.
  const ownerBinding = await client.from("line_owner_recipients")
    .select("staff_user_id,line_user_id_hint,bound_at")
    .eq("organization_id", actor.organizationId).maybeSingle();
  return { ok: true as const, data: {
    pending, decided,
    notifications: notifs.error ? [] : (notifs.data ?? []),
    bindings: bindings.error ? [] : (bindings.data ?? []),
    staff: members.error ? [] : (members.data ?? []),
    ownerBinding: ownerBinding.error ? null : (ownerBinding.data ?? null),
    ownerBindingReadable: !ownerBinding.error,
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
  const kind = String(n.kind ?? "") as BookingLineNotificationKind;
  // Reminder kinds have their own fail-closed gate; manager/staff/customer
  // approval kinds keep the existing booking-approval gate. Preview mode
  // (neither env opened) records SEND_CLOSED and never sends.
  const pushGateOpen = isCustomerReminderKind(kind)
    ? isAppointmentReminderPushOpen(organizationId)
    : isBookingApprovalLinePushOpen(organizationId);
  if (!pushGateOpen) {
    return finish("SEND_CLOSED", isCustomerReminderKind(kind)
      ? "預約提醒推播開關未開啟（BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_OPEN／ORG），預覽模式尚未發送"
      : "LINE 推播開關未開啟（BEAUTY_OS_BOOKING_APPROVAL_LINE_PUSH_OPEN／ORG），尚未發送");
  }
  const recipientId = String(n.recipient_staff_id ?? "");
  // Resolve the recipient LINE user id by kind. Fail-closed: any missing
  // binding / unverified customer / unreadable secret records UNBOUND.
  let recipientCipher = "";
  let recipientCustomerAppId = "";
  let unboundMessage = "收件人尚未綁定官方 LINE，尚未發送";
  if (kind === "CUSTOMER_REJECTED" || isCustomerReminderKind(kind)) {
    // recipient_staff_id column holds the customer key (customers.id uuid).
    const cust = await client.from("customers").select("id,app_id")
      .eq("id", recipientId).maybeSingle();
    recipientCustomerAppId =
      String((cust.data as { app_id?: string } | null)?.app_id ?? "");
    const keys = [recipientId, recipientCustomerAppId].filter(Boolean);
    const binding = await client.from("line_customer_bindings")
      .select("id,verified,status,confirmed_at")
      .eq("organization_id", organizationId).in("customer_id", keys)
      .eq("verified", true).eq("status", "active")
      .not("confirmed_at", "is", null).maybeSingle();
    const bindingId = String((binding.data as { id?: string } | null)?.id ?? "");
    if (!binding.error && bindingId) {
      const secret = await client.from("line_customer_binding_secrets")
        .select("line_user_id_cipher").eq("binding_id", bindingId).maybeSingle();
      recipientCipher = String(
        (secret.data as { line_user_id_cipher?: string } | null)?.line_user_id_cipher ?? "");
    }
    unboundMessage = isCustomerReminderKind(kind)
      ? "客人尚未綁定（或未驗證）官方 LINE，預約提醒尚未發送"
      : "客人尚未綁定（或未驗證）官方 LINE，拒絕通知尚未發送；請改用電話等管道聯絡客人";
  } else {
    const binding = await client.from("line_staff_recipients")
      .select("line_user_id_cipher,status")
      .eq("organization_id", organizationId)
      .eq("staff_id", recipientId).maybeSingle();
    if (!binding.error
        && (binding.data as { status?: string } | null)?.status === "active") {
      recipientCipher = String(
        (binding.data as { line_user_id_cipher?: string } | null)?.line_user_id_cipher ?? "");
    }
    if (!recipientCipher.startsWith("v1.")
        && (kind === "MANAGER_NEW" || kind === "MANAGER_OVERDUE"
          || kind === "MANAGER_RESCHEDULE")) {
      // Fallback: manager bound through the existing owner-bind flow
      // (line_owner_recipients, one per org) instead of a staff bind code.
      const owner = await client.from("line_owner_recipients")
        .select("staff_user_id").eq("organization_id", organizationId).maybeSingle();
      if (!owner.error
          && String((owner.data as { staff_user_id?: string } | null)?.staff_user_id ?? "")
            === recipientId) {
        const secret = await client.from("line_owner_recipient_secrets")
          .select("line_user_id_cipher").eq("organization_id", organizationId).maybeSingle();
        recipientCipher = String(
          (secret.data as { line_user_id_cipher?: string } | null)?.line_user_id_cipher ?? "");
      }
    }
    unboundMessage = kind === "STAFF_APPROVED"
      ? "被預約員工尚未綁定官方 LINE，尚未發送"
      : "主管尚未綁定官方 LINE（後台「預約審核」產生綁定碼，或既有店長綁定），尚未發送";
  }
  if (!recipientCipher.startsWith("v1.")) {
    return finish("UNBOUND", unboundMessage);
  }
  const secret = await client.from("line_official_account_secrets")
    .select("channel_access_token_cipher").eq("organization_id", organizationId).maybeSingle();
  const tokenCipher = (secret.data as { channel_access_token_cipher?: string } | null)
    ?.channel_access_token_cipher ?? "";
  if (secret.error || !tokenCipher.startsWith("v1.")) {
    return finish("FAILED", "找不到官方 LINE 憑證（line_official_account_secrets），尚未發送");
  }
  const token = decryptLineCredential(tokenCipher);
  const userId = decryptLineCredential(recipientCipher);
  if (!token.ok || !userId.ok || !isLineUserId(userId.plaintext)) {
    return finish("FAILED", "LINE 憑證解密失敗（檢查 BEAUTY_OS_LINE_CREDENTIAL_KEY），尚未發送");
  }
  // Manager kinds carry approve/reject postback buttons, built fresh from
  // the appointment so a stale button message is never sent after a decision.
  let messages: Record<string, unknown>[] | null = null;
  let managerTextFallback: string | null = null;
  if (kind === "MANAGER_NEW" || kind === "MANAGER_OVERDUE") {
    const appt = await client.from("appointments").select(APPT_COLUMNS)
      .eq("id", String(n.appointment_id)).maybeSingle();
    const row = appt.data as Record<string, unknown> | null;
    if (appt.error || !row) return finish("FAILED", "找不到預約，主管通知尚未發送");
    if (!isPendingApproval({
      status: String(row.status ?? ""), appId: String(row.app_id ?? ""),
      approvalStatus: (row.approval_status as string | null) ?? null,
    })) {
      return finish("FAILED", "這筆預約已審核，不再推播主管審核按鈕");
    }
    const a = mapAppointment(row);
    messages = [buildManagerApprovalTemplateMessage({
      appointmentId: a.id, customerName: a.customerName, staffName: a.staffName,
      serviceName: a.serviceName, partySize: a.partySize, partyIndex: a.partyIndex,
      companionServiceName: a.companionServiceName, companionStaffName: a.companionStaffName,
      startsAt: a.startsAt, endsAt: a.endsAt,
      overdue: kind === "MANAGER_OVERDUE",
    })];
    managerTextFallback = buildManagerApprovalTextFallbackMessage({
      customerName: a.customerName, staffName: a.staffName,
      serviceName: a.serviceName, partySize: a.partySize, partyIndex: a.partyIndex,
      companionServiceName: a.companionServiceName, companionStaffName: a.companionStaffName,
      startsAt: a.startsAt, endsAt: a.endsAt,
      overdue: kind === "MANAGER_OVERDUE",
      appUrl: process.env[BOOKING_APPROVAL_APP_URL_ENV],
    });
  }
  if (isCustomerReminderKind(kind)) {
    // Built fresh from the appointment + the store's current template so a
    // stale/cancelled booking is never reminded. Unbound customers already
    // returned UNBOUND above; the confirm buttons carry only the id.
    const appt = await client.from("appointments").select(APPT_COLUMNS)
      .eq("id", String(n.appointment_id)).maybeSingle();
    const row = appt.data as Record<string, unknown> | null;
    if (appt.error || !row) return finish("FAILED", "找不到預約，預約提醒尚未發送");
    const a = mapAppointment(row);
    if (a.status !== "BOOKED" && a.status !== "CONFIRMED") {
      return finish("FAILED", "這筆預約已取消，不再推播預約提醒");
    }
    if (a.approvalStatus === "PENDING" || a.approvalStatus === "REJECTED") {
      return finish("FAILED", "這筆預約尚待主管審核或已拒絕，不推播預約提醒");
    }
    if (Date.parse(a.startsAt) <= Date.now()) {
      return finish("FAILED", "預約時間已過，不再推播預約提醒");
    }
    const rule = await client.from("line_automation_rules")
      .select("enabled,message_template")
      .eq("organization_id", organizationId)
      .eq("automation_type", "appointment_reminder").maybeSingle();
    if (rule.error || (rule.data as { enabled?: unknown } | null)?.enabled !== true) {
      return finish("SEND_CLOSED", "後台預約提醒未啟用，尚未發送");
    }
    const template = String(
      (rule.data as { message_template?: unknown } | null)?.message_template ?? "");
    // Balances are the appointment customer's own Finance numbers, and
    // only when the template actually uses them. The appointment's
    // customer must be exactly the verified-bound recipient; any
    // mismatch fails closed instead of risking another person's money
    // in this LINE message. Unknown balances drop their template line
    // (never a fake NT$0); the reminder itself still sends.
    const appointmentCustomerId = String(row.customer_id ?? "");
    if (!appointmentCustomerId || appointmentCustomerId !== recipientId) {
      return finish("FAILED", "預約客人與 LINE 收件人不一致，預約提醒尚未發送");
    }
    const balances = templateUsesReminderBalances(template)
      ? await resolveAppointmentReminderBalances({
          organizationId,
          bookingCustomerId: appointmentCustomerId,
          bookingCustomerAppId: recipientCustomerAppId,
        })
      : UNKNOWN_REMINDER_BALANCES;
    const rendered = renderAppointmentReminderTemplate(template,
      appointmentReminderTemplateVars({
        customerName: a.customerName, serviceName: a.serviceName,
        staffName: a.staffName, storeName: "", startsAt: a.startsAt,
        balances,
      }));
    messages = buildAppointmentReminderMessages({
      appointmentId: a.id, renderedText: rendered,
    });
  }
  // Claim: only one concurrent attempt may move QUEUED/FAILED/... -> SENDING.
  const claimed = await client.from("booking_line_notifications")
    .update({ status: "SENDING", claimed_at: new Date().toISOString() })
    .eq("id", notificationId).eq("status", String(n.status)).select("id");
  if (claimed.error || !claimed.data?.length) {
    return { status: "SENDING", message: "另一位主管正在發送，未重複推播" };
  }
  const result = messages
    ? await executeLinePushMessagesHttp({
        accessToken: token.plaintext, lineUserId: userId.plaintext,
        messages, requestId: String(n.request_id), pushOpen: true,
      })
    : await executeLineTestPushHttp({
        accessToken: token.plaintext, lineUserId: userId.plaintext,
        textBody: String(n.message_text ?? ""), requestId: String(n.request_id),
        testPushOpen: true, // our own fail-closed gate above replaces the test-push gate
      });
  if (result.httpOk) {
    return finish("ACCEPTED", "LINE 已接受推播", {
      line_request_id: result.lineRequestId, http_status: result.httpStatus,
    });
  }
  // Buttons template rejected (HTTP 400): the bound manager must still be
  // notified, so fall back once to a plain-text message pointing at the
  // backstage approval list. A distinct request id gives the fallback its
  // own LINE retry key (same key + different body would conflict).
  if (managerTextFallback && result.httpStatus === 400) {
    const fallback = await executeLinePushMessagesHttp({
      accessToken: token.plaintext, lineUserId: userId.plaintext,
      messages: [{ type: "text", text: managerTextFallback }],
      requestId: `${String(n.request_id)}:text-fallback-v1`, pushOpen: true,
    });
    if (fallback.httpOk) {
      return finish("ACCEPTED",
        "按鈕訊息被 LINE 拒絕"
        + `${result.errorDetail ? `（HTTP 400：${result.errorDetail}）` : "（HTTP 400）"}`
        + "，已改用文字備援通知主管（到後台審核）", {
          line_request_id: fallback.lineRequestId, http_status: fallback.httpStatus,
        });
    }
    return finish("FAILED",
      `LINE 按鈕訊息失敗（HTTP 400${result.errorDetail ? `：${result.errorDetail}` : ""}），`
      + `文字備援也失敗（HTTP ${fallback.httpStatus ?? "—"}`
      + `${fallback.errorDetail ? `：${fallback.errorDetail}` : ""}），可重試`,
      { line_request_id: fallback.lineRequestId ?? result.lineRequestId,
        http_status: fallback.httpStatus ?? result.httpStatus });
  }
  return finish("FAILED",
    result.timedOut ? "LINE 推播逾時，結果未確認；可用同一紀錄重試（Retry-Key 相同）"
      : `LINE 推播失敗（HTTP ${result.httpStatus ?? "—"}`
        + `${result.errorDetail ? `：${result.errorDetail}` : ""}），可重試`,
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
  if (decision === "REJECTED") {
    // Slot already released by the RPC. Notify the customer if they have a
    // verified LINE binding; otherwise the outbox records UNBOUND honestly.
    // Staff are never pushed for a rejection.
    let customerKey = String(outcome.customer_id ?? "");
    if (!customerKey) {
      const appt = await client.from("appointments").select("customer_id")
        .eq("id", appointmentId).maybeSingle();
      customerKey = String(
        (appt.data as { customer_id?: string } | null)?.customer_id ?? "");
    }
    if (customerKey) {
      const notificationId = await enqueue(client, {
        organizationId: actor.organizationId, appointmentId,
        kind: "CUSTOMER_REJECTED", recipientStaffId: customerKey,
        message: buildCustomerRejectedMessage({
          customerName: String(outcome.customer_name ?? ""),
          serviceName: String(outcome.service_name ?? ""),
          startsAt: String(outcome.starts_at ?? ""), endsAt: String(outcome.ends_at ?? ""),
          reason,
        }),
      });
      push = notificationId
        ? await attemptPush(client, actor.organizationId, notificationId)
        : { status: "FAILED", message: "客人通知紀錄建立失敗，請到清單重試" };
    } else {
      push = { status: "UNBOUND", message: "找不到客人識別，拒絕通知未發送；請改用電話等管道聯絡客人" };
    }
  }
  if (decision === "APPROVED") {
    const { data: noteRow } = await client.from("appointments")
      .select("customer_note").eq("id", appointmentId).maybeSingle();
    const notificationId = await enqueue(client, {
      organizationId: actor.organizationId, appointmentId,
      kind: "STAFF_APPROVED", recipientStaffId: String(outcome.staff_id ?? ""),
      message: buildStaffApprovedMessage({
        customerName: String(outcome.customer_name ?? ""),
        serviceName: String(outcome.service_name ?? ""),
        startsAt: String(outcome.starts_at ?? ""), endsAt: String(outcome.ends_at ?? ""),
        ...partyInfoFromNote((noteRow as { customer_note?: string } | null)?.customer_note),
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
  const { id } = await enqueueTracked(client, input);
  return id;
}

async function enqueueTracked(client: Db, input: {
  organizationId: string; appointmentId: string; kind: BookingLineNotificationKind;
  recipientStaffId: string; message: string;
}): Promise<{ id: string | null; created: boolean; status: string | null;
  attempts: number; lastError: string | null; updatedAt: string | null }> {
  const requestId = bookingLineRequestId(input.appointmentId, input.kind, input.recipientStaffId);
  const inserted = await client.from("booking_line_notifications").insert({
    organization_id: input.organizationId, appointment_id: input.appointmentId,
    kind: input.kind, recipient_staff_id: input.recipientStaffId,
    request_id: requestId, message_text: input.message, status: "QUEUED",
  }).select("id,status").maybeSingle();
  if (!inserted.error && inserted.data) {
    return { id: String((inserted.data as { id: string }).id), created: true,
      status: "QUEUED", attempts: 0, lastError: null, updatedAt: null };
  }
  const existing = await client.from("booking_line_notifications")
    .select("id,status,attempts,last_error,updated_at")
    .eq("request_id", requestId).maybeSingle();
  if (!existing.data) {
    return { id: null, created: false, status: null,
      attempts: 0, lastError: null, updatedAt: null };
  }
  const row = existing.data as Record<string, unknown>;
  return { id: String(row.id), created: false,
    status: String(row.status ?? "") || null,
    attempts: Number(row.attempts ?? 0),
    lastError: (row.last_error as string | null) ?? null,
    updatedAt: (row.updated_at as string | null) ?? null };
}

async function managerStaffIds(client: Db, organizationId: string): Promise<string[]> {
  const managers = await client.from("staff_auth_memberships")
    .select("user_id").eq("organization_id", organizationId)
    .eq("is_active", true).in("role", ["OWNER", "MANAGER"]);
  return ((managers.data ?? []) as { user_id: string }[]).map((m) => String(m.user_id));
}

/**
 * New pending bookings -> push every bound manager a buttons message.
 * Member bookings are created on the member site (DB trigger marks PENDING),
 * so the backend discovers them by scanning (cron, every minute). Outbox
 * unique (appointment, kind, recipient) makes re-scans idempotent; rows
 * recorded SEND_CLOSED/UNBOUND are retried once the gate opens / binding
 * exists, while the booking is still pending and in the future.
 */
export async function notifyManagersNewPending(organizationId: string) {
  const client = db();
  if (!client) return { ok: false as const, message: "config missing", notified: 0 };
  const uuid = await orgUuid(client, organizationId);
  if (!uuid) return { ok: false as const, message: "org mapping missing", notified: 0 };
  const since = new Date(Date.now() - 72 * 60 * 60_000).toISOString();
  const appts = await client.from("appointments").select(APPT_COLUMNS)
    .eq("organization_id", uuid).eq("status", "BOOKED")
    .eq("approval_status", "PENDING").like("app_id", "apt-member-%")
    .gte("approval_requested_at", since)
    .gt("starts_at", new Date().toISOString())
    .order("approval_requested_at", { ascending: true }).limit(50);
  if (appts.error) return { ok: false as const, message: BOOKING_APPROVAL_SQL_HINT, notified: 0 };
  const managerIds = await managerStaffIds(client, organizationId);
  const gateOpen = isBookingApprovalLinePushOpen(organizationId);
  let notified = 0;
  for (const row of appts.data ?? []) {
    const a = mapAppointment(row as Record<string, unknown>);
    for (const managerId of managerIds) {
      const tracked = await enqueueTracked(client, {
        organizationId, appointmentId: a.id, kind: "MANAGER_NEW",
        recipientStaffId: managerId,
        message: buildManagerNewMessage({ ...a, appUrl: process.env[BOOKING_APPROVAL_APP_URL_ENV] }),
      });
      if (!tracked.id) continue;
      // Attempt on first sight (records SEND_CLOSED/UNBOUND honestly).
      // Each manager row is independent: unbound managers record UNBOUND
      // without blocking bound ones. Auto-retry is bounded (see
      // shouldAutoRetryManagerNew) so permanent failures do not spin
      // every minute; legacy HTTP-400 rows get one re-attempt that now
      // includes the plain-text fallback.
      if (tracked.created || (gateOpen && shouldAutoRetryManagerNew(tracked))) {
        await attemptPush(client, organizationId, tracked.id);
        notified += 1;
      }
    }
  }
  return { ok: true as const, message: "done", notified };
}

/**
 * Manager tapped 確定通過/拒絕 in LINE. Caller (webhook route) has already
 * verified the Channel Secret signature and claimed the webhook event.
 * Identity: bound LINE user -> staff (hash lookup, or owner-bind cipher
 * compare) -> active OWNER/MANAGER membership. Decision goes through the
 * same decideBookingApproval as the backstage, so double taps / backstage
 * races hit ALREADY_DECIDED and never double-push.
 */
export async function handleManagerLinePostback(input: {
  organizationId: string; lineUserId: string; data: string | null;
  replyToken: string | null;
}): Promise<{ handled: boolean; outcome: string }> {
  const parsed = parseBookingApprovalPostback(input.data);
  if (!parsed || !isLineUserId(input.lineUserId)) {
    return { handled: false, outcome: "NOT_BOOKING_APPROVAL" };
  }
  const client = db();
  const reply = async (text: string) => {
    if (!client || !input.replyToken) return;
    const secret = await client.from("line_official_account_secrets")
      .select("channel_access_token_cipher")
      .eq("organization_id", input.organizationId).maybeSingle();
    const cipher = (secret.data as { channel_access_token_cipher?: string } | null)
      ?.channel_access_token_cipher ?? "";
    const token = cipher.startsWith("v1.") ? decryptLineCredential(cipher) : null;
    if (!token?.ok) return;
    await executeLineReplyHttp({
      accessToken: token.plaintext, replyToken: input.replyToken,
      messages: [{ type: "text", text }],
    });
  };
  if (!client) return { handled: true, outcome: "CONFIG_MISSING" };

  let staffId = "";
  const byHash = await client.from("line_staff_recipients").select("staff_id,status")
    .eq("organization_id", input.organizationId)
    .eq("line_user_id_hash", hashLineUserId(input.lineUserId))
    .eq("status", "active").maybeSingle();
  if (!byHash.error && byHash.data) {
    staffId = String((byHash.data as { staff_id?: string }).staff_id ?? "");
  }
  if (!staffId) {
    const owner = await client.from("line_owner_recipients")
      .select("staff_user_id").eq("organization_id", input.organizationId).maybeSingle();
    const ownerStaffId = String(
      (owner.data as { staff_user_id?: string } | null)?.staff_user_id ?? "");
    if (!owner.error && ownerStaffId) {
      const secret = await client.from("line_owner_recipient_secrets")
        .select("line_user_id_cipher").eq("organization_id", input.organizationId).maybeSingle();
      const cipher = String(
        (secret.data as { line_user_id_cipher?: string } | null)?.line_user_id_cipher ?? "");
      const opened = cipher.startsWith("v1.") ? decryptLineCredential(cipher) : null;
      if (opened?.ok && opened.plaintext === input.lineUserId) staffId = ownerStaffId;
    }
  }
  const membership = staffId
    ? await client.from("staff_auth_memberships")
        .select("user_id,role,display_name,is_active")
        .eq("organization_id", input.organizationId).eq("user_id", staffId)
        .eq("is_active", true).in("role", ["OWNER", "MANAGER"]).maybeSingle()
    : { data: null, error: null };
  if (!staffId || membership.error || !membership.data) {
    await reply("這個 LINE 帳號沒有主管審核權限（需先在後台「預約審核」綁定，且身分為 OWNER／MANAGER）。");
    return { handled: true, outcome: "FORBIDDEN" };
  }
  const m = membership.data as Record<string, unknown>;
  const result = await decideBookingApproval(
    { organizationId: input.organizationId, staffId,
      role: String(m.role ?? ""), displayName: String(m.display_name ?? "") },
    parsed.appointmentId, parsed.decision, null);
  const pushNote = result.ok && result.push ? `\n${result.push.message}` : "";
  await reply(result.ok
    ? `${result.message}${pushNote}`
    : `審核未完成：${result.message}。請到後台「預約審核」確認。`);
  return { handled: true, outcome: result.ok ? parsed.decision : "FAILED" };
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
  const managerIds = await managerStaffIds(client, organizationId);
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

/**
 * Customer tapped 不方便，需改期 on the reminder confirm buttons: notify
 * every bound manager through the existing outbox/binding/gate. Rows record
 * SEND_CLOSED/UNBOUND honestly; callers must not claim managers were
 * notified unless a status comes back ACCEPTED.
 */
export async function notifyManagersRescheduleRequest(input: {
  organizationId: string; appointmentId: string;
}): Promise<{ status: string; message: string }[]> {
  const client = db();
  if (!client) return [{ status: "FAILED", message: "伺服器尚未設定 SUPABASE_SERVICE_ROLE_KEY" }];
  const appt = await client.from("appointments").select(APPT_COLUMNS)
    .eq("id", input.appointmentId).maybeSingle();
  const row = appt.data as Record<string, unknown> | null;
  if (appt.error || !row) return [{ status: "FAILED", message: "找不到預約，主管通知尚未發送" }];
  const a = mapAppointment(row);
  const managerIds = await managerStaffIds(client, input.organizationId);
  if (!managerIds.length) {
    return [{ status: "UNBOUND", message: "找不到主管帳號，改期通知尚未發送" }];
  }
  const results: { status: string; message: string }[] = [];
  for (const managerId of managerIds) {
    const tracked = await enqueueTracked(client, {
      organizationId: input.organizationId, appointmentId: a.id,
      kind: "MANAGER_RESCHEDULE", recipientStaffId: managerId,
      message: buildManagerRescheduleMessage({
        customerName: a.customerName, staffName: a.staffName,
        serviceName: a.serviceName, startsAt: a.startsAt, endsAt: a.endsAt,
        appUrl: process.env[BOOKING_APPROVAL_APP_URL_ENV],
      }),
    });
    if (!tracked.id) {
      results.push({ status: "FAILED",
        message: "主管改期通知紀錄建立失敗（Booking SQL 是否已執行？），尚未發送" });
      continue;
    }
    results.push(tracked.created || canRetryNotification(tracked.status)
      ? await attemptPush(client, input.organizationId, tracked.id)
      : { status: tracked.status ?? "QUEUED", message: "主管改期通知已建立，未重複推播" });
  }
  return results;
}

/** Shared outbox enqueue/attempt for the appointment-reminder sender. */
export async function enqueueBookingLineNotification(input: {
  organizationId: string; appointmentId: string;
  kind: BookingLineNotificationKind; recipientStaffId: string; message: string;
}): Promise<{ id: string | null; created: boolean; status: string | null;
  attempts: number; lastError: string | null; updatedAt: string | null }> {
  const client = db();
  if (!client) return { id: null, created: false, status: null,
    attempts: 0, lastError: null, updatedAt: null };
  return enqueueTracked(client, input);
}

export async function attemptBookingLinePush(
  organizationId: string, notificationId: string,
): Promise<{ status: string; message: string }> {
  const client = db();
  if (!client) return { status: "FAILED", message: "伺服器尚未設定 SUPABASE_SERVICE_ROLE_KEY" };
  return attemptPush(client, organizationId, notificationId);
}

export { buildStaffApprovedMessage };

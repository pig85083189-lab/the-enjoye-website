/**
 * Server-only appointment reminder 是/否 flow.
 *
 * Preview mode is preserved: sending needs BOTH the env gate
 * (BEAUTY_OS_APPOINTMENT_REMINDER_LINE_PUSH_OPEN=1 + ORG, default closed)
 * and the store's appointment_reminder rule enabled, plus the Booking SQL
 * (supabase/appointment_reminder_confirm.review.sql) for the outbox kinds
 * and the response RPC. Until then every path fails closed and records
 * SEND_CLOSED/UNBOUND/FAILED honestly instead of pretending to send.
 * LINE_AUTOMATION_SEND_OPEN stays false and is not reused here.
 */
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { decryptLineCredential } from "@/lib/line/line-crypto";
import { hashLineUserId, isLineUserId } from "@/lib/line/line-bind";
import { executeLineReplyHttp } from "@/lib/line/line-push-adapter";
import {
  attemptBookingLinePush, enqueueBookingLineNotification,
  notifyManagersRescheduleRequest,
} from "@/lib/booking-approval/server";
import { canRetryNotification } from "@/lib/booking-approval/domain";
import {
  RECORD_APPOINTMENT_REMINDER_RESPONSE_RPC,
  evaluateReminderResponse, isAppointmentReminderPushOpen,
  parseAppointmentReminderPostback, reminderResponseReplyText,
  type AppointmentReminderAnswer,
} from "@/lib/line/automations/appointment-reminder-confirm";
import {
  reminderFireAt, type AppointmentReminderKind,
} from "@/lib/line/automations/appointment-reminder-schedule";
import { parseLineAutomationTimingConfig } from "@/lib/line/automations/rules";

type Db = NonNullable<ReturnType<typeof createServiceRoleClient>>;

const APPT_COLUMNS =
  "id,app_id,organization_id,customer_id,customer_name_snapshot,service_name_snapshot,staff_name_snapshot,starts_at,ends_at,status,approval_status";

async function orgUuid(client: Db, organizationId: string): Promise<string | null> {
  const { data, error } = await client.from("organizations")
    .select("id").eq("app_id", organizationId).maybeSingle();
  return error || !data ? null : String((data as { id: string }).id);
}

async function replyToCustomer(
  client: Db, organizationId: string, replyToken: string | null, text: string,
): Promise<void> {
  if (!replyToken) return;
  const secret = await client.from("line_official_account_secrets")
    .select("channel_access_token_cipher")
    .eq("organization_id", organizationId).maybeSingle();
  const cipher = (secret.data as { channel_access_token_cipher?: string } | null)
    ?.channel_access_token_cipher ?? "";
  const token = cipher.startsWith("v1.") ? decryptLineCredential(cipher) : null;
  if (!token?.ok) return;
  await executeLineReplyHttp({
    accessToken: token.plaintext, replyToken,
    messages: [{ type: "text", text }],
  });
}

/**
 * Customer tapped 方便前來 / 不方便，需改期. Caller (webhook route) has
 * already verified the Channel Secret signature and claimed the webhook
 * event once. Identity: bound LINE user -> verified active customer
 * binding (hash lookup) -> must be the appointment's customer. The RPC
 * insert is the atomic anti-duplicate authority (unique appointment_id).
 */
export async function handleCustomerReminderPostback(input: {
  organizationId: string; lineUserId: string; data: string | null;
  replyToken: string | null;
}): Promise<{ handled: boolean; outcome: string }> {
  const parsed = parseAppointmentReminderPostback(input.data);
  if (!parsed || !isLineUserId(input.lineUserId)) {
    return { handled: false, outcome: "NOT_APPOINTMENT_REMINDER" };
  }
  const client = createServiceRoleClient();
  if (!client) return { handled: true, outcome: "CONFIG_MISSING" };
  const reply = (text: string) =>
    replyToCustomer(client, input.organizationId, input.replyToken, text);

  const uuid = await orgUuid(client, input.organizationId);
  const appt = uuid
    ? await client.from("appointments").select(APPT_COLUMNS)
        .eq("id", parsed.appointmentId).eq("organization_id", uuid).maybeSingle()
    : { data: null, error: null };
  const row = appt.data as Record<string, unknown> | null;
  if (!uuid || appt.error || !row) {
    await reply("找不到這筆預約，請直接聯絡店家，謝謝。");
    return { handled: true, outcome: "NOT_FOUND" };
  }
  const customerId = String(row.customer_id ?? "");

  // Verified binding for exactly this LINE user and this customer.
  const bindings = await client.from("line_customer_bindings")
    .select("customer_id,customer_uuid,verified,status,confirmed_at")
    .eq("organization_id", input.organizationId)
    .eq("line_user_id_hash", hashLineUserId(input.lineUserId))
    .eq("verified", true).eq("status", "active")
    .not("confirmed_at", "is", null).limit(10);
  const bindingMatchesCustomer = !bindings.error && (bindings.data ?? []).some((b) => {
    const r = b as Record<string, unknown>;
    return String(r.customer_uuid ?? "") === customerId
      || String(r.customer_id ?? "") === customerId;
  });

  // Existing answer (if the SQL has run) decides duplicate wording; the
  // RPC below still re-checks atomically, so a race cannot double-record.
  let existingAnswer: AppointmentReminderAnswer | null = null;
  const existing = await client.from("appointment_reminder_responses")
    .select("response").eq("organization_id", input.organizationId)
    .eq("appointment_id", parsed.appointmentId).maybeSingle();
  if (!existing.error && existing.data) {
    const value = String((existing.data as { response?: unknown }).response ?? "");
    if (value === "CONFIRMED" || value === "RESCHEDULE_REQUESTED") {
      existingAnswer = value;
    }
  }

  const decision = evaluateReminderResponse({
    answer: parsed.answer,
    appointmentStatus: String(row.status ?? ""),
    approvalStatus: (row.approval_status as string | null) ?? null,
    startsAt: String(row.starts_at ?? ""),
    existingAnswer,
    bindingMatchesCustomer,
  });
  if (decision.outcome !== "RECORD") {
    await reply(reminderResponseReplyText(decision));
    return { handled: true, outcome: decision.outcome };
  }

  const recorded = await client.rpc(RECORD_APPOINTMENT_REMINDER_RESPONSE_RPC, {
    p_organization_id: input.organizationId,
    p_appointment_id: parsed.appointmentId,
    p_customer_id: customerId,
    p_response: decision.answer,
    p_line_user_id_hash: hashLineUserId(input.lineUserId),
  });
  if (recorded.error) {
    // SQL not run yet or DB unavailable: fail closed, never claim recorded.
    await reply("目前無法記錄您的回覆，請直接聯絡店家，謝謝。");
    return { handled: true, outcome: "RECORD_FAILED" };
  }
  const outcome = (recorded.data ?? {}) as Record<string, unknown>;
  if (outcome.outcome === "ALREADY_RESPONDED") {
    const prior = outcome.response === "RESCHEDULE_REQUESTED"
      ? "RESCHEDULE_REQUESTED" as const : "CONFIRMED" as const;
    await reply(reminderResponseReplyText({ outcome: "ALREADY_RESPONDED", answer: prior }));
    return { handled: true, outcome: "ALREADY_RESPONDED" };
  }
  if (outcome.outcome !== "RECORDED") {
    await reply("目前無法記錄您的回覆，請直接聯絡店家，謝謝。");
    return { handled: true, outcome: "RECORD_FAILED" };
  }

  if (decision.answer === "RESCHEDULE_REQUESTED") {
    const pushes = await notifyManagersRescheduleRequest({
      organizationId: input.organizationId, appointmentId: parsed.appointmentId,
    });
    const managerNotified = pushes.some((p) => p.status === "ACCEPTED");
    await reply(managerNotified
      ? "已收到，已通知店家與您聯絡改期，謝謝您先告訴我們。"
      : "已收到您的回覆，店家會再與您聯絡改期；如急需改期，請直接聯絡店家。");
    return {
      handled: true,
      outcome: managerNotified
        ? "RESCHEDULE_RECORDED_MANAGER_NOTIFIED"
        : "RESCHEDULE_RECORDED_MANAGER_NOT_NOTIFIED",
    };
  }
  await reply(reminderResponseReplyText(decision));
  return { handled: true, outcome: "CONFIRMED_RECORDED" };
}

const TIMING_KIND: Record<string, {
  fireKind: AppointmentReminderKind;
  notificationKind: "CUSTOMER_REMINDER_DAY_BEFORE" | "CUSTOMER_REMINDER_HOURS_BEFORE_3";
}> = {
  day_before_morning: {
    fireKind: "day_before", notificationKind: "CUSTOMER_REMINDER_DAY_BEFORE",
  },
  hours_before_3: {
    fireKind: "hours_before_3", notificationKind: "CUSTOMER_REMINDER_HOURS_BEFORE_3",
  },
};

/**
 * Cron sender (every minute). Gate closed or rule disabled = no scan, no
 * writes, no send. Due = fire time passed within the grace window and the
 * appointment is still in the future; outbox unique (appointment, kind,
 * recipient) makes re-scans idempotent. Unbound customers are recorded
 * UNBOUND by attemptPush and never pushed.
 */
export async function runAppointmentReminders(organizationId: string) {
  if (!isAppointmentReminderPushOpen(organizationId)) {
    return { ok: true as const, status: "disabled" as const, attempted: 0 };
  }
  const client = createServiceRoleClient();
  if (!client) return { ok: false as const, status: "config_missing" as const, attempted: 0 };
  const rule = await client.from("line_automation_rules")
    .select("enabled,timing_config,message_template")
    .eq("organization_id", organizationId)
    .eq("automation_type", "appointment_reminder").maybeSingle();
  const ruleRow = rule.data as Record<string, unknown> | null;
  if (rule.error || ruleRow?.enabled !== true) {
    return { ok: true as const, status: "rule_disabled" as const, attempted: 0 };
  }
  const timingConfig = parseLineAutomationTimingConfig(ruleRow.timing_config);
  const timings = (timingConfig?.selectedTimingIds ?? [])
    .filter((id) => id in TIMING_KIND);
  if (!timings.length) {
    return { ok: true as const, status: "no_timings" as const, attempted: 0 };
  }
  const uuid = await orgUuid(client, organizationId);
  if (!uuid) return { ok: false as const, status: "org_missing" as const, attempted: 0 };

  const now = new Date();
  const horizon = new Date(now.getTime() + 36 * 60 * 60_000).toISOString();
  const appts = await client.from("appointments").select(APPT_COLUMNS)
    .eq("organization_id", uuid).eq("status", "BOOKED")
    .gt("starts_at", now.toISOString()).lte("starts_at", horizon)
    .order("starts_at", { ascending: true }).limit(100);
  if (appts.error) {
    return { ok: false as const, status: "query_failed" as const, attempted: 0 };
  }

  let attempted = 0;
  for (const raw of appts.data ?? []) {
    const row = raw as Record<string, unknown>;
    const approvalStatus = (row.approval_status as string | null) ?? null;
    if (approvalStatus === "PENDING" || approvalStatus === "REJECTED") continue;
    const customerId = String(row.customer_id ?? "");
    if (!customerId) continue;
    for (const timingId of timings) {
      const { fireKind, notificationKind } = TIMING_KIND[timingId]!;
      const fireAt = Date.parse(reminderFireAt(fireKind, String(row.starts_at)));
      // Due within a 6h grace window; older misses are not sent late.
      if (!Number.isFinite(fireAt) || fireAt > now.getTime()
          || fireAt < now.getTime() - 6 * 60 * 60_000) continue;
      const tracked = await enqueueBookingLineNotification({
        organizationId, appointmentId: String(row.id),
        kind: notificationKind, recipientStaffId: customerId,
        message: "預約提醒（方便前來／不方便，需改期）",
      });
      if (!tracked.id) continue; // kind check SQL not run: fail closed
      if (tracked.created || canRetryNotification(tracked.status)) {
        await attemptBookingLinePush(organizationId, tracked.id);
        attempted += 1;
      }
    }
  }
  return { ok: true as const, status: "done" as const, attempted };
}

export type AppointmentReminderResponseRow = {
  appointmentId: string;
  customerName: string;
  serviceName: string;
  staffName: string;
  startsAt: string;
  response: AppointmentReminderAnswer;
  respondedAt: string;
};

/** Backstage list: who confirmed / asked to reschedule. Owner-checked by caller. */
export async function listAppointmentReminderResponses(
  organizationId: string,
): Promise<{ ok: true; rows: AppointmentReminderResponseRow[] }
  | { ok: false; message: string }> {
  const client = createServiceRoleClient();
  if (!client) return { ok: false, message: "伺服器尚未設定 SUPABASE_SERVICE_ROLE_KEY" };
  const responses = await client.from("appointment_reminder_responses")
    .select("appointment_id,response,responded_at")
    .eq("organization_id", organizationId)
    .order("responded_at", { ascending: false }).limit(50);
  if (responses.error) {
    return {
      ok: false,
      message: "尚未啟用：請先在 Booking Supabase 執行 appointment_reminder_confirm.review.sql，再重新整理。",
    };
  }
  const rows = (responses.data ?? []) as Record<string, unknown>[];
  if (!rows.length) return { ok: true, rows: [] };
  const appts = await client.from("appointments").select(APPT_COLUMNS)
    .in("id", rows.map((r) => String(r.appointment_id)));
  const byId = new Map(
    ((appts.data ?? []) as Record<string, unknown>[])
      .map((r) => [String(r.id), r]),
  );
  return {
    ok: true,
    rows: rows.map((r) => {
      const a = byId.get(String(r.appointment_id)) ?? {};
      return {
        appointmentId: String(r.appointment_id),
        customerName: String(a.customer_name_snapshot ?? ""),
        serviceName: String(a.service_name_snapshot ?? ""),
        staffName: String(a.staff_name_snapshot ?? ""),
        startsAt: String(a.starts_at ?? ""),
        response: r.response === "RESCHEDULE_REQUESTED"
          ? "RESCHEDULE_REQUESTED" as const : "CONFIRMED" as const,
        respondedAt: String(r.responded_at ?? ""),
      };
    }),
  };
}

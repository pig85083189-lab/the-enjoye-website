/**
 * Server-only wiring for LINE AI 客服 (Booking Supabase project:
 * the-enjoye-beauty-os-production — same project as the LINE webhook,
 * staff bindings and services catalog).
 *
 * Fail-closed throughout: before the Booking SQL runs, settings read as
 * "not ready" and the webhook path does nothing; manager push only goes to
 * bound OWNER/MANAGER recipients and records UNBOUND honestly.
 */
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { decryptLineCredential } from "@/lib/line/line-crypto";
import { hashLineUserId, isLineUserId, lineUserIdHint } from "@/lib/line/line-bind";
import {
  executeLinePushMessagesHttp,
  executeLineReplyHttp,
} from "@/lib/line/line-push-adapter";
import { callAnthropicLineAi, isLineAiKeyConfigured } from "./anthropic";
import {
  normalizeLineAiSettings,
  type LineAiCatalogItem,
  type LineAiCategory,
  type LineAiSettings,
} from "./domain";
import { handleLineAiCustomerMessage, type LineAiLogEntry } from "./service";

export const LINE_AI_SQL_HINT =
  "尚未啟用：請先在 Booking Supabase（the-enjoye-beauty-os-production）執行 LINE AI 客服 SQL（一次一支），再重新整理。";

type Db = NonNullable<ReturnType<typeof createServiceRoleClient>>;

const SETTINGS_TABLE = "line_ai_customer_service_settings";
const LOG_TABLE = "line_ai_conversations";
const SETTINGS_COLUMNS =
  "organization_id,enabled,service_start_time,service_end_time,answer_courses,answer_store_info,answer_availability,handoff_on_booking,store_address,store_hours_text,store_phone,tone_examples,extra_handoff_keywords,updated_at";

function db(): Db | null {
  return createServiceRoleClient();
}

function settingsFromRow(row: Record<string, unknown>): LineAiSettings {
  return normalizeLineAiSettings({
    enabled: row.enabled === true,
    serviceStartTime: String(row.service_start_time ?? "").slice(0, 5),
    serviceEndTime: String(row.service_end_time ?? "").slice(0, 5),
    answerCourses: row.answer_courses !== false,
    answerStoreInfo: row.answer_store_info !== false,
    answerAvailability: row.answer_availability !== false,
    handoffOnBooking: row.handoff_on_booking !== false,
    storeAddress: typeof row.store_address === "string" ? row.store_address : "",
    storeHoursText: typeof row.store_hours_text === "string" ? row.store_hours_text : "",
    storePhone: typeof row.store_phone === "string" ? row.store_phone : "",
    toneExamples: typeof row.tone_examples === "string" ? row.tone_examples : "",
    extraHandoffKeywords:
      typeof row.extra_handoff_keywords === "string" ? row.extra_handoff_keywords : "",
  });
}

export async function loadLineAiSettings(
  organizationId: string,
): Promise<{ ready: boolean; settings: LineAiSettings }> {
  const client = db();
  if (!client) return { ready: false, settings: normalizeLineAiSettings(null) };
  const { data, error } = await client
    .from(SETTINGS_TABLE)
    .select(SETTINGS_COLUMNS)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) return { ready: false, settings: normalizeLineAiSettings(null) };
  if (!data) return { ready: true, settings: normalizeLineAiSettings(null) };
  return { ready: true, settings: settingsFromRow(data as Record<string, unknown>) };
}

export async function saveLineAiSettings(input: {
  organizationId: string;
  staffId: string;
  settings: LineAiSettings;
}): Promise<{ ok: true; settings: LineAiSettings } | { ok: false; status: number; message: string }> {
  const client = db();
  if (!client) return { ok: false, status: 503, message: "伺服器尚未設定 SUPABASE_SERVICE_ROLE_KEY" };
  const s = normalizeLineAiSettings(input.settings);
  const { error } = await client.from(SETTINGS_TABLE).upsert(
    {
      organization_id: input.organizationId,
      enabled: s.enabled,
      service_start_time: s.serviceStartTime,
      service_end_time: s.serviceEndTime,
      answer_courses: s.answerCourses,
      answer_store_info: s.answerStoreInfo,
      answer_availability: s.answerAvailability,
      handoff_on_booking: s.handoffOnBooking,
      store_address: s.storeAddress,
      store_hours_text: s.storeHoursText,
      store_phone: s.storePhone,
      tone_examples: s.toneExamples,
      extra_handoff_keywords: s.extraHandoffKeywords,
      updated_by_staff_id: input.staffId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "organization_id" },
  );
  if (error) return { ok: false, status: 503, message: LINE_AI_SQL_HINT };
  return { ok: true, settings: s };
}

/** Taipei calendar day bounds as UTC ISO instants. */
export function taipeiDayBounds(now = new Date()): { startIso: string; endIso: string } {
  const taipei = new Date(now.getTime() + 8 * 60 * 60_000);
  const startUtcMs =
    Date.UTC(taipei.getUTCFullYear(), taipei.getUTCMonth(), taipei.getUTCDate()) -
    8 * 60 * 60_000;
  return {
    startIso: new Date(startUtcMs).toISOString(),
    endIso: new Date(startUtcMs + 24 * 60 * 60_000).toISOString(),
  };
}

export async function loadLineAiDashboard(organizationId: string) {
  const { ready, settings } = await loadLineAiSettings(organizationId);
  const client = db();
  const empty = {
    ready,
    settings,
    anthropicKeyConfigured: isLineAiKeyConfigured(),
    today: { conversations: 0, aiReplied: 0, handoffs: 0 },
    recent: [] as Array<Record<string, unknown>>,
  };
  if (!client || !ready) return empty;
  const { startIso, endIso } = taipeiDayBounds();
  const todayRows = await client
    .from(LOG_TABLE)
    .select("outcome")
    .eq("organization_id", organizationId)
    .gte("created_at", startIso)
    .lt("created_at", endIso)
    .limit(2000);
  const recent = await client
    .from(LOG_TABLE)
    .select(
      "id,category,outcome,customer_text,reply_text,handoff_reason,manager_notified,created_at",
    )
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .limit(30);
  const rows = (todayRows.data ?? []) as Array<{ outcome?: string }>;
  return {
    ...empty,
    today: {
      conversations: rows.length,
      aiReplied: rows.filter((r) => r.outcome === "AI_REPLIED").length,
      handoffs: rows.filter((r) => r.outcome === "HANDOFF").length,
    },
    recent: (recent.data ?? []) as Array<Record<string, unknown>>,
  };
}

async function loadCatalog(
  client: Db,
  organizationId: string,
): Promise<LineAiCatalogItem[] | null> {
  const org = await client
    .from("organizations")
    .select("id")
    .eq("app_id", organizationId)
    .limit(2);
  if (org.error || !org.data || org.data.length !== 1) return null;
  const orgDbId = String((org.data[0] as { id: string }).id);
  const { data, error } = await client
    .from("services")
    .select("name,price_minor,duration_minutes,category,is_active")
    .eq("organization_id", orgDbId)
    .eq("is_active", true)
    .order("name")
    .limit(200);
  if (error || !data) return null;
  return (data as Array<Record<string, unknown>>)
    .filter((row) => typeof row.name === "string" && row.name.trim())
    .map((row) => ({
      name: String(row.name).trim(),
      priceTwd:
        typeof row.price_minor === "number" && row.price_minor >= 0
          ? Math.round(row.price_minor)
          : null,
      durationMinutes:
        typeof row.duration_minutes === "number" && row.duration_minutes > 0
          ? row.duration_minutes
          : null,
      category: typeof row.category === "string" && row.category.trim() ? row.category : null,
    }));
}

async function channelAccessToken(client: Db, organizationId: string): Promise<string | null> {
  const secret = await client
    .from("line_official_account_secrets")
    .select("channel_access_token_cipher")
    .eq("organization_id", organizationId)
    .maybeSingle();
  const cipher = String(
    (secret.data as { channel_access_token_cipher?: string } | null)
      ?.channel_access_token_cipher ?? "",
  );
  if (secret.error || !cipher.startsWith("v1.")) return null;
  const token = decryptLineCredential(cipher);
  return token.ok ? token.plaintext : null;
}

const CATEGORY_LABEL: Record<LineAiCategory, string> = {
  course_price: "課程／價格",
  store_info: "地址／營業資訊",
  booking: "預約詢問（需主管確認時段）",
  complaint: "客訴",
  refund: "退款",
  body_condition: "身體狀況",
  discount: "折扣要求",
  non_text: "非文字訊息",
  unknown: "需真人確認",
};

/**
 * Push bound OWNER/MANAGER recipients. Same binding sources as booking
 * approval: line_staff_recipients, plus the legacy owner-bind fallback.
 * Returns honest detail (e.g. UNBOUND) instead of pretending it sent.
 */
async function notifyManagers(
  client: Db,
  organizationId: string,
  input: { category: LineAiCategory; customerText: string; reason: string },
): Promise<{ notified: boolean; detail: string }> {
  const members = await client
    .from("staff_auth_memberships")
    .select("user_id")
    .eq("organization_id", organizationId)
    .eq("is_active", true)
    .in("role", ["OWNER", "MANAGER"]);
  const managerIds = ((members.data ?? []) as Array<{ user_id: string }>).map((m) =>
    String(m.user_id),
  );
  if (!managerIds.length) return { notified: false, detail: "no_manager_membership" };

  const token = await channelAccessToken(client, organizationId);
  if (!token) return { notified: false, detail: "line_token_unavailable" };

  const text =
    `【LINE AI 客服轉真人】${CATEGORY_LABEL[input.category]}\n` +
    `客人訊息：${input.customerText.slice(0, 300)}\n` +
    `原因：${input.reason}\n請到官方 LINE 回覆客人，紀錄在後台「LINE AI 客服」。`;

  let sent = 0;
  let unbound = 0;
  for (const managerId of managerIds) {
    let recipientCipher = "";
    const binding = await client
      .from("line_staff_recipients")
      .select("line_user_id_cipher,status")
      .eq("organization_id", organizationId)
      .eq("staff_id", managerId)
      .maybeSingle();
    if (!binding.error && (binding.data as { status?: string } | null)?.status === "active") {
      recipientCipher = String(
        (binding.data as { line_user_id_cipher?: string } | null)?.line_user_id_cipher ?? "",
      );
    }
    if (!recipientCipher.startsWith("v1.")) {
      const owner = await client
        .from("line_owner_recipients")
        .select("staff_user_id")
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (
        !owner.error &&
        String((owner.data as { staff_user_id?: string } | null)?.staff_user_id ?? "") ===
          managerId
      ) {
        const secret = await client
          .from("line_owner_recipient_secrets")
          .select("line_user_id_cipher")
          .eq("organization_id", organizationId)
          .maybeSingle();
        recipientCipher = String(
          (secret.data as { line_user_id_cipher?: string } | null)?.line_user_id_cipher ?? "",
        );
      }
    }
    if (!recipientCipher.startsWith("v1.")) {
      unbound += 1;
      continue;
    }
    const userId = decryptLineCredential(recipientCipher);
    if (!userId.ok || !isLineUserId(userId.plaintext)) {
      unbound += 1;
      continue;
    }
    const result = await executeLinePushMessagesHttp({
      accessToken: token,
      lineUserId: userId.plaintext,
      messages: [{ type: "text", text }],
      requestId: `line-ai-${organizationId}-${managerId}-${Date.now()}`,
      pushOpen: true, // settings.enabled is the explicit opt-in gate
    });
    if (result.httpOk) sent += 1;
  }
  if (sent > 0) return { notified: true, detail: `sent:${sent},unbound:${unbound}` };
  return { notified: false, detail: unbound ? "UNBOUND" : "push_failed" };
}

async function isStaffSender(
  client: Db,
  organizationId: string,
  lineUserId: string,
): Promise<boolean> {
  const byHash = await client
    .from("line_staff_recipients")
    .select("staff_id")
    .eq("organization_id", organizationId)
    .eq("line_user_id_hash", hashLineUserId(lineUserId))
    .eq("status", "active")
    .maybeSingle();
  if (!byHash.error && byHash.data) return true;
  const secret = await client
    .from("line_owner_recipient_secrets")
    .select("line_user_id_cipher")
    .eq("organization_id", organizationId)
    .maybeSingle();
  const cipher = String(
    (secret.data as { line_user_id_cipher?: string } | null)?.line_user_id_cipher ?? "",
  );
  if (!cipher.startsWith("v1.")) return false;
  const opened = decryptLineCredential(cipher);
  return opened.ok && opened.plaintext === lineUserId;
}

/**
 * Entry point from the LINE webhook route. Caller has already verified the
 * Channel Secret signature and claimed the webhook event (dedupe).
 */
export async function handleLineAiWebhookMessage(input: {
  organizationId: string;
  lineUserId: string;
  replyToken: string | null;
  text: string | null;
  messageType: string | null;
}): Promise<{ outcome: string }> {
  const client = db();
  if (!client || !isLineUserId(input.lineUserId)) return { outcome: "SKIPPED_DISABLED" };
  const { organizationId, lineUserId } = input;
  const userHash = hashLineUserId(lineUserId);
  const { startIso, endIso } = taipeiDayBounds();

  const result = await handleLineAiCustomerMessage(
    {
      loadSettings: async () => {
        const { ready, settings } = await loadLineAiSettings(organizationId);
        return ready ? settings : null;
      },
      isStaffSender: () => isStaffSender(client, organizationId, lineUserId),
      loadCatalog: () => loadCatalog(client, organizationId),
      loadHistory: async () => {
        const { data, error } = await client
          .from(LOG_TABLE)
          .select("customer_text,reply_text")
          .eq("organization_id", organizationId)
          .eq("line_user_id_hash", userHash)
          .not("reply_text", "is", null)
          .order("created_at", { ascending: false })
          .limit(4);
        if (error || !data) return [];
        return (data as Array<Record<string, unknown>>)
          .map((row) => ({
            customerText: String(row.customer_text ?? ""),
            replyText: String(row.reply_text ?? ""),
          }))
          .reverse();
      },
      countAiRepliesTodayForCustomer: async () => {
        const { data, error } = await client
          .from(LOG_TABLE)
          .select("id")
          .eq("organization_id", organizationId)
          .eq("line_user_id_hash", userHash)
          .eq("outcome", "AI_REPLIED")
          .gte("created_at", startIso)
          .lt("created_at", endIso)
          .limit(100);
        return error || !data ? 0 : data.length;
      },
      callAi: (aiInput) => callAnthropicLineAi(aiInput),
      sendReply: async (text) => {
        if (!input.replyToken) return false;
        const token = await channelAccessToken(client, organizationId);
        if (!token) return false;
        const result = await executeLineReplyHttp({
          accessToken: token,
          replyToken: input.replyToken,
          messages: [{ type: "text", text }],
        });
        return result.httpOk;
      },
      notifyManagers: (notifyInput) => notifyManagers(client, organizationId, notifyInput),
      log: async (entry: LineAiLogEntry) => {
        await client.from(LOG_TABLE).insert({
          organization_id: organizationId,
          line_user_id_hash: userHash,
          line_user_id_hint: lineUserIdHint(lineUserId),
          category: entry.category,
          outcome: entry.outcome,
          customer_text: entry.customerText,
          reply_text: entry.replyText,
          handoff_reason: entry.handoffReason,
          manager_notified: entry.managerNotified,
          manager_notify_detail: entry.managerNotifyDetail,
          model: entry.model,
        });
      },
    },
    { text: input.text, messageType: input.messageType },
  );
  return { outcome: result.outcome };
}

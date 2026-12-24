/**
 * LINE AI 客服 orchestration with injected dependencies (unit-testable).
 * server.ts wires the real DB / LINE / Anthropic implementations.
 *
 * Flow: settings gate -> service-hours gate -> guardrail pre-filter ->
 * deterministic fail-closed checks -> AI call -> output validation ->
 * reply. Every handoff path notifies managers; every handled message is
 * logged. AI output that is uncertain, unparseable, contains a forbidden
 * promise, or cites a price that is not in the backend catalog is never
 * sent to the customer.
 */
import {
  buildLineAiSystemPrompt,
  classifyGuardrail,
  handoffMessageFor,
  isWithinServiceHours,
  LINE_AI_CUSTOMER_TEXT_MAX_CHARS,
  LINE_AI_HANDOFF_MESSAGES,
  LINE_AI_MAX_REPLIES_PER_CUSTOMER_DAY,
  looksLikeAddressQuestion,
  looksLikeBookingQuestion,
  looksLikePriceQuestion,
  parseLineAiReply,
  validateLineAiReply,
  type LineAiCallResultLike,
  type LineAiCatalogItem,
  type LineAiCategory,
  type LineAiHistoryTurn,
  type LineAiOutcome,
  type LineAiReplyExample,
  type LineAiSettings,
} from "./domain";

export type LineAiLogEntry = {
  category: LineAiCategory;
  outcome: LineAiOutcome;
  customerText: string;
  replyText: string | null;
  handoffReason: string | null;
  managerNotified: boolean;
  managerNotifyDetail: string | null;
  model: string | null;
};

export type LineAiDeps = {
  loadSettings: () => Promise<LineAiSettings | null>;
  /** True when the sender is bound staff/manager (AI must not answer them). */
  isStaffSender: () => Promise<boolean>;
  loadCatalog: () => Promise<LineAiCatalogItem[] | null>;
  loadHistory: () => Promise<LineAiHistoryTurn[]>;
  /** Staff-taught examples (latest first). Optional; failure = no examples. */
  loadExamples?: () => Promise<LineAiReplyExample[]>;
  countAiRepliesTodayForCustomer: () => Promise<number>;
  callAi: (input: {
    systemPrompt: string;
    customerText: string;
    history: LineAiHistoryTurn[];
  }) => Promise<LineAiCallResultLike>;
  sendReply: (text: string) => Promise<boolean>;
  notifyManagers: (input: {
    category: LineAiCategory;
    customerText: string;
    reason: string;
  }) => Promise<{ notified: boolean; detail: string }>;
  log: (entry: LineAiLogEntry) => Promise<void>;
  now?: () => Date;
};

export type LineAiHandleResult = {
  outcome: LineAiOutcome;
  category: LineAiCategory;
  replyText: string | null;
  managerNotified: boolean;
};

export async function handleLineAiCustomerMessage(
  deps: LineAiDeps,
  input: { text: string | null; messageType: string | null },
): Promise<LineAiHandleResult> {
  const now = deps.now?.() ?? new Date();
  const incomingText = (input.text ?? "").trim().slice(0, LINE_AI_CUSTOMER_TEXT_MAX_CHARS);
  const settings = await deps.loadSettings();
  if (!settings || !settings.enabled) {
    return { outcome: "SKIPPED_DISABLED", category: "unknown", replyText: null, managerNotified: false };
  }
  // Bound staff/managers are never answered as customers (their messages to
  // the official account are internal), EXCEPT an explicit test message
  // starting with 「測試：」/「測試:」 so the owner can verify the AI from
  // their own bound LINE account. The prefix is stripped before handling.
  const staffTestMatch = incomingText.match(/^測試\s*[:：]\s*([\s\S]+)$/);
  if (await deps.isStaffSender()) {
    if (!staffTestMatch) {
      return { outcome: "SKIPPED_STAFF", category: "unknown", replyText: null, managerNotified: false };
    }
  }
  const rawText = staffTestMatch ? staffTestMatch[1].trim() : incomingText;
  const isText = input.messageType === "text" && rawText.length > 0;
  const customerText = isText ? rawText : `（非文字訊息：${input.messageType ?? "unknown"}）`;

  const finish = async (entry: LineAiLogEntry): Promise<LineAiHandleResult> => {
    await deps.log(entry).catch(() => undefined);
    return {
      outcome: entry.outcome,
      category: entry.category,
      replyText: entry.replyText,
      managerNotified: entry.managerNotified,
    };
  };

  const handoff = async (
    category: LineAiCategory,
    reason: string,
    message?: string,
  ): Promise<LineAiHandleResult> => {
    const replyText = message ?? handoffMessageFor(category);
    const [sent, notify] = await Promise.all([
      deps.sendReply(replyText).catch(() => false),
      deps
        .notifyManagers({ category, customerText, reason })
        .catch(() => ({ notified: false, detail: "notify_error" })),
    ]);
    return finish({
      category,
      outcome: sent ? "HANDOFF" : "REPLY_FAILED",
      customerText,
      replyText,
      handoffReason: reason,
      managerNotified: notify.notified,
      managerNotifyDetail: notify.detail,
      model: null,
    });
  };

  if (!isWithinServiceHours(settings, now)) {
    // Outside AI service hours: tell the customer, still alert managers so
    // complaints/refunds are not silently dropped overnight.
    const guardrail = isText
      ? classifyGuardrail(rawText, settings.extraHandoffKeywords)
      : null;
    return handoff(
      guardrail?.category ?? "unknown",
      "outside_service_hours",
      guardrail?.category === "complaint"
        ? LINE_AI_HANDOFF_MESSAGES.complaint
        : LINE_AI_HANDOFF_MESSAGES.outside_hours,
    );
  }

  if (!isText) return handoff("non_text", "non_text_message");

  const guardrail = classifyGuardrail(rawText, settings.extraHandoffKeywords);
  if (guardrail) {
    return handoff(guardrail.category, `guardrail:${guardrail.matched}`);
  }

  // Deterministic fail-closed checks before spending an AI call.
  if (!settings.answerCourses && looksLikePriceQuestion(rawText)) {
    return handoff("course_price", "answer_scope_courses_off");
  }
  if (!settings.answerStoreInfo && looksLikeAddressQuestion(rawText)) {
    return handoff("store_info", "answer_scope_store_info_off");
  }
  if (
    looksLikeAddressQuestion(rawText) &&
    !settings.storeAddress &&
    !settings.storeHoursText &&
    !settings.storePhone
  ) {
    return handoff("store_info", "store_info_not_configured");
  }
  if (!settings.answerAvailability && looksLikeBookingQuestion(rawText)) {
    return handoff("booking", "answer_scope_availability_off");
  }

  const repliesToday = await deps.countAiRepliesTodayForCustomer().catch(() => 0);
  if (repliesToday >= LINE_AI_MAX_REPLIES_PER_CUSTOMER_DAY) {
    return handoff("unknown", "daily_ai_reply_cap");
  }

  const catalog = settings.answerCourses ? await deps.loadCatalog() : [];
  if (settings.answerCourses && looksLikePriceQuestion(rawText) && !catalog?.length) {
    return handoff("course_price", "catalog_unavailable");
  }

  const history = await deps.loadHistory().catch(() => []);
  const examples = deps.loadExamples
    ? await deps.loadExamples().catch(() => [])
    : [];
  const ai = await deps.callAi({
    systemPrompt: buildLineAiSystemPrompt({ settings, catalog: catalog ?? [], examples }),
    customerText: rawText,
    history,
  });
  if (!ai.ok) {
    return handoff("unknown", `ai_${ai.reason}`, LINE_AI_HANDOFF_MESSAGES.ai_unavailable);
  }

  const parsed = parseLineAiReply(ai.text);
  if (!parsed) {
    return handoff("unknown", "ai_unparseable", LINE_AI_HANDOFF_MESSAGES.ai_unavailable);
  }
  const validation = validateLineAiReply(parsed, catalog ?? []);
  if (!validation.ok) {
    const category = parsed.intent === "unknown" ? "unknown" : parsed.intent;
    return handoff(category, validation.reason);
  }

  const sent = await deps.sendReply(parsed.reply).catch(() => false);
  if (!sent) {
    const notify = await deps
      .notifyManagers({
        category: parsed.intent,
        customerText,
        reason: "reply_send_failed",
      })
      .catch(() => ({ notified: false, detail: "notify_error" }));
    return finish({
      category: parsed.intent,
      outcome: "REPLY_FAILED",
      customerText,
      replyText: parsed.reply,
      handoffReason: "reply_send_failed",
      managerNotified: notify.notified,
      managerNotifyDetail: notify.detail,
      model: ai.model,
    });
  }

  // Booking intent: AI may ask the preferred slot, but a manager must
  // confirm it (supervisor review). Notify without changing the reply.
  let managerNotified = false;
  let managerNotifyDetail: string | null = null;
  if (parsed.intent === "booking" && settings.handoffOnBooking) {
    const notify = await deps
      .notifyManagers({ category: "booking", customerText, reason: "booking_intent" })
      .catch(() => ({ notified: false, detail: "notify_error" }));
    managerNotified = notify.notified;
    managerNotifyDetail = notify.detail;
  }

  return finish({
    category: parsed.intent,
    outcome: managerNotified ? "HANDOFF" : "AI_REPLIED",
    customerText,
    replyText: parsed.reply,
    handoffReason: managerNotified ? "booking_intent" : null,
    managerNotified,
    managerNotifyDetail,
    model: ai.model,
  });
}

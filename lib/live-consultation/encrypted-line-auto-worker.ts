import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveEncryptedConsultationRecipient } from "./encrypted-line-recipient";
import { sendEncryptedConsultationAuto, type AutomaticLineResult } from "./encrypted-line-auto-transport";

export async function processEncryptedConsultationAuto(db: SupabaseClient, messageId: string, tokenCipher: string) {
  if (process.env.VERCEL_ENV !== "production" ||
      process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN !== "true" ||
      process.env.BEAUTY_OS_CONSULTATION_LINE_ORG !== "org-the-enjoye" ||
      process.env.CONSULTATION_LINE_SINGLE_TEST_ENABLED === "true") return "disabled";

  const claim = await db.rpc("live_consultation_line_claim_v2", { p_message_id: messageId });
  const lease = claim.data?.[0];
  if (claim.error || !lease) return "not_claimed";

  const recheck = async () => {
    const result = await db.rpc("live_consultation_line_recheck_v2", {
      p_message_id: messageId, p_lease: lease.lease,
    });
    if (result.error) throw result.error;
    return result.data === true;
  };
  let result: AutomaticLineResult;
  try {
    const current = await resolveEncryptedConsultationRecipient(db, messageId);
    result = current
      ? await sendEncryptedConsultationAuto({
        ...current, messageId, tokenCipher, retryKey: lease.retry,
        recheck: async () => {
          const latest = await resolveEncryptedConsultationRecipient(db, messageId);
          if (!latest || latest.customerId !== current.customerId || latest.subjectHash !== current.subjectHash ||
              latest.recipientCipher !== current.recipientCipher) return "recipient_changed";
          return await recheck() ? "eligible" : "defer";
        },
      })
      : { status: "skipped", reason: "recipient_unavailable" };
  } catch {
    result = { status: "uncertain", reason: "confirmation_required" };
  }
  const finish = await db.rpc("live_consultation_line_finish_v2", {
    p_message_id: messageId,
    p_lease: lease.lease,
    p_result: result.status,
    p_reason: result.reason ?? null,
    p_reference: result.reference ?? null,
  });
  return !finish.error && finish.data === true ? result.status : "confirmation_required";
}

import "server-only";
import { decryptConsultationRecipient } from "./recipient-crypto";
import { decryptLineCredential } from "@/lib/line/line-crypto";
import { probeConsultationLineProfile } from "./recipient-provider-probe";
import { CONSULTATION_ORG } from "./server";

export type AutomaticLineResult = {
  status: "sent" | "failed" | "skipped" | "uncertain" | "retry" | "defer";
  reason?: string;
  reference?: string;
};

export async function sendEncryptedConsultationAuto(input: {
  messageId: string;
  customerId: string;
  subjectHash: string;
  recipientCipher: string;
  tokenCipher: string;
  retryKey: string;
  recheck: () => Promise<"eligible" | "recipient_changed" | "defer">;
}): Promise<AutomaticLineResult> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (process.env.VERCEL_ENV !== "production" ||
      process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN !== "true" ||
      process.env.BEAUTY_OS_CONSULTATION_LINE_ORG !== "org-the-enjoye" ||
      process.env.CONSULTATION_LINE_SINGLE_TEST_ENABLED === "true" ||
      !uuid.test(input.messageId) || !uuid.test(input.customerId) || !uuid.test(input.retryKey)) {
    return { status: "failed", reason: "credential_unavailable" };
  }
  const subject = decryptConsultationRecipient(input.recipientCipher, CONSULTATION_ORG, input.subjectHash);
  const token = decryptLineCredential(input.tokenCipher);
  if (!subject) return { status: "skipped", reason: "recipient_unavailable" };
  if (!token.ok || !token.plaintext.trim()) return { status: "failed", reason: "credential_unavailable" };

  const profile = await probeConsultationLineProfile(subject, token.plaintext);
  if (profile === "line_profile_unavailable") return { status: "skipped", reason: "profile_unavailable" };
  if (profile === "line_identity_mismatch") return { status: "skipped", reason: "profile_identity_mismatch" };
  if (profile === "line_credential_or_access_rejected") return { status: "failed", reason: "credential_unavailable" };
  if (profile !== "line_profile_identity_verified") return { status: "retry", reason: "profile_temporarily_unavailable" };

  const eligibility = await input.recheck();
  if (eligibility === "recipient_changed") return { status: "skipped", reason: "recipient_unavailable" };
  if (eligibility !== "eligible") return { status: "defer" };

  try {
    const response = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token.plaintext,
        "Content-Type": "application/json",
        "X-Line-Retry-Key": input.retryKey,
      },
      body: JSON.stringify({
        to: subject,
        messages: [{
          type: "text",
          text: "您的美容諮詢有新回覆囉！請返回會員中心查看最新訊息。\nhttps://the-enjoye-member.vercel.app/member",
        }],
      }),
      signal: AbortSignal.timeout(8000), cache: "no-store", redirect: "error",
    });
    const accepted = response.headers.get("x-line-accepted-request-id");
    const reference = response.headers.get("x-line-request-id")?.slice(0, 128);
    if (response.ok) return { status: "sent", reference };
    if (response.status === 409 && accepted) return { status: "sent", reference: accepted.slice(0, 128) };
    if (response.status === 429) return { status: "retry", reason: "rate_limited" };
    if (response.status >= 500) return { status: "uncertain", reason: "provider_unavailable" };
    if (response.status === 409) return { status: "uncertain", reason: "acceptance_unconfirmed" };
    return { status: "failed", reason: "line_rejected", reference };
  } catch {
    return { status: "uncertain", reason: "network_timeout" };
  }
}

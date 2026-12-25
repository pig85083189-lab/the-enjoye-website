import { NextResponse } from "next/server";
import {
  CLAIM_LINE_WEBHOOK_EVENT_RPC,
  CONSUME_LINE_CUSTOMER_BIND_PUBLIC_RPC,
  CONSUME_LINE_OWNER_BIND_PUBLIC_RPC,
  READ_LINE_WEBHOOK_CHANNEL_SECRET_CIPHER_RPC,
} from "@/lib/line/line-command";
import {
  createLineCustomerBindServerProof, hashLineBindCode, normalizeLineBindCode,
  verifyLineWebhookSignature,
} from "@/lib/line/line-bind";
import { extractLineAiWebhookEvents } from "@/lib/line/ai-customer-service/domain";
import {
  handleLineAiWebhookMessage, loadLineAiSettings,
} from "@/lib/line/ai-customer-service/server";
import { extractLinePostbackEvents } from "@/lib/booking-approval/domain";
import { handleManagerLinePostback } from "@/lib/booking-approval/server";
import { handleCustomerReminderPostback } from "@/lib/line/automations/appointment-reminder-confirm-server";
import { decryptLineCredential, encryptLineCredential } from "@/lib/line/line-crypto";
import { evaluateLineWebhookAdmission } from "@/lib/line/line-webhook-host";
import { processLineWebhookBind } from "@/lib/line/line-webhook";
import { createAnonymousClient } from "@/lib/supabase/anon";

function requestHost(request: Request): string | null {
  return request.headers.get("x-forwarded-host") ?? request.headers.get("host");
}

function json(status: number, body: { ok: boolean; bound?: boolean }) {
  return NextResponse.json(body, { status });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ organizationId: string; publicToken: string }> },
) {
  const { organizationId, publicToken } = await context.params;
  const admitted = evaluateLineWebhookAdmission({
    organizationId,
    publicToken,
    host: requestHost(request),
    pathname: new URL(request.url).pathname,
  });
  if (!admitted.allow) {
    return json(404, { ok: false });
  }
  return json(200, { ok: true, bound: false });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ organizationId: string; publicToken: string }> },
) {
  const { organizationId, publicToken } = await context.params;
  const admitted = evaluateLineWebhookAdmission({
    organizationId,
    publicToken,
    host: requestHost(request),
    pathname: new URL(request.url).pathname,
  });
  if (!admitted.allow) {
    return json(404, { ok: false });
  }
  const token = publicToken.trim();
  const supabase = createAnonymousClient();
  if (!supabase) {
    return json(503, { ok: false });
  }
  const rawBody = await request.text();
  const signature = request.headers.get("x-line-signature");
  const secrets = await supabase.rpc(READ_LINE_WEBHOOK_CHANNEL_SECRET_CIPHER_RPC, {
    p_organization_id: organizationId,
    p_public_token: token,
  });
  const payload = secrets.data && typeof secrets.data === "object" ? secrets.data : null;
  const cipher =
    payload && "channel_secret_cipher" in payload
      ? String((payload as { channel_secret_cipher?: unknown }).channel_secret_cipher ?? "")
      : "";
  const opened = cipher.startsWith("v1.") ? decryptLineCredential(cipher) : null;
  // Manager approval postback buttons: verify Channel Secret signature on
  // the raw body, claim each webhook event once (redelivery = duplicate),
  // then shared decide logic re-verifies bound manager identity/role.
  let payloadJson: unknown = null;
  try { payloadJson = JSON.parse(rawBody) as unknown; } catch { payloadJson = null; }
  const postbacks = extractLinePostbackEvents(payloadJson)
    .filter((e) => e.sourceType === "user" && e.userId && e.data);
  if (postbacks.length) {
    if (!opened?.ok || !verifyLineWebhookSignature({
      rawBody, channelSecret: opened.plaintext, signature,
    })) {
      return json(403, { ok: false });
    }
    for (const event of postbacks) {
      if (event.eventId) {
        const claimed = await supabase.rpc(CLAIM_LINE_WEBHOOK_EVENT_RPC, {
          p_organization_id: organizationId,
          p_public_token: token,
          p_event_id: event.eventId,
        });
        const row = claimed.data && typeof claimed.data === "object" ? claimed.data : {};
        if ((row as { duplicate?: unknown }).duplicate === true) continue;
      } else if (event.isRedelivery) {
        continue;
      }
      // apr:v1:* = customer reminder 方便前來／不方便需改期 buttons;
      // everything else keeps the manager approval flow.
      if ((event.data ?? "").startsWith("apr:v1:")) {
        await handleCustomerReminderPostback({
          organizationId, lineUserId: event.userId!, data: event.data,
          replyToken: event.replyToken,
        });
      } else {
        await handleManagerLinePostback({
          organizationId, lineUserId: event.userId!, data: event.data,
          replyToken: event.replyToken,
        });
      }
    }
    return json(200, { ok: true, bound: false });
  }
  // LINE AI 客服: customer messages that are not bind codes. Only runs when
  // the backend switch is on (default off = previous behaviour untouched).
  // Signature is verified and each event claimed once before any reply, so
  // redelivery never double-replies. Bind-code messages keep the bind flow.
  const aiEvents = extractLineAiWebhookEvents(payloadJson).filter(
    (e) => e.userId && !(e.messageType === "text" && normalizeLineBindCode(e.text)),
  );
  const hasBindCandidate = extractLineAiWebhookEvents(payloadJson).some(
    (e) => e.messageType === "text" && normalizeLineBindCode(e.text),
  );
  if (aiEvents.length) {
    // Same signature gate the bind flow applied to text messages before:
    // unauthenticated payloads are rejected whether AI is on or off.
    if (!opened?.ok || !verifyLineWebhookSignature({
      rawBody, channelSecret: opened.plaintext, signature,
    })) {
      return json(403, { ok: false });
    }
    const aiSettings = await loadLineAiSettings(organizationId);
    if (aiSettings.ready && aiSettings.settings.enabled) {
      for (const event of aiEvents) {
        if (event.eventId) {
          const claimed = await supabase.rpc(CLAIM_LINE_WEBHOOK_EVENT_RPC, {
            p_organization_id: organizationId,
            p_public_token: token,
            p_event_id: event.eventId,
          });
          const row = claimed.data && typeof claimed.data === "object" ? claimed.data : {};
          if ((row as { duplicate?: unknown }).duplicate === true) continue;
        } else if (event.isRedelivery) {
          continue;
        }
        const aiResult = await handleLineAiWebhookMessage({
          organizationId,
          lineUserId: event.userId!,
          replyToken: event.replyToken,
          text: event.text,
          messageType: event.messageType,
        });
        // De-identified outcome only (no message text / user id) so a
        // silent no-reply can be diagnosed from runtime logs.
        console.info("line-ai outcome", aiResult.outcome);
      }
      if (!hasBindCandidate) return json(200, { ok: true, bound: false });
    } else if (!hasBindCandidate) {
      // AI off and nothing to bind: acknowledge without claiming the event,
      // exactly as before this feature existed.
      return json(200, { ok: true, bound: false });
    }
  }
  const result = await processLineWebhookBind({
    organizationId,
    rawBody,
    signature,
    channelSecret: opened && opened.ok ? opened.plaintext : null,
    encryptUserId: (userId) => {
      const packed = encryptLineCredential(userId);
      return packed.ok ? { cipher: packed.cipher, keyId: packed.keyId } : null;
    },
    claimEvent: async (eventId) => {
      const claimed = await supabase.rpc(CLAIM_LINE_WEBHOOK_EVENT_RPC, {
        p_organization_id: organizationId,
        p_public_token: token,
        p_event_id: eventId,
      });
      const row = claimed.data && typeof claimed.data === "object" ? claimed.data : {};
      return { duplicate: (row as { duplicate?: unknown }).duplicate === true };
    },
    consume: async (bind) => {
      const owner = await supabase.rpc(CONSUME_LINE_OWNER_BIND_PUBLIC_RPC, {
        p_organization_id: bind.organizationId,
        p_public_token: token,
        p_code: bind.code,
        p_line_user_id_cipher: bind.cipher,
        p_line_user_id_hint: bind.hint,
        p_key_id: bind.keyId,
      });
      const ownerRow = owner.data && typeof owner.data === "object" ? owner.data : {};
      if ((ownerRow as { bound?: unknown }).bound === true) {
        return { bound: true };
      }
      if (!bind.eventId || !opened || !opened.ok) {
        return { bound: false, reason: "invalid_input" };
      }
      const issuedAt = new Date();
      const proof = createLineCustomerBindServerProof({
        channelSecret: opened.plaintext,
        organizationId: bind.organizationId,
        publicToken: token,
        eventId: bind.eventId,
        code: bind.code,
        userIdHash: bind.userIdHash,
        cipher: bind.cipher,
        hint: bind.hint,
        keyId: bind.keyId,
        issuedAt,
      });
      const customer = await supabase.rpc(CONSUME_LINE_CUSTOMER_BIND_PUBLIC_RPC, {
        p_organization_id: bind.organizationId,
        p_public_token: token,
        p_code: bind.code,
        p_event_id: bind.eventId,
        p_proof: proof.proofHex,
        p_proof_issued_at: issuedAt.toISOString(),
        p_line_user_id_cipher: bind.cipher,
        p_line_user_id_hint: bind.hint,
        p_line_user_id_hash: bind.userIdHash,
        p_key_id: bind.keyId,
      });
      const row = customer.data && typeof customer.data === "object" ? customer.data : {};
      if ((row as { captured?: unknown }).captured !== true) {
        // Staff binding (booking-approval push recipient), same 8-char code flow.
        const staff = await supabase.rpc("consume_line_staff_bind_challenge_public", {
          p_organization_id: bind.organizationId,
          p_code_hash: hashLineBindCode(bind.organizationId, bind.code),
          p_line_user_id_cipher: bind.cipher,
          p_line_user_id_hint: bind.hint,
          p_line_user_id_hash: bind.userIdHash,
          p_key_id: bind.keyId,
        });
        const staffRow = staff.data && typeof staff.data === "object" ? staff.data : {};
        if ((staffRow as { bound?: unknown }).bound === true) return { bound: true };
      }
      return {
        bound: (row as { captured?: unknown }).captured === true,
        reason: (
          row as {
            reason?: "invalid_input" | "expired" | "attempt_limited" | "throttled" | "unauthorized" | "duplicate";
          }
        ).reason,
      };
    },
  });
  if (!result.ok && result.reason === "unauthorized") {
    return json(403, { ok: false });
  }
  return json(200, { ok: true, bound: result.ok ? result.bound : false });
}

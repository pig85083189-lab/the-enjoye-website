/**
 * Server-only LINE Push adapter for Owner self-test.
 * Independent of Broadcast. Defaults closed. Timeout must not retry.
 * On HTTP failure keep status, LINE request id and a sanitized error
 * detail (LINE message/details only, ids and tokens stripped) so the
 * outbox records the real rejection reason instead of a bare HTTP code.
 */

import { LINE_API_ORIGIN, LINE_PUSH_PATH, LINE_REPLY_PATH } from "@/lib/line/line-command";
import { LINE_BROADCAST_TEXT_MAX, LINE_TEST_PUSH_OPEN } from "@/lib/line/line-flag";
import { isLineUserId } from "@/lib/line/line-bind";
import {
  isLineRetryKey,
  lineRetryKeyFromRequestId,
} from "@/lib/line/line-retry-key";
import type { LineBroadcastHttpResult } from "@/lib/line/line-send-adapter";
import type { LineHttpErrorClass } from "@/lib/line/line-types";

function sanitizeLineErrorText(text: string): string {
  return text
    .replace(/U[0-9a-f]{32}/gi, "U***")
    .replace(/Bearer\s+\S+/gi, "Bearer ***")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/** Extract LINE's error message/details from a failed response, sanitized. */
export async function readLineErrorDetail(response: Response): Promise<string | null> {
  try {
    const body = await response.clone().json() as {
      message?: unknown;
      details?: Array<{ message?: unknown; property?: unknown }>;
    };
    const parts: string[] = [];
    if (typeof body.message === "string" && body.message.trim()) parts.push(body.message);
    for (const detail of Array.isArray(body.details) ? body.details : []) {
      const property = typeof detail.property === "string" ? detail.property : "";
      const message = typeof detail.message === "string" ? detail.message : "";
      const joined = [property, message].filter(Boolean).join(": ");
      if (joined) parts.push(joined);
    }
    const detail = sanitizeLineErrorText(parts.join("；"));
    return detail || null;
  } catch {
    return null;
  }
}

function closedResult(): LineBroadcastHttpResult {
  return { timedOut: false, httpOk: false, lineRequestId: null, httpStatus: null };
}

function localRefuse(errorClass: LineHttpErrorClass): LineBroadcastHttpResult {
  return {
    timedOut: false,
    httpOk: false,
    lineRequestId: null,
    httpStatus: null,
    localErrorClass: errorClass,
  };
}

export type LineTestPushHttpInspection = {
  method: string | undefined;
  path: string;
  contentType: string | undefined;
  authorizationScheme: "Bearer" | "missing";
  retryKeyIsUuid: boolean;
  retryKeyUsesInternalPrefix: boolean;
  hasTo: boolean;
  toIsLineUserId: boolean;
  messageCount: number;
  firstMessageType: string | null;
  textLength: number;
};

export function inspectLineTestPushHttpRequest(
  url: string,
  init?: RequestInit,
): LineTestPushHttpInspection {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const retryKey = headers["X-Line-Retry-Key"] ?? "";
  let body: { to?: unknown; messages?: Array<{ type?: unknown; text?: unknown }> } = {};
  try {
    body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as typeof body;
  } catch {
    body = {};
  }
  const first = Array.isArray(body.messages) ? body.messages[0] : undefined;
  const to = typeof body.to === "string" ? body.to : "";
  return {
    method: init?.method,
    path: url,
    contentType: headers["Content-Type"],
    authorizationScheme: headers.Authorization?.startsWith("Bearer ") ? "Bearer" : "missing",
    retryKeyIsUuid: isLineRetryKey(retryKey),
    retryKeyUsesInternalPrefix: /^(ltsq-|lbrq-)/.test(retryKey),
    hasTo: to.length > 0,
    toIsLineUserId: isLineUserId(to),
    messageCount: Array.isArray(body.messages) ? body.messages.length : 0,
    firstMessageType: typeof first?.type === "string" ? first.type : null,
    textLength: typeof first?.text === "string" ? first.text.length : 0,
  };
}

export async function executeLineTestPushHttp(input: {
  accessToken: string;
  lineUserId: string;
  textBody: string;
  requestId: string;
  testPushOpen?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<LineBroadcastHttpResult> {
  if (typeof window !== "undefined") {
    throw new Error("LINE push adapter cannot run in the browser");
  }
  if (!(input.testPushOpen ?? LINE_TEST_PUSH_OPEN)) {
    return closedResult();
  }
  const text = input.textBody ?? "";
  if (!text.trim() || text.length > LINE_BROADCAST_TEXT_MAX) {
    return localRefuse("invalid_message");
  }
  if (!isLineUserId(input.lineUserId)) {
    return localRefuse("invalid_recipient");
  }
  const retryKey = lineRetryKeyFromRequestId(input.requestId);
  if (!isLineRetryKey(retryKey) || /^(ltsq-|lbrq-)/.test(retryKey)) {
    return localRefuse("invalid_retry_key");
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetchImpl(`${LINE_API_ORIGIN}${LINE_PUSH_PATH}`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
        "X-Line-Retry-Key": retryKey,
      },
      body: JSON.stringify({
        to: input.lineUserId,
        messages: [{ type: "text", text }],
      }),
    });
    return {
      timedOut: false,
      httpOk: response.ok,
      lineRequestId: response.headers.get("x-line-request-id"),
      httpStatus: response.status,
      errorDetail: response.ok ? null : await readLineErrorDetail(response),
    };
  } catch (error) {
    const timedOut =
      (error instanceof Error && error.name === "AbortError") ||
      /timeout|aborted/i.test(error instanceof Error ? error.message : "");
    return { timedOut, httpOk: false, lineRequestId: null, httpStatus: null };
  } finally {
    clearTimeout(timer);
  }
}


/**
 * Generic LINE push with pre-built message objects (text / template buttons).
 * Same fail-closed gate, retry-key derivation and no-body-consumption rules
 * as the text test push above. Callers must apply their own gate first.
 */
export async function executeLinePushMessagesHttp(input: {
  accessToken: string;
  lineUserId: string;
  messages: Record<string, unknown>[];
  requestId: string;
  pushOpen: boolean;
  fetchImpl?: typeof fetch;
}): Promise<LineBroadcastHttpResult> {
  if (typeof window !== "undefined") {
    throw new Error("LINE push adapter cannot run in the browser");
  }
  if (!input.pushOpen) return closedResult();
  if (!input.messages.length || input.messages.length > 5) {
    return localRefuse("invalid_message");
  }
  if (!isLineUserId(input.lineUserId)) return localRefuse("invalid_recipient");
  const retryKey = lineRetryKeyFromRequestId(input.requestId);
  if (!isLineRetryKey(retryKey) || /^(ltsq-|lbrq-)/.test(retryKey)) {
    return localRefuse("invalid_retry_key");
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetchImpl(`${LINE_API_ORIGIN}${LINE_PUSH_PATH}`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
        "X-Line-Retry-Key": retryKey,
      },
      body: JSON.stringify({ to: input.lineUserId, messages: input.messages }),
    });
    return {
      timedOut: false,
      httpOk: response.ok,
      lineRequestId: response.headers.get("x-line-request-id"),
      httpStatus: response.status,
      errorDetail: response.ok ? null : await readLineErrorDetail(response),
    };
  } catch (error) {
    const timedOut =
      (error instanceof Error && error.name === "AbortError") ||
      /timeout|aborted/i.test(error instanceof Error ? error.message : "");
    return { timedOut, httpOk: false, lineRequestId: null, httpStatus: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * LINE reply with a webhook replyToken (single use, short-lived).
 * Used to answer a manager's postback tap; not a push, so no retry key
 * and no push gate. Never consumes the response body.
 */
export async function executeLineReplyHttp(input: {
  accessToken: string;
  replyToken: string;
  messages: Record<string, unknown>[];
  fetchImpl?: typeof fetch;
}): Promise<LineBroadcastHttpResult> {
  if (typeof window !== "undefined") {
    throw new Error("LINE reply adapter cannot run in the browser");
  }
  if (!input.replyToken.trim() || !input.messages.length || input.messages.length > 5) {
    return localRefuse("invalid_message");
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetchImpl(`${LINE_API_ORIGIN}${LINE_REPLY_PATH}`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ replyToken: input.replyToken, messages: input.messages }),
    });
    return {
      timedOut: false,
      httpOk: response.ok,
      lineRequestId: response.headers.get("x-line-request-id"),
      httpStatus: response.status,
      errorDetail: response.ok ? null : await readLineErrorDetail(response),
    };
  } catch (error) {
    const timedOut =
      (error instanceof Error && error.name === "AbortError") ||
      /timeout|aborted/i.test(error instanceof Error ? error.message : "");
    return { timedOut, httpOk: false, lineRequestId: null, httpStatus: null };
  } finally {
    clearTimeout(timer);
  }
}

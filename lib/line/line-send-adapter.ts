/**
 * Server-only LINE broadcast adapter.
 * Phase 1B still defaults closed. Timeout path must not retry.
 */

import {
  LINE_API_ORIGIN,
  LINE_BROADCAST_PATH,
  interpretLineBroadcastApiOutcome,
} from "@/lib/line/line-command";
import { LINE_BROADCAST_SEND_OPEN, LINE_BROADCAST_TEXT_MAX } from "@/lib/line/line-flag";
import {
  isLineRetryKey,
  lineRetryKeyFromRequestId,
} from "@/lib/line/line-retry-key";
import type { LineHttpErrorClass } from "@/lib/line/line-types";

export type LineBroadcastHttpInspection = {
  method: string | undefined;
  path: string;
  contentType: string | undefined;
  authorizationScheme: "Bearer" | "missing";
  retryKeyIsUuid: boolean;
  retryKeyUsesInternalPrefix: boolean;
  hasTo: boolean;
  messageCount: number;
  firstMessageType: string | null;
  textLength: number;
};

export function inspectLineBroadcastHttpRequest(
  url: string,
  init?: RequestInit,
): LineBroadcastHttpInspection {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const retryKey = headers["X-Line-Retry-Key"] ?? "";
  let body: { to?: unknown; messages?: Array<{ type?: unknown; text?: unknown }> } = {};
  try {
    body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as typeof body;
  } catch {
    body = {};
  }
  const first = Array.isArray(body.messages) ? body.messages[0] : undefined;
  return {
    method: init?.method,
    path: url,
    contentType: headers["Content-Type"],
    authorizationScheme: headers.Authorization?.startsWith("Bearer ") ? "Bearer" : "missing",
    retryKeyIsUuid: isLineRetryKey(retryKey),
    retryKeyUsesInternalPrefix: /^(ltsq-|lbrq-)/.test(retryKey),
    hasTo: typeof body.to === "string" ? body.to.length > 0 : Boolean(body.to),
    messageCount: Array.isArray(body.messages) ? body.messages.length : 0,
    firstMessageType: typeof first?.type === "string" ? first.type : null,
    textLength: typeof first?.text === "string" ? first.text.length : 0,
  };
}

export type LineBroadcastHttpResult = {
  timedOut: boolean;
  httpOk: boolean;
  lineRequestId: string | null;
  httpStatus: number | null;
  localErrorClass?: LineHttpErrorClass | null;
  /** Sanitized LINE error message/details on HTTP failure; never secrets. */
  errorDetail?: string | null;
};

function closedResult(): LineBroadcastHttpResult {
  return { timedOut: false, httpOk: false, lineRequestId: null, httpStatus: null };
}

export async function executeLineBroadcastHttp(input: {
  accessToken: string;
  textBody: string;
  requestId: string;
  sendOpen?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<LineBroadcastHttpResult> {
  if (typeof window !== "undefined") {
    throw new Error("LINE send adapter cannot run in the browser");
  }
  if (!(input.sendOpen ?? LINE_BROADCAST_SEND_OPEN)) {
    return closedResult();
  }
  const text = input.textBody ?? "";
  if (!text.trim() || text.length > LINE_BROADCAST_TEXT_MAX) {
    return {
      timedOut: false,
      httpOk: false,
      lineRequestId: null,
      httpStatus: null,
      localErrorClass: "invalid_message",
    };
  }
  const retryKey = lineRetryKeyFromRequestId(input.requestId);
  if (!isLineRetryKey(retryKey) || /^(ltsq-|lbrq-)/.test(retryKey)) {
    return {
      timedOut: false,
      httpOk: false,
      lineRequestId: null,
      httpStatus: null,
      localErrorClass: "invalid_retry_key",
    };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetchImpl(`${LINE_API_ORIGIN}${LINE_BROADCAST_PATH}`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
        "X-Line-Retry-Key": retryKey,
      },
      body: JSON.stringify({
        messages: [{ type: "text", text }],
      }),
    });
    return {
      timedOut: false,
      httpOk: response.ok,
      lineRequestId: response.headers.get("x-line-request-id"),
      httpStatus: response.status,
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

export function describeLineBroadcastHttp(result: LineBroadcastHttpResult) {
  return interpretLineBroadcastApiOutcome(result);
}

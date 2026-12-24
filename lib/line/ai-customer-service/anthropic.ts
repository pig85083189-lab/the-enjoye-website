/**
 * Server-only Anthropic Messages API client for LINE AI 客服.
 * API key comes from the ANTHROPIC_API_KEY environment variable only;
 * it is never stored in the database or returned to the browser.
 * Missing key / HTTP error / timeout all fail closed (caller hands off).
 */
import {
  LINE_AI_API_KEY_ENV,
  LINE_AI_MODEL_DEFAULT,
  LINE_AI_MODEL_ENV,
  type LineAiHistoryTurn,
} from "./domain";

export type LineAiCallResult =
  | { ok: true; text: string; model: string }
  | { ok: false; reason: "missing_key" | "api_error" | "timeout" | "empty"; model: string };

export function lineAiModel(env: NodeJS.Dict<string> = process.env): string {
  return env[LINE_AI_MODEL_ENV]?.trim() || LINE_AI_MODEL_DEFAULT;
}

export function isLineAiKeyConfigured(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return Boolean(env[LINE_AI_API_KEY_ENV]?.trim());
}

export async function callAnthropicLineAi(input: {
  systemPrompt: string;
  customerText: string;
  history?: LineAiHistoryTurn[];
  env?: NodeJS.Dict<string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<LineAiCallResult> {
  if (typeof window !== "undefined") {
    throw new Error("LINE AI client cannot run in the browser");
  }
  const env = input.env ?? process.env;
  const model = lineAiModel(env);
  const apiKey = env[LINE_AI_API_KEY_ENV]?.trim();
  if (!apiKey) return { ok: false, reason: "missing_key", model };

  const messages: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const turn of (input.history ?? []).slice(-4)) {
    messages.push({ role: "user", content: turn.customerText.slice(0, 500) });
    messages.push({ role: "assistant", content: turn.replyText.slice(0, 500) });
  }
  messages.push({ role: "user", content: input.customerText });

  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 15000);
  try {
    const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        // Haiku 5.5 adaptive thinking counts toward max_tokens; leave headroom.
        max_tokens: 1200,
        // No temperature/top_p/top_k: Haiku 5.5 rejects non-default
        // sampling parameters with HTTP 400. Steer tone via the prompt.
        system: input.systemPrompt,
        messages,
      }),
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as {
        error?: { type?: string; message?: string };
      } | null;
      console.error(
        "line-ai anthropic error",
        response.status,
        detail?.error?.type ?? "",
        (detail?.error?.message ?? "").slice(0, 200),
      );
      return { ok: false, reason: "api_error", model };
    }
    const body = (await response.json().catch(() => null)) as {
      content?: Array<{ type?: string; text?: string }>;
    } | null;
    const text = (body?.content ?? [])
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("")
      .trim();
    if (!text) return { ok: false, reason: "empty", model };
    return { ok: true, text, model };
  } catch (error) {
    const timedOut =
      (error instanceof Error && error.name === "AbortError") ||
      /timeout|aborted/i.test(error instanceof Error ? error.message : "");
    return { ok: false, reason: timedOut ? "timeout" : "api_error", model };
  } finally {
    clearTimeout(timer);
  }
}

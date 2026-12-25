/**
 * De-identified logging for shop database / RPC errors.
 *
 * Previously shopDbError discarded the original Postgres/PostgREST
 * code/message and wrote nothing to the server log, so a failed settle
 * (確認收款) showed only a generic fallback on screen and left no trace
 * in Vercel logs to diagnose from.
 *
 * What is logged: operation name, order id prefix (first 8 chars only),
 * and the error code/message/details/hint after scrubbing values that
 * could identify a person or leak a credential (emails, phone numbers,
 * UUIDs beyond their prefix, quoted literal values, bearer/JWT/long
 * token-like strings). Names, phone numbers, addresses and tokens are
 * never logged verbatim; free text is also truncated.
 */

export type ShopDbErrorLike = {
  code?: unknown;
  message?: unknown;
  details?: unknown;
  hint?: unknown;
} | null | undefined;

export type ShopDbErrorContext = {
  /** Stable machine name, e.g. "shop_settle_order". */
  operation?: string;
  /** Full order id; only its first 8 characters are ever logged. */
  orderId?: string;
};

const MAX_FIELD_LENGTH = 500;

function scrubText(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const raw = typeof value === "string" ? value : String(value);
  if (!raw) return undefined;
  const scrubbed = raw
    // Credentials first: bearer tokens, JWTs, key=value secrets.
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer …")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "…token…")
    .replace(
      /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization)\s*[:=]\s*\S+/gi,
      "$1=…",
    )
    // Personal contact details.
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "…email…")
    .replace(/(?:\+?886[-\s]?|0)9\d{2}[-\s]?\d{3}[-\s]?\d{3}\b/g, "…phone…")
    .replace(/\b\d{2,4}[-\s]\d{3,4}[-\s]\d{4}\b/g, "…phone…")
    // UUIDs: keep only the same 8-char prefix used for order ids.
    .replace(
      /\b([0-9a-fA-F]{8})-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g,
      "$1…",
    )
    // Postgres detail values, e.g. Key (order_id)=(...) already exists.
    .replace(/=\([^)]*\)/g, "=(…)")
    // Single-quoted literal values can carry names/addresses/codes;
    // double-quoted identifiers (table/column names) are kept.
    .replace(/'[^']*'/g, "'…'")
    // Long token-like runs.
    .replace(/\b[0-9a-fA-F]{32,}\b/g, "…token…")
    .replace(/\b[A-Za-z0-9+/=_-]{40,}\b/g, "…token…");
  return scrubbed.length > MAX_FIELD_LENGTH
    ? `${scrubbed.slice(0, MAX_FIELD_LENGTH)}…`
    : scrubbed;
}

export function shopErrorCode(error: ShopDbErrorLike): string {
  const code = typeof error?.code === "string" ? error.code.trim() : "";
  return /^[A-Za-z0-9_]{1,32}$/.test(code) ? code : "UNKNOWN";
}

export function buildShopDbErrorLog(
  error: ShopDbErrorLike,
  context: ShopDbErrorContext = {},
): Record<string, string> {
  const operation =
    typeof context.operation === "string" &&
    /^[a-z0-9_.-]{1,80}$/i.test(context.operation)
      ? context.operation
      : "shop_db";
  const log: Record<string, string> = {
    operation,
    code: shopErrorCode(error),
  };
  if (typeof context.orderId === "string" && context.orderId.length >= 8) {
    log.orderIdPrefix = context.orderId.slice(0, 8);
  }
  const message = scrubText(error?.message);
  if (message) log.message = message;
  const details = scrubText(error?.details);
  if (details) log.details = details;
  const hint = scrubText(error?.hint);
  if (hint) log.hint = hint;
  return log;
}

/** One searchable, de-identified line for Vercel runtime logs. */
export function logShopDbError(
  error: ShopDbErrorLike,
  context: ShopDbErrorContext = {},
): string {
  const code = shopErrorCode(error);
  console.error(
    "[shop-db-error]",
    JSON.stringify(buildShopDbErrorLog(error, context)),
  );
  return code;
}

/** Plain-language screen message that still carries the error code. */
export function shopDbErrorUserMessage(fallback: string, code: string): string {
  return `${fallback}（錯誤碼：${code}，請截圖回報）`;
}

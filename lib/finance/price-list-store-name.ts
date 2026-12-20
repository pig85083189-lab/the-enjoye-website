/**
 * Price-list （價目表） store name shown at the top of the member-site
 * receipt-style price list.
 *
 * Storage: the existing Finance `finance_settings.settings` jsonb bag on
 * the per-location settings row (organization row as fallback), under the
 * `priceListStoreName` key. The smart-settings server route passes the
 * jsonb through unfiltered (size-capped only), so no new SQL is needed.
 * Each store keeps its own name; an unset/blank value means the default.
 *
 * Read contract for the member site:
 *   GET /api/public/price-list-store-name?organizationId=<org app id>&locationId=<location app id>
 *   -> { storeName: string, source: "location" | "organization" | "default" }
 * The member browser client connects to Booking while finance_settings
 * lives in Finance behind service_role, so the member site must read via
 * that public read-only endpoint, never the table directly.
 */

export const PRICE_LIST_STORE_NAME_KEY = "priceListStoreName";
export const DEFAULT_PRICE_LIST_STORE_NAME = "THE ENJOYE";
export const PRICE_LIST_STORE_NAME_MAX_LENGTH = 60;

/** Trim and collapse whitespace; blank or over-long input is invalid. */
export function normalizePriceListStoreName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  if (!name || name.length > PRICE_LIST_STORE_NAME_MAX_LENGTH) return null;
  return name;
}

/** The store's configured name from a settings jsonb bag, or null. */
export function readPriceListStoreName(
  settings: Record<string, unknown> | null | undefined,
): string | null {
  if (!settings || typeof settings !== "object") return null;
  return normalizePriceListStoreName(settings[PRICE_LIST_STORE_NAME_KEY]);
}

/** Configured name, or the default when unset/blank. */
export function effectivePriceListStoreName(
  settings: Record<string, unknown> | null | undefined,
): string {
  return readPriceListStoreName(settings) ?? DEFAULT_PRICE_LIST_STORE_NAME;
}

/**
 * New settings bag with the store name set, preserving every other key.
 * A blank name removes the key, which restores the default.
 */
export function withPriceListStoreName(
  settings: Record<string, unknown> | null | undefined,
  name: string,
): Record<string, unknown> {
  const next = { ...(settings ?? {}) };
  const normalized = normalizePriceListStoreName(name);
  if (normalized) next[PRICE_LIST_STORE_NAME_KEY] = normalized;
  else delete next[PRICE_LIST_STORE_NAME_KEY];
  return next;
}

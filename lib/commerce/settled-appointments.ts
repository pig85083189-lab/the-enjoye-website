/**
 * Settled-appointment lookup for the checkout list.
 *
 * Checkout candidates are keyed by Booking appointment app_id. A candidate is
 * settled when a COMPLETED transaction already exists for that appointment:
 * either a Booking receipt (transactions.appointment_id -> appointments.id)
 * or a Finance package-redemption link (booking_appointment_app_id).
 * Appointment status alone is never paid truth: a COMPLETED appointment with
 * no completed receipt stays pending, and a paid appointment leaves the
 * pending list even if its stored status was never rewritten.
 */

export const SETTLED_APPOINTMENT_IDS_MAX = 500;

export function parseSettledAppointmentIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (value.length > SETTLED_APPOINTMENT_IDS_MAX) return null;
  const ids = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    const id = entry.trim();
    if (!id || id.length > 128) return null;
    ids.add(id);
  }
  return [...ids];
}

/** Keep only ids the caller asked about; never leak other appointments. */
export function settledSubset(
  requestedIds: readonly string[],
  settledIds: Iterable<string>,
): string[] {
  const requested = new Set(requestedIds);
  return [...new Set(settledIds)].filter((id) => requested.has(id));
}

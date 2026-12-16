/**
 * Re-checkout after a receipt void (Jun 2026-12-16, TX-20261216-0001).
 *
 * Voiding flips the Booking transaction to VOIDED, so the checkout list
 * correctly shows the appointment as 待結帳 again (settled checks only
 * count COMPLETED). The detail panel, however, still rendered the green
 * 「已結帳」state: hydrate can hand back the voided transaction (and the
 * already-COMPLETED draft behind it), and the panel treated *any*
 * transaction / completed draft as settled. Staff could not re-checkout.
 *
 * Rules here are fail-closed:
 * - Only a COMPLETED (non-voided) transaction settles a checkout. A
 *   VOIDED transaction never blocks re-checkout and is never shown as
 *   the payment record for the new attempt.
 * - A COMPLETED draft with no COMPLETED transaction behind it is the
 *   voided attempt: the server reopens it (status OPEN, tender cleared)
 *   before returning the bundle, so save/settle run on an open draft
 *   and produce a new receipt + a new customer confirmation.
 * - If the draft cannot be reopened, the panel stays read-only with a
 *   plain message instead of letting staff collect against a draft the
 *   settle RPC will reject.
 */

export type VoidReopenPlan =
  /** Bundle is fine as-is (unpaid open draft, or genuinely settled). */
  | "none"
  /** Open/ready draft carrying a voided transaction: already editable;
   *  the voided transaction stays on the bundle only so the panel can
   *  show the 原單已作廢 notice. It must not settle or supply tender. */
  | "editable_voided_attempt"
  /** Completed draft whose only transaction is voided: reopen the
   *  draft server-side, clear its tender, then re-hydrate. */
  | "reopen_completed_draft";

export function planVoidedHydrateRepair(input: {
  draftStatus: string | null | undefined;
  transactionStatus: string | null | undefined;
}): VoidReopenPlan {
  if (input.transactionStatus !== "VOIDED") return "none";
  if (input.draftStatus === "COMPLETED") return "reopen_completed_draft";
  if (input.draftStatus === "OPEN" || input.draftStatus === "READY") {
    return "editable_voided_attempt";
  }
  // Unknown draft state with a voided transaction: do not guess a
  // repair; the panel guard below keeps it read-only with a message.
  return "none";
}

/**
 * Whether the checkout detail panel is read-only (green 已結帳).
 * A voided transaction must not lock the panel; a completed draft
 * locks it only when a completed transaction actually settled it, or
 * when the server could not reopen it after a void (fail-closed).
 */
export function isCheckoutPanelReadOnly(input: {
  paid: boolean;
  kind: string;
  draftStatus: string | null | undefined;
  transactionStatus: string | null | undefined;
}): boolean {
  if (input.paid || input.kind === "transaction") return true;
  if (input.transactionStatus === "COMPLETED") return true;
  if (input.draftStatus === "COMPLETED") return true;
  return false;
}

/** Plain staff-facing note for a voided attempt, shown beside the CTA. */
export function voidedCheckoutNotice(input: {
  draftStatus: string | null | undefined;
  transactionStatus: string | null | undefined;
}): string | null {
  if (input.transactionStatus !== "VOIDED") return null;
  if (input.draftStatus === "COMPLETED") {
    return "原單已作廢，但這筆還不能重新結帳。請重新整理頁面再點一次；若還是不行，請通知管理員，先不要收款，避免重複收款。";
  }
  return "原單已作廢，可以重新結帳。請確認金額與付款方式後再按確認收款，會產生新收據。";
}

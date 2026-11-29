/**
 * Checkout withdrawal safety gate.
 * The caller must fetch the latest authoritative state, not reuse a rendered row.
 * This helper is deliberately read-only and does not mutate treatment or payment state.
 */
export type CheckoutWithdrawSnapshot = {
  appointmentId: string;
  treatmentAppointmentId: string | null;
  checkoutAppointmentId: string | null;
  checkoutStatus: "OPEN" | "READY" | "COMPLETED" | "VOIDED" | null;
  checkoutDraftCount: number | null;
  transactionCount: number | null;
  paymentRowCount: number | null;
  treatmentPreserved: boolean;
  pendingVoucherEffect: boolean | null;
  financeEffect: "no-intent-verified" | "pending" | "posted" | "unknown";
  paymentExecution: "idle" | "submitting" | "unknown";
};

export type CheckoutWithdrawResult =
  | { allowed: true }
  | { allowed: false; reason: "UNVERIFIED" | "PAID_OR_SETTLING" | "PAYMENT_PREPARED" | "TREATMENT_MISSING" | "CHECKOUT_NOT_OPEN" };

export function assessCheckoutWithdrawal(state: CheckoutWithdrawSnapshot): CheckoutWithdrawResult {
  if (!state.appointmentId || !state.treatmentAppointmentId || !state.checkoutAppointmentId ||
      state.appointmentId !== state.treatmentAppointmentId ||
      state.appointmentId !== state.checkoutAppointmentId ||
      state.checkoutDraftCount !== 1 ||
      state.transactionCount === null || state.paymentRowCount === null ||
      !Number.isSafeInteger(state.transactionCount) || state.transactionCount < 0 ||
      !Number.isSafeInteger(state.paymentRowCount) || state.paymentRowCount < 0 ||
      state.pendingVoucherEffect === null ||
      state.financeEffect === "unknown" ||
      state.paymentExecution === "unknown") {
    return { allowed: false, reason: "UNVERIFIED" };
  }
  if (!state.treatmentPreserved) return { allowed: false, reason: "TREATMENT_MISSING" };
  if (state.checkoutStatus === "COMPLETED" || state.checkoutStatus === "VOIDED" ||
      state.transactionCount > 0 || state.financeEffect === "posted" ||
      state.financeEffect === "pending" || state.paymentExecution === "submitting") {
    return { allowed: false, reason: "PAID_OR_SETTLING" };
  }
  if (state.checkoutStatus !== "OPEN") return { allowed: false, reason: "CHECKOUT_NOT_OPEN" };
  if (state.paymentRowCount > 0 || state.pendingVoucherEffect) {
    return { allowed: false, reason: "PAYMENT_PREPARED" };
  }
  if (state.financeEffect !== "no-intent-verified") {
    return { allowed: false, reason: "UNVERIFIED" };
  }
  return { allowed: true };
}

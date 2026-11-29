import { describe, expect, it } from "vitest";
import { assessCheckoutWithdrawal, type CheckoutWithdrawSnapshot } from "./checkout-withdraw-guard";

const base: CheckoutWithdrawSnapshot = {
  appointmentId: "apt-1", treatmentAppointmentId: "apt-1", checkoutAppointmentId: "apt-1",
  checkoutStatus: "OPEN", checkoutDraftCount: 1, transactionCount: 0,
  paymentRowCount: 0, treatmentPreserved: true, pendingVoucherEffect: false,
  financeEffect: "no-intent-verified", paymentExecution: "idle",
};

describe("checkout withdrawal fail-closed safety gate", () => {
  it("permits only a fully verified, unpaid, unmodified open draft", () => {
    expect(assessCheckoutWithdrawal(base)).toEqual({ allowed: true });
  });
  it.each([
    [{ checkoutStatus: "READY" }, "CHECKOUT_NOT_OPEN"],
    [{ checkoutStatus: "COMPLETED" }, "PAID_OR_SETTLING"],
    [{ checkoutStatus: "VOIDED" }, "PAID_OR_SETTLING"],
    [{ transactionCount: 1 }, "PAID_OR_SETTLING"],
    [{ paymentExecution: "submitting" }, "PAID_OR_SETTLING"],
    [{ financeEffect: "pending" }, "PAID_OR_SETTLING"],
    [{ financeEffect: "posted" }, "PAID_OR_SETTLING"],
    [{ paymentRowCount: 1 }, "PAYMENT_PREPARED"],
    [{ pendingVoucherEffect: true }, "PAYMENT_PREPARED"],
    [{ financeEffect: "unknown" }, "UNVERIFIED"],
    [{ checkoutDraftCount: 2 }, "UNVERIFIED"],
    [{ transactionCount: -1 }, "UNVERIFIED"],
    [{ paymentRowCount: -1 }, "UNVERIFIED"],
    [{ transactionCount: 1.5 }, "UNVERIFIED"],
    [{ transactionCount: null }, "UNVERIFIED"],
    [{ paymentRowCount: null }, "UNVERIFIED"],
    [{ checkoutAppointmentId: "apt-other" }, "UNVERIFIED"],
    [{ treatmentAppointmentId: "apt-other" }, "UNVERIFIED"],
    [{ paymentExecution: "unknown" }, "UNVERIFIED"],
    [{ pendingVoucherEffect: null }, "UNVERIFIED"],
    [{ treatmentPreserved: false }, "TREATMENT_MISSING"],
  ] as const)("rejects %j", (patch, reason) => {
    expect(assessCheckoutWithdrawal({ ...base, ...patch })).toEqual({ allowed: false, reason });
  });
  it("rejects absent appointment linkage or missing checkout state", () => {
    expect(assessCheckoutWithdrawal({ ...base, appointmentId: "" })).toEqual({ allowed: false, reason: "UNVERIFIED" });
    expect(assessCheckoutWithdrawal({ ...base, treatmentAppointmentId: null })).toEqual({ allowed: false, reason: "UNVERIFIED" });
    expect(assessCheckoutWithdrawal({ ...base, checkoutAppointmentId: null })).toEqual({ allowed: false, reason: "UNVERIFIED" });
    expect(assessCheckoutWithdrawal({ ...base, checkoutStatus: null })).toEqual({ allowed: false, reason: "CHECKOUT_NOT_OPEN" });
  });

  it("rejects unsafe numeric and invalid checkout links", () => {
    expect(assessCheckoutWithdrawal({ ...base, transactionCount: Number.NaN })).toEqual({ allowed: false, reason: "UNVERIFIED" });
    expect(assessCheckoutWithdrawal({ ...base, paymentRowCount: Number.POSITIVE_INFINITY })).toEqual({ allowed: false, reason: "UNVERIFIED" });
    expect(assessCheckoutWithdrawal({ ...base, checkoutDraftCount: 0 })).toEqual({ allowed: false, reason: "UNVERIFIED" });
    expect(assessCheckoutWithdrawal({ ...base, checkoutAppointmentId: "" })).toEqual({ allowed: false, reason: "UNVERIFIED" });
  });

});

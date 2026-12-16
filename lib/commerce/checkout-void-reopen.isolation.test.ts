import { describe, expect, it } from "vitest";
import {
  isCheckoutPanelReadOnly,
  planVoidedHydrateRepair,
  voidedCheckoutNotice,
} from "./checkout-void-reopen";

describe("planVoidedHydrateRepair", () => {
  it("reopens the completed draft behind a voided receipt (TX-20261216-0001 shape)", () => {
    expect(
      planVoidedHydrateRepair({
        draftStatus: "COMPLETED",
        transactionStatus: "VOIDED",
      }),
    ).toBe("reopen_completed_draft");
  });

  it("leaves an open draft with a voided receipt editable", () => {
    expect(
      planVoidedHydrateRepair({
        draftStatus: "OPEN",
        transactionStatus: "VOIDED",
      }),
    ).toBe("editable_voided_attempt");
    expect(
      planVoidedHydrateRepair({
        draftStatus: "READY",
        transactionStatus: "VOIDED",
      }),
    ).toBe("editable_voided_attempt");
  });

  it("never repairs a genuinely settled or unpaid bundle", () => {
    expect(
      planVoidedHydrateRepair({
        draftStatus: "COMPLETED",
        transactionStatus: "COMPLETED",
      }),
    ).toBe("none");
    expect(
      planVoidedHydrateRepair({
        draftStatus: "OPEN",
        transactionStatus: null,
      }),
    ).toBe("none");
    expect(
      planVoidedHydrateRepair({
        draftStatus: "VOIDED",
        transactionStatus: "VOIDED",
      }),
    ).toBe("none");
  });
});

describe("isCheckoutPanelReadOnly", () => {
  const base = { paid: false, kind: "appointment" };

  it("does not lock re-checkout on a voided receipt with an open draft", () => {
    expect(
      isCheckoutPanelReadOnly({
        ...base,
        draftStatus: "OPEN",
        transactionStatus: "VOIDED",
      }),
    ).toBe(false);
  });

  it("stays read-only when the draft is still completed after a void (repair failed)", () => {
    expect(
      isCheckoutPanelReadOnly({
        ...base,
        draftStatus: "COMPLETED",
        transactionStatus: "VOIDED",
      }),
    ).toBe(true);
  });

  it("prevents duplicate collection on a completed receipt", () => {
    expect(
      isCheckoutPanelReadOnly({
        ...base,
        draftStatus: "COMPLETED",
        transactionStatus: "COMPLETED",
      }),
    ).toBe(true);
    expect(
      isCheckoutPanelReadOnly({
        paid: true,
        kind: "appointment",
        draftStatus: "OPEN",
        transactionStatus: null,
      }),
    ).toBe(true);
    expect(
      isCheckoutPanelReadOnly({
        paid: false,
        kind: "transaction",
        draftStatus: null,
        transactionStatus: "COMPLETED",
      }),
    ).toBe(true);
  });

  it("keeps a normal unpaid checkout editable", () => {
    expect(
      isCheckoutPanelReadOnly({
        ...base,
        draftStatus: "OPEN",
        transactionStatus: null,
      }),
    ).toBe(false);
  });
});

describe("voidedCheckoutNotice", () => {
  it("tells staff re-checkout is open and a new receipt will be issued", () => {
    const notice = voidedCheckoutNotice({
      draftStatus: "OPEN",
      transactionStatus: "VOIDED",
    });
    expect(notice).toContain("原單已作廢");
    expect(notice).toContain("重新結帳");
  });

  it("fail-closed wording when the draft could not be reopened", () => {
    const notice = voidedCheckoutNotice({
      draftStatus: "COMPLETED",
      transactionStatus: "VOIDED",
    });
    expect(notice).toContain("先不要收款");
  });

  it("is silent for non-voided checkouts", () => {
    expect(
      voidedCheckoutNotice({
        draftStatus: "COMPLETED",
        transactionStatus: "COMPLETED",
      }),
    ).toBeNull();
    expect(
      voidedCheckoutNotice({ draftStatus: "OPEN", transactionStatus: null }),
    ).toBeNull();
  });
});

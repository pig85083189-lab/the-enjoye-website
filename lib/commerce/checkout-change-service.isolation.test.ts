import { describe, expect, it } from "vitest";
import {
  checkoutChangeServiceEligibility,
  filterChangeServiceOptions,
  type ChangeServiceOption,
} from "./checkout-change-service";
import type { CheckoutItem } from "./domain";

function item(partial: Partial<CheckoutItem>): CheckoutItem {
  return {
    id: "cli-1",
    type: "SERVICE",
    referenceId: "svc-1",
    nameSnapshot: "孕媽咪腿部輕盈SPA|60分鐘",
    unitPrice: 2070,
    quantity: 1,
    lineSubtotal: 2070,
    discountAmount: 0,
    lineTotal: 2070,
    ...partial,
  };
}

describe("checkoutChangeServiceEligibility", () => {
  it("allows a single service line on an open draft", () => {
    expect(
      checkoutChangeServiceEligibility({ status: "OPEN", items: [item({})] }),
    ).toEqual({ ok: true });
  });

  it("allows booked addons beside the service", () => {
    expect(
      checkoutChangeServiceEligibility({
        status: "READY",
        items: [
          item({}),
          item({
            id: "cli-2",
            type: "CUSTOM",
            referenceId: "booking-addon:abc",
            nameSnapshot: "加購",
            unitPrice: 300,
            lineSubtotal: 300,
            lineTotal: 300,
          }),
        ],
      }),
    ).toEqual({ ok: true });
  });

  it("blocks completed drafts", () => {
    const result = checkoutChangeServiceEligibility({
      status: "COMPLETED",
      items: [item({})],
    });
    expect(result.ok).toBe(false);
  });

  it("blocks multi-service drafts", () => {
    const result = checkoutChangeServiceEligibility({
      status: "OPEN",
      items: [item({}), item({ id: "cli-2" })],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("多課程");
  });

  it("blocks product, package purchase and stored value lines", () => {
    for (const type of ["PRODUCT", "PACKAGE_PURCHASE", "STORED_VALUE_TOP_UP"] as const) {
      const result = checkoutChangeServiceEligibility({
        status: "OPEN",
        items: [item({}), item({ id: "cli-2", type })],
      });
      expect(result.ok).toBe(false);
    }
  });

  it("blocks quantity other than one and missing service", () => {
    expect(
      checkoutChangeServiceEligibility({
        status: "OPEN",
        items: [item({ quantity: 2 })],
      }).ok,
    ).toBe(false);
    expect(
      checkoutChangeServiceEligibility({ status: "OPEN", items: [] }).ok,
    ).toBe(false);
    expect(checkoutChangeServiceEligibility(null).ok).toBe(false);
  });
});

describe("filterChangeServiceOptions", () => {
  const options: ChangeServiceOption[] = [
    { id: "1", appId: "svc-1", name: "孕媽咪腿部輕盈SPA|60分鐘", durationMinutes: 60, priceMinor: 2070 },
    { id: "2", appId: "svc-2", name: "幸福媽咪全身放鬆SPA|80分鐘", durationMinutes: 80, priceMinor: 2680 },
  ];

  it("returns all options for a blank query", () => {
    expect(filterChangeServiceOptions(options, "  ")).toHaveLength(2);
  });

  it("filters by name keyword", () => {
    expect(filterChangeServiceOptions(options, "全身")).toEqual([options[1]]);
    expect(filterChangeServiceOptions(options, "不存在")).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { derivePackageRemainingValueMinor } from "@/lib/finance/smart-metrics";
import { normalizeAnalyticsPayload } from "./smart-client";

/**
 * 預收餘額卡：套票價值。
 * Server (smart-analytics) reads Finance customer_packages +
 * package_ledger_entries; any read failure makes the whole liabilities
 * section unavailable, so a ready section's closingSessions is a known
 * count. Per-session price is unproven (monetised: false).
 */
function serverPayload(closingSessions: unknown) {
  return {
    availability: "partial",
    liabilities: {
      availability: "ready",
      scope: "mixed",
      storedValue: { closingBalanceMinor: 21706, unassignedPeriodDeltaMinor: 0 },
      packages: { closingSessions, monetised: false },
    },
    activities: { availability: "unavailable", message: "n/a" },
    appointments: { availability: "unavailable", message: "n/a" },
    treatments: { availability: "unavailable", message: "n/a" },
    members: { availability: "unavailable", message: "n/a" },
    reconciliation: { availability: "unavailable", message: "n/a" },
  };
}

describe("derivePackageRemainingValueMinor", () => {
  it("known 0 sessions is exactly NT$0", () => {
    expect(derivePackageRemainingValueMinor(0, null)).toBe(0);
    expect(derivePackageRemainingValueMinor(0, undefined)).toBe(0);
    expect(derivePackageRemainingValueMinor(0, 9999)).toBe(0);
  });

  it("unknown sessions stay unknown, never faked as 0", () => {
    expect(derivePackageRemainingValueMinor(null, null)).toBeNull();
    expect(derivePackageRemainingValueMinor(undefined, undefined)).toBeNull();
    expect(derivePackageRemainingValueMinor(Number.NaN, null)).toBeNull();
  });

  it("positive sessions keep the server value, or 資料不足 when unproven", () => {
    expect(derivePackageRemainingValueMinor(5, null)).toBeNull();
    expect(derivePackageRemainingValueMinor(5, 7200)).toBe(7200);
    expect(derivePackageRemainingValueMinor(-1, null)).toBeNull();
  });
});

describe("normalizeAnalyticsPayload liabilities", () => {
  it("closingSessions 0 (Jun's screenshot) => 套票剩餘 0 堂、套票價值 NT$0", () => {
    const payload = normalizeAnalyticsPayload(serverPayload(0), 200);
    expect(payload.liabilities.availability).toBe("ready");
    expect(payload.liabilities.data?.storedValueBalanceMinor).toBe(21706);
    expect(payload.liabilities.data?.packageRemainingSessions).toBe(0);
    expect(payload.liabilities.data?.packageRemainingValueMinor).toBe(0);
    // Points have no proven source: still unknown, not a known 0.
    expect(payload.liabilities.data?.pointsBalance).toBeNull();
  });

  it("missing closingSessions => sessions and value both 資料不足", () => {
    const payload = normalizeAnalyticsPayload(serverPayload(undefined), 200);
    expect(payload.liabilities.data?.packageRemainingSessions).toBeNull();
    expect(payload.liabilities.data?.packageRemainingValueMinor).toBeNull();
  });

  it("positive closingSessions => value stays 資料不足 (price unproven)", () => {
    const payload = normalizeAnalyticsPayload(serverPayload(12), 200);
    expect(payload.liabilities.data?.packageRemainingSessions).toBe(12);
    expect(payload.liabilities.data?.packageRemainingValueMinor).toBeNull();
  });

  it("contract shape: known 0 sessions overrides a missing value to NT$0", () => {
    const payload = normalizeAnalyticsPayload(
      {
        availability: "ready",
        liabilities: {
          availability: "ready",
          data: {
            storedValueBalanceMinor: 21706,
            packageRemainingSessions: 0,
            packageRemainingValueMinor: null,
          },
        },
      },
      200,
    );
    expect(payload.liabilities.data?.packageRemainingValueMinor).toBe(0);
  });

  it("contract shape: positive sessions keep the provided value", () => {
    const payload = normalizeAnalyticsPayload(
      {
        availability: "ready",
        liabilities: {
          availability: "ready",
          data: {
            storedValueBalanceMinor: 21706,
            packageRemainingSessions: 3,
            packageRemainingValueMinor: 4320,
          },
        },
      },
      200,
    );
    expect(payload.liabilities.data?.packageRemainingValueMinor).toBe(4320);
  });

  it("unavailable liabilities section stays unavailable (no fake zeros)", () => {
    const payload = normalizeAnalyticsPayload(
      {
        availability: "partial",
        liabilities: { availability: "unavailable", message: "讀取失敗" },
      },
      200,
    );
    expect(payload.liabilities.availability).toBe("unavailable");
    expect(payload.liabilities.data).toBeUndefined();
  });
});

// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { resolveCareBookingIdentities } from "./care-booking-source";

vi.mock("@/lib/course-cms/access", () => ({
  courseBookingCatalog: () => null,
  COURSE_BOOKING_ORG: "booking",
}));
const a = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const b = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const c = "cccccccc-cccc-4ccc-cccc-cccccccccccc";
const hash = "a".repeat(64);
const verified = "2026-12-04T00:00:00Z";
const booking = [{ id: "booking", customer_id: a, line_subject_hash: hash, verified_at: verified }];
const finance = [{ id: "finance", customer_id: b, line_subject_hash: hash, verified_at: verified }];
const pair = { id: "confirmed", booking_customer_id: a, finance_customer_id: b, revoked_at: null, verified_at: verified };
const source = { id: "session", source_customer_key: a, finance_booking_customer_id: b,
  status: "ACTIVE", evidence_kind: "LINE_VERIFIED_SESSION", revoked_at: null };

describe("official booking reminders resolve only corroborated identities", () => {
  it("uses the confirmed link rather than a shadow booking customer", () => {
    const result = resolveCareBookingIdentities([pair], [{ ...source, finance_booking_customer_id: c }], booking, finance, [], []);
    expect(result.mappings).toEqual([{ booking_id: a, finance_id: b, subject_hash: hash, match_kind: "confirmed" }]);
  });
  it("allows an official verified-session link when both LINE subjects match", () => {
    expect(resolveCareBookingIdentities([], [source], booking, finance, [], []).mappings[0].match_kind).toBe("session");
    expect(resolveCareBookingIdentities([], [source], booking, [], [], []).mappings).toEqual([]);
  });
  it("fails closed for missing, revoked, blocked and conflicting links", async () => {
    expect(resolveCareBookingIdentities([], [], booking, finance, [], []).diagnostics.unmapped).toBe(1);
    expect(resolveCareBookingIdentities([{ ...pair, revoked_at: verified }], [source], booking, finance, [], []).mappings).toEqual([]);
    expect(resolveCareBookingIdentities([pair, { ...pair, id: "duplicate", finance_customer_id: c }], [], booking, finance, [], []).diagnostics.conflicting).toBe(1);
    for (const status of ["blocked", "unbound"]) {
      const block = [{ id: "binding", line_user_id_hash: hash, customer_uuid: a, status, unbound_at: null }];
      expect(resolveCareBookingIdentities([pair], [], booking, finance, block, []).mappings).toEqual([]);
    }
    const { readCareBookingSource } = await import("./care-booking-source");
    await expect(readCareBookingSource({} as never, verified)).rejects.toThrow("source unavailable");
  });
});

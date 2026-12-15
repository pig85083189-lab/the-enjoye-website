import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSmartAnalytics, taipeiPeriodBounds } from "./smart-analytics";

type Rows = Record<string, unknown>[];

function dbWith(tables: Record<string, Rows>, errors: Record<string, { code: string; message: string }> = {}) {
  const touched: string[] = [];
  const from = vi.fn((table: string) => {
    touched.push(table);
    const eqs: Array<[string, unknown]> = [];
    const lts: Array<[string, string]> = [];
    const chain: Record<string, unknown> = {};
    chain.select = vi.fn(() => chain);
    chain.eq = vi.fn((c: string, v: unknown) => { eqs.push([c, v]); return chain; });
    chain.lt = vi.fn((c: string, v: string) => { lts.push([c, v]); return chain; });
    chain.order = vi.fn(() => chain);
    chain.range = vi.fn((fromIdx: number, toIdx: number) => {
      if (errors[table]) return Promise.resolve({ data: null, error: errors[table] });
      const rows = (tables[table] ?? [])
        .filter((r) => eqs.every(([c, v]) => r[c] === v || r[c] === undefined))
        .filter((r) => lts.every(([c, v]) => String(r[c]) < v))
        .slice(fromIdx, toIdx + 1);
      return Promise.resolve({ data: rows, error: null });
    });
    return chain;
  });
  return { db: { from } as unknown as SupabaseClient, touched };
}

const scope = {
  organizationDbId: "org-db",
  locationDbId: "loc-db-1",
  locationId: "loc-1",
  startYmd: "2026-12-01",
  endYmd: "2026-12-31",
};
const now = new Date("2026-12-15T03:00:00.000Z");

function fixture(): Record<string, Rows> {
  return {
    locations: [
      { id: "loc-db-1", app_id: "loc-1", organization_id: "org-db" },
      { id: "loc-db-2", app_id: "loc-2", organization_id: "org-db" },
    ],
    stored_value_accounts: [
      { id: "a1", customer_id: "c1", status: "ACTIVE", currency: "TWD", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", organization_id: "org-db" },
    ],
    stored_value_ledger_entries: [
      // opening (Taipei Nov) +10000 at loc-1
      { id: "l1", account_id: "a1", customer_id: "c1", type: "TOP_UP", amount_delta_minor: 10000, created_at: "2026-11-30T15:00:00Z", location_id: "loc-db-1", transaction_id: null, reverses_entry_id: null, organization_id: "org-db" },
      // Taipei Dec 1 00:30 = Nov 30 16:30Z -> in period, unassigned +6600
      { id: "l2", account_id: "a1", customer_id: "c1", type: "TOP_UP", amount_delta_minor: 6600, created_at: "2026-11-30T16:30:00Z", location_id: null, transaction_id: null, reverses_entry_id: null, organization_id: "org-db" },
      // payment at loc-1 -2000, payment at other store -500
      { id: "l3", account_id: "a1", customer_id: "c1", type: "PAYMENT", amount_delta_minor: -2000, created_at: "2026-12-10T02:00:00Z", location_id: "loc-db-1", transaction_id: "tx1", reverses_entry_id: null, organization_id: "org-db" },
      { id: "l4", account_id: "a1", customer_id: "c1", type: "PAYMENT", amount_delta_minor: -500, created_at: "2026-12-10T03:00:00Z", location_id: "loc-db-2", transaction_id: "tx2", reverses_entry_id: null, organization_id: "org-db" },
      // after period end (Taipei Jan 1) excluded by lt filter
      { id: "l5", account_id: "a1", customer_id: "c1", type: "TOP_UP", amount_delta_minor: 9999, created_at: "2026-12-31T16:00:00Z", location_id: "loc-db-1", transaction_id: null, reverses_entry_id: null, organization_id: "org-db" },
    ],
    customer_packages: [
      { id: "p1", customer_id: "c1", name_snapshot: "課程套票", session_count_snapshot: 10, purchase_transaction_id: "tx0", organization_id: "org-db" },
    ],
    package_ledger_entries: [
      { id: "pl1", customer_package_id: "p1", customer_id: "c1", type: "PURCHASE", session_delta: 10, transaction_id: "tx0", created_at: "2026-11-01T02:00:00Z", organization_id: "org-db" },
      { id: "pl2", customer_package_id: "p1", customer_id: "c1", type: "REDEMPTION", session_delta: -3, transaction_id: "tx3", created_at: "2026-12-05T02:00:00Z", organization_id: "org-db" },
    ],
    ticket_game_activities: [
      { id: "act1", name: "課程福袋", game_type: "bag", status: "active", participation: "bag", bag_price: 500, top_up_amount: null, draw_mode: "member", starts_on: "2026-12-01", ends_on: "2026-12-31", updated_at: "2026-12-01T00:00:00Z", organization_id: "org-db" },
    ],
    ticket_draw_qualifications: [
      { id: "q1", activity_id: "act1", status: "drawn", won_ticket_name: "7折券", created_at: "2026-12-02T02:00:00Z", drawn_at: "2026-12-03T02:00:00Z", cancelled_at: null, organization_id: "org-db" },
      { id: "q2", activity_id: "act1", status: "pending", won_ticket_name: null, created_at: "2026-12-04T02:00:00Z", drawn_at: null, cancelled_at: null, organization_id: "org-db" },
    ],
    ticket_wallet_entries: [
      { id: "w1", ticket_definition_id: "t1", activity_id: "act1", status: "available", remaining_uses: 2, remaining_balance: null, created_at: "2026-12-03T02:00:00Z", organization_id: "org-db" },
      { id: "w2", ticket_definition_id: "t1", activity_id: "act1", status: "used", remaining_uses: 0, remaining_balance: 0, created_at: "2026-11-03T02:00:00Z", organization_id: "org-db" },
    ],
    ticket_redemptions: [
      { id: "r1", wallet_entry_id: "w1", kind: "course", original_total: 2000, discount_total: 600, payable_total: 1400, uses_consumed: 1, balance_consumed: 0, status: "redeemed", created_at: "2026-12-06T02:00:00Z", organization_id: "org-db" },
      { id: "r2", wallet_entry_id: "w1", kind: "course", original_total: 2000, discount_total: 600, payable_total: 1400, uses_consumed: 1, balance_consumed: 0, status: "returned", created_at: "2026-12-07T02:00:00Z", organization_id: "org-db" },
    ],
    customers: [
      { id: "c1", status: "ACTIVE", membership_tier: "VIP", is_vip: true, source: "LINE", created_at: "2026-12-02T02:00:00Z", organization_id: "org-db" },
      { id: "c2", status: "ACTIVE", membership_tier: null, is_vip: false, source: null, created_at: "2026-06-02T02:00:00Z", organization_id: "org-db" },
    ],
  };
}

describe("smart analytics", () => {
  it("uses Asia/Taipei day bounds", () => {
    const { startMs, endExclusiveMs } = taipeiPeriodBounds("2026-12-01", "2026-12-31");
    expect(new Date(startMs).toISOString()).toBe("2026-11-30T16:00:00.000Z");
    expect(new Date(endExclusiveMs).toISOString()).toBe("2026-12-31T16:00:00.000Z");
  });

  it("computes liabilities, activities, members and reconciliation; unproven sections unavailable", async () => {
    const { db, touched } = dbWith(fixture());
    const result = await readSmartAnalytics(db, scope, { now });
    expect(result.generatedAt).toBe(now.toISOString());
    expect(result.availability).toBe("partial"); // appointments/treatments unproven
    expect(result.appointments.availability).toBe("unavailable");
    expect(result.treatments.availability).toBe("unavailable");
    expect(touched).not.toContain("appointments");
    expect(touched).not.toContain("treatments");
    expect(touched.some((t) => t.startsWith("member_points"))).toBe(false);

    if (result.liabilities.availability !== "ready") throw new Error("liabilities");
    expect(result.liabilities.storedValue).toMatchObject({
      openingBalanceMinor: 10000,
      periodDeltaMinor: 4100,
      closingBalanceMinor: 14100,
      locationPeriodDeltaMinor: -2000,
      unassignedPeriodDeltaMinor: 6600,
      otherLocationPeriodDeltaMinor: -500,
      periodPaymentValueMinor: 2500,
      locationPeriodPaymentValueMinor: 2000,
      locationCount: 2,
    });
    expect(result.liabilities.packages).toMatchObject({
      openingSessions: 10, periodSessionDelta: -3, closingSessions: 7,
      periodRedeemedSessions: 3, monetised: false,
    });

    if (result.activities.availability !== "ready") throw new Error("activities");
    expect(result.activities.scope).toBe("organization");
    expect(result.activities.qualifications).toMatchObject({
      createdInPeriod: 2, drawnInPeriod: 1, drawRate: 0.5,
    });
    expect(result.activities.wallet).toMatchObject({
      issuedInPeriod: 1, availableNow: 1, availableRemainingUses: 2,
    });
    expect(result.activities.redemptions).toMatchObject({
      redeemedInPeriod: 1, returnedInPeriod: 1, discountTotalMinor: 600,
    });
    expect(result.activities.byActivity[0]).toMatchObject({
      activityId: "act1", qualificationsCreatedInPeriod: 2,
      walletIssuedInPeriod: 1, redemptionDiscountMinor: 600,
    });

    if (result.members.availability !== "ready") throw new Error("members");
    expect(result.members).toMatchObject({
      customerCountAsOfPeriodEnd: 2, newInPeriod: 1, vipCount: 1,
    });
    expect(result.members.points.availability).toBe("unavailable");

    if (result.reconciliation.availability !== "ready") throw new Error("reconciliation");
    expect(result.reconciliation.allOk).toBe(true);
    expect(result.truncation.truncated).toBe(false);
  });

  it("fails closed per section on query error, other sections stay ready", async () => {
    const { db } = dbWith(fixture(), {
      ticket_wallet_entries: { code: "42703", message: "column remaining_balance does not exist" },
    });
    const result = await readSmartAnalytics(db, scope, { now });
    expect(result.activities.availability).toBe("unavailable");
    expect(result.liabilities.availability).toBe("ready");
    expect(result.members.availability).toBe("ready");
  });

  it("fails closed on malformed amounts instead of guessing", async () => {
    const tables = fixture();
    tables.stored_value_ledger_entries![0]!.amount_delta_minor = "not-a-number";
    const { db } = dbWith(tables);
    const result = await readSmartAnalytics(db, scope, { now });
    expect(result.liabilities.availability).toBe("unavailable");
  });

  it("marks truncation and makes the truncated section unavailable", async () => {
    const { db } = dbWith(fixture());
    const result = await readSmartAnalytics(db, scope, { now, maxRowsPerTable: 2 });
    // PAGE_SIZE is 1000, so a 2-row cap returns a full page for tables
    // with >=2 rows in range and must be reported, not silently totalled.
    expect(result.truncation.truncated).toBe(true);
    expect(result.truncation.tables.length).toBeGreaterThan(0);
    expect(result.availability).not.toBe("ready");
  });

  it("empty tables are ready zeros only when reads actually succeeded", async () => {
    const { db } = dbWith({});
    const result = await readSmartAnalytics(db, scope, { now });
    if (result.liabilities.availability !== "ready") throw new Error("liabilities");
    expect(result.liabilities.storedValue.closingBalanceMinor).toBe(0);
    if (result.activities.availability !== "ready") throw new Error("activities");
    expect(result.activities.qualifications.drawRate).toBeNull();
  });
});

import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readFinanceStoredValue } from "./stored-value-server";

type Rows = Record<string, unknown>[];

function dbWith(input: {
  locations: Rows;
  ledger?: Rows;
  purchases?: Rows;
  ledgerError?: { code: string; message: string };
}): SupabaseClient {
  const from = vi.fn((table: string) => {
    const rows =
      table === "locations"
        ? input.locations
        : table === "stored_value_ledger_entries"
          ? (input.ledger ?? [])
          : (input.purchases ?? []);
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "order"]) {
      chain[method] = vi.fn(() => chain);
    }
    chain.range = vi.fn((offset: number) =>
      Promise.resolve(
        table === "stored_value_ledger_entries" && input.ledgerError
          ? { data: null, error: input.ledgerError }
          : { data: offset === 0 ? rows : [], error: null },
      ),
    );
    // locations query is awaited directly (no range call)
    chain.then = (
      resolve: (value: { data: Rows; error: null }) => unknown,
    ) => Promise.resolve({ data: rows, error: null }).then(resolve);
    return chain;
  });
  return { from } as unknown as SupabaseClient;
}

const topUp = (patch: Record<string, unknown> = {}) => ({
  id: "ledger-1",
  type: "TOP_UP",
  amount_delta_minor: 6600,
  reason: "MANUAL_RECEIPT:CREDIT_CARD",
  transaction_id: null,
  reverses_entry_id: null,
  location_id: "loc-db-1",
  customer_id: "cust-db-1",
  created_by_staff_id: "staff-1",
  created_at: "2026-12-10T02:00:00.000Z",
  customer: { id: "cust-db-1", app_id: "cust-1", full_name: "王小明" },
  ...patch,
});

const purchase = (patch: Record<string, unknown> = {}) => ({
  id: "purchase-1",
  top_up_amount: 6600,
  bag_price: 500,
  total_amount: 7100,
  payment_method: "BANK_TRANSFER",
  status: "pending_draw",
  ticket_name: null,
  created_by: "staff-1",
  created_at: "2026-12-11T02:00:00.000Z",
  ...patch,
});

const oneLocation = [{ id: "loc-db-1", app_id: "loc-1" }];
const twoLocations = [
  { id: "loc-db-1", app_id: "loc-1" },
  { id: "loc-db-2", app_id: "loc-2" },
];

describe("finance stored-value server read", () => {
  it("attributes a manual top-up to its location and maps the method", async () => {
    const result = await readFinanceStoredValue(
      dbWith({ locations: twoLocations, ledger: [topUp()] }),
      { organizationDbId: "org-db", locationId: "loc-1" },
    );
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      source: "ledger_top_up",
      topUpMinor: 6600,
      bagMinor: 0,
      paymentMethod: "CARD",
      customerId: "cust-1",
    });
    expect(result.unassigned).toHaveLength(0);
  });

  it("never double-counts a TOP_UP that carries a transaction_id", async () => {
    const result = await readFinanceStoredValue(
      dbWith({
        locations: oneLocation,
        ledger: [topUp({ transaction_id: "tx-1" })],
      }),
      { organizationDbId: "org-db", locationId: "loc-1" },
    );
    expect(result.entries).toHaveLength(0);
    expect(result.unassigned).toHaveLength(0);
  });

  it("nets REVERSAL rows: full reversal drops, partial reduces", async () => {
    const reversal = (id: string, delta: number) => ({
      id,
      type: "REVERSAL",
      amount_delta_minor: delta,
      reason: "void",
      transaction_id: null,
      reverses_entry_id: "ledger-1",
      location_id: "loc-db-1",
      customer_id: "cust-db-1",
      created_by_staff_id: "staff-1",
      created_at: "2026-12-12T02:00:00.000Z",
      customer: null,
    });
    const partial = await readFinanceStoredValue(
      dbWith({ locations: oneLocation, ledger: [topUp(), reversal("rev-1", -1600)] }),
      { organizationDbId: "org-db", locationId: "loc-1" },
    );
    expect(partial.entries[0]?.topUpMinor).toBe(5000);
    const full = await readFinanceStoredValue(
      dbWith({ locations: oneLocation, ledger: [topUp(), reversal("rev-1", -6600)] }),
      { organizationDbId: "org-db", locationId: "loc-1" },
    );
    expect(full.entries).toHaveLength(0);
  });

  it("surfaces unknown-reason top-ups as unclassified, not collected", async () => {
    const result = await readFinanceStoredValue(
      dbWith({ locations: oneLocation, ledger: [topUp({ reason: "ADJUSTMENT" })] }),
      { organizationDbId: "org-db", locationId: "loc-1" },
    );
    expect(result.entries).toHaveLength(0);
    expect(result.unassigned).toEqual([
      expect.objectContaining({ amountMinor: 6600, reason: "unknown_reason" }),
    ]);
  });

  it("attributes location-less ticket purchases only for a single-location org", async () => {
    const single = await readFinanceStoredValue(
      dbWith({ locations: oneLocation, purchases: [purchase()] }),
      { organizationDbId: "org-db", locationId: "loc-1" },
    );
    expect(single.entries).toHaveLength(1);
    expect(single.entries[0]).toMatchObject({
      source: "ticket_purchase",
      topUpMinor: 6600,
      bagMinor: 500,
      paymentMethod: "TRANSFER",
    });

    const multi = await readFinanceStoredValue(
      dbWith({ locations: twoLocations, purchases: [purchase()] }),
      { organizationDbId: "org-db", locationId: "loc-1" },
    );
    expect(multi.entries).toHaveLength(0);
    expect(multi.unassigned).toEqual([
      expect.objectContaining({
        amountMinor: 7100,
        source: "ticket_purchase",
        reason: "no_location_multi_store",
      }),
    ]);
  });

  it("excludes returned purchases and other stores' top-ups", async () => {
    const result = await readFinanceStoredValue(
      dbWith({
        locations: twoLocations,
        ledger: [topUp({ location_id: "loc-db-2" })],
        purchases: [purchase({ status: "returned" })],
      }),
      { organizationDbId: "org-db", locationId: "loc-1" },
    );
    expect(result.entries).toHaveLength(0);
    expect(result.unassigned).toHaveLength(0);
  });

  it("propagates the real Finance error code (42501)", async () => {
    await expect(
      readFinanceStoredValue(
        dbWith({
          locations: oneLocation,
          ledgerError: { code: "42501", message: "permission denied" },
        }),
        { organizationDbId: "org-db", locationId: "loc-1" },
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("fails closed when a purchase total does not split", async () => {
    await expect(
      readFinanceStoredValue(
        dbWith({
          locations: oneLocation,
          purchases: [purchase({ total_amount: 9999 })],
        }),
        { organizationDbId: "org-db", locationId: "loc-1" },
      ),
    ).rejects.toThrow();
  });
});

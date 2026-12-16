import { describe, expect, it } from "vitest";
import {
  resolveAppointmentReminderBalances,
  reminderPhoneVariants,
} from "./appointment-reminder-balances-server";

type Row = Record<string, unknown>;

/** Minimal chainable Supabase mock: eq/in/is/not filters + range/limit. */
function mockDb(tables: Record<string, Row[] | { error: string }>) {
  return {
    from(table: string) {
      const source = tables[table] ?? [];
      let rows: Row[] = Array.isArray(source) ? [...source] : [];
      const error = Array.isArray(source) ? null : { message: source.error };
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      builder.select = chain;
      builder.order = chain;
      builder.eq = (column: string, value: unknown) => {
        rows = rows.filter((row) => row[column] === value);
        return builder;
      };
      builder.in = (column: string, values: unknown[]) => {
        rows = rows.filter((row) => values.includes(row[column]));
        return builder;
      };
      builder.is = (column: string, value: unknown) => {
        rows = rows.filter((row) => (row[column] ?? null) === value);
        return builder;
      };
      builder.not = (column: string, _op: string, value: unknown) => {
        rows = rows.filter((row) => (row[column] ?? null) !== value);
        return builder;
      };
      builder.range = (from: number, to: number) => {
        rows = rows.slice(from, to + 1);
        return builder;
      };
      builder.limit = (count: number) => {
        rows = rows.slice(0, count);
        return builder;
      };
      builder.then = (
        resolve: (value: { data: Row[] | null; error: unknown }) => unknown,
      ) => Promise.resolve(
        error ? { data: null, error } : { data: rows, error: null },
      ).then(resolve);
      return builder;
    },
  } as never;
}

const ORG = "org-the-enjoye";
const ORG_DB = "org-db-1";
const BOOKING_CUSTOMER = "11111111-1111-4111-8111-111111111111";
const FINANCE_CUSTOMER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-16T02:00:00.000Z"); // 12/16 10:00 Taipei

function baseTables(): Record<string, Row[]> {
  return {
    organizations: [{ id: ORG_DB, app_id: ORG }],
    customers: [
      {
        id: FINANCE_CUSTOMER, organization_id: ORG_DB,
        app_id: "cust-finance-1", phone: "0912345678",
      },
    ],
    booking_source_customer_links: [
      {
        organization_id: ORG_DB, source_customer_key: BOOKING_CUSTOMER,
        finance_booking_customer_id: FINANCE_CUSTOMER,
        status: "ACTIVE", revoked_at: null,
      },
    ],
    member_booking_finance_identity_links: [],
    member_finance_binding_challenges: [],
    customer_wallet_identities: [],
    stored_value_accounts: [
      { id: "acct-1", organization_id: ORG_DB, customer_id: FINANCE_CUSTOMER, currency: "TWD" },
    ],
    stored_value_ledger_entries: [
      { id: "l1", organization_id: ORG_DB, account_id: "acct-1", customer_id: FINANCE_CUSTOMER, amount_delta_minor: 6600 },
      { id: "l2", organization_id: ORG_DB, account_id: "acct-1", customer_id: FINANCE_CUSTOMER, amount_delta_minor: -1600 },
      // Another customer's money must never leak in.
      { id: "l3", organization_id: ORG_DB, account_id: "acct-9", customer_id: "someone-else", amount_delta_minor: 99999 },
    ],
    customer_packages: [
      { id: "pkg-1", organization_id: ORG_DB, customer_id: FINANCE_CUSTOMER, status: "ACTIVE", expires_at: null },
      { id: "pkg-2", organization_id: ORG_DB, customer_id: FINANCE_CUSTOMER, status: "ACTIVE", expires_at: "2026-01-01T00:00:00.000Z" },
      { id: "pkg-3", organization_id: ORG_DB, customer_id: FINANCE_CUSTOMER, status: "EXHAUSTED", expires_at: null },
    ],
    package_ledger_entries: [
      { id: "p1", organization_id: ORG_DB, customer_package_id: "pkg-1", customer_id: FINANCE_CUSTOMER, session_delta: 10 },
      { id: "p2", organization_id: ORG_DB, customer_package_id: "pkg-1", customer_id: FINANCE_CUSTOMER, session_delta: -2 },
      { id: "p3", organization_id: ORG_DB, customer_package_id: "pkg-2", customer_id: FINANCE_CUSTOMER, session_delta: 5 },
      { id: "p4", organization_id: ORG_DB, customer_package_id: "pkg-3", customer_id: FINANCE_CUSTOMER, session_delta: 3 },
    ],
    ticket_definitions: [
      { id: "def-1", organization_id: ORG_DB, kind: "product", expires_on: null },
      { id: "def-2", organization_id: ORG_DB, kind: "course", expires_on: "2026-12-01" },
    ],
    ticket_wallet_entries: [
      { id: "w1", organization_id: ORG_DB, member_key: FINANCE_CUSTOMER, ticket_definition_id: "def-1", status: "available", remaining_uses: 2, remaining_balance: null },
      // Phone-issued ticket: counted only because the phone is unique.
      { id: "w2", organization_id: ORG_DB, member_key: "+886912345678", ticket_definition_id: "def-1", status: "available", remaining_uses: null, remaining_balance: null },
      // Expired definition: not counted.
      { id: "w3", organization_id: ORG_DB, member_key: FINANCE_CUSTOMER, ticket_definition_id: "def-2", status: "available", remaining_uses: 1, remaining_balance: null },
      // Used up: not counted.
      { id: "w4", organization_id: ORG_DB, member_key: FINANCE_CUSTOMER, ticket_definition_id: "def-1", status: "available", remaining_uses: 0, remaining_balance: null },
      // Someone else's ticket: never counted.
      { id: "w5", organization_id: ORG_DB, member_key: "someone-else", ticket_definition_id: "def-1", status: "available", remaining_uses: 1, remaining_balance: null },
      // Name-issued ticket: names are never matched.
      { id: "w6", organization_id: ORG_DB, member_key: "王小美", ticket_definition_id: "def-1", status: "available", remaining_uses: 1, remaining_balance: null },
    ],
  };
}

const input = {
  organizationId: ORG,
  bookingCustomerId: BOOKING_CUSTOMER,
  bookingCustomerAppId: "cust-booking-1",
  now: NOW,
};

describe("appointment reminder balances", () => {
  it("resolves the customer's own stored value, package sessions and coupons", async () => {
    const balances = await resolveAppointmentReminderBalances({
      ...input, db: mockDb(baseTables()),
    });
    expect(balances).toEqual({
      storedValueBalanceMinor: 5000,
      packageSessionsRemaining: 8,
      couponCount: 2,
    });
  });

  it("known zero renders as zero, not unknown", async () => {
    const tables = baseTables();
    tables.stored_value_accounts = [];
    tables.stored_value_ledger_entries = [];
    tables.customer_packages = [];
    tables.package_ledger_entries = [];
    tables.ticket_wallet_entries = [];
    const balances = await resolveAppointmentReminderBalances({
      ...input, db: mockDb(tables),
    });
    expect(balances).toEqual({
      storedValueBalanceMinor: 0,
      packageSessionsRemaining: 0,
      couponCount: 0,
    });
  });

  it("unresolved identity is unknown for every balance, never fake zero", async () => {
    const tables = baseTables();
    tables.booking_source_customer_links = [];
    const balances = await resolveAppointmentReminderBalances({
      ...input, db: mockDb(tables),
    });
    expect(balances).toEqual({
      storedValueBalanceMinor: null,
      packageSessionsRemaining: null,
      couponCount: null,
    });
  });

  it("ambiguous links are unknown instead of guessing a person", async () => {
    const tables = baseTables();
    tables.booking_source_customer_links = [
      ...tables.booking_source_customer_links!,
      {
        organization_id: ORG_DB, source_customer_key: BOOKING_CUSTOMER,
        finance_booking_customer_id: "33333333-3333-4333-8333-333333333333",
        status: "ACTIVE", revoked_at: null,
      },
    ];
    const balances = await resolveAppointmentReminderBalances({
      ...input, db: mockDb(tables),
    });
    expect(balances.storedValueBalanceMinor).toBeNull();
    expect(balances.packageSessionsRemaining).toBeNull();
    expect(balances.couponCount).toBeNull();
  });

  it("a shared phone never matches phone-issued tickets", async () => {
    const tables = baseTables();
    tables.customers = [
      ...tables.customers!,
      {
        id: "44444444-4444-4444-8444-444444444444", organization_id: ORG_DB,
        app_id: "cust-other", phone: "0912345678",
      },
    ];
    const balances = await resolveAppointmentReminderBalances({
      ...input, db: mockDb(tables),
    });
    expect(balances.couponCount).toBe(1); // only the id-keyed ticket
    expect(balances.storedValueBalanceMinor).toBe(5000);
  });

  it("a failed query hides only that variable", async () => {
    const tables: Record<string, Row[] | { error: string }> = baseTables();
    tables.stored_value_ledger_entries = { error: "permission denied" };
    const balances = await resolveAppointmentReminderBalances({
      ...input, db: mockDb(tables),
    });
    expect(balances.storedValueBalanceMinor).toBeNull();
    expect(balances.packageSessionsRemaining).toBe(8);
    expect(balances.couponCount).toBe(2);
  });

  it("missing Finance config or org is unknown, not zero", async () => {
    expect(await resolveAppointmentReminderBalances({ ...input, db: null }))
      .toEqual({
        storedValueBalanceMinor: null,
        packageSessionsRemaining: null,
        couponCount: null,
      });
    const tables = baseTables();
    tables.organizations = [];
    expect(
      (await resolveAppointmentReminderBalances({ ...input, db: mockDb(tables) }))
        .couponCount,
    ).toBeNull();
  });

  it("phone variants cover local and +886 shapes", () => {
    expect(reminderPhoneVariants("0912-345-678")).toContain("+886912345678");
    expect(reminderPhoneVariants("+886912345678")).toContain("0912345678");
    expect(reminderPhoneVariants("")).toEqual([]);
  });
});

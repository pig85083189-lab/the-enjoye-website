import { describe, expect, it } from "vitest";
import {
  dueRecurringPeriods,
  isFinanceSettingsMissingTableError,
  parseCloseMonthInput,
  parsePeriodMonth,
  parseSaveCostInput,
  parseSaveTargetInput,
  recurringDueDate,
  recurringPeriodAligned,
} from "./smart-settings";
import {
  listFinanceSettings,
  postFinanceRecurring,
  saveFinanceSettings,
  saveFinanceTarget,
  type FinanceSettingsScope,
} from "./smart-settings-server";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const LOC = "00000000-0000-4000-8000-0000000000bb";
const scope: FinanceSettingsScope = {
  organizationDbId: ORG,
  locationDbId: LOC,
  organizationId: "org-the-enjoye",
  locationId: "loc-main",
  role: "MANAGER",
  actorStaffId: "staff-001",
};

/** Minimal chainable fake of the Supabase query builder used by the server lib. */
function fakeDb(tables: Record<string, Record<string, unknown>[]>, rpcImpl?: (fn: string, args: unknown) => unknown) {
  const state = new Map(Object.entries(tables).map(([k, v]) => [k, [...v]]));
  let seq = 0;
  function builder(table: string) {
    const filters: ((row: Record<string, unknown>) => boolean)[] = [];
    let limitN: number | null = null;
    let pendingInsert: Record<string, unknown> | null = null;
    let pendingUpdate: Record<string, unknown> | null = null;
    const rows = () => {
      if (!state.has(table)) {
        return { data: null, error: { message: `Could not find the table 'public.${table}' in the schema cache`, code: "PGRST205" } };
      }
      let out = state.get(table)!.filter((r) => filters.every((f) => f(r)));
      if (pendingInsert) {
        const row = {
          id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
          row_version: 1,
          created_at: "2026-12-15T00:00:00Z",
          updated_at: "2026-12-15T00:00:00Z",
          ...pendingInsert,
        };
        state.get(table)!.push(row);
        out = [row];
      } else if (pendingUpdate) {
        out = out.map((r) => Object.assign(r, pendingUpdate));
      }
      if (limitN != null) out = out.slice(0, limitN);
      return { data: out.map((r) => ({ ...r })), error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      insert: (payload: Record<string, unknown>) => { pendingInsert = payload; return q; },
      update: (payload: Record<string, unknown>) => { pendingUpdate = payload; return q; },
      eq: (col: string, val: unknown) => { filters.push((r) => r[col] === val); return q; },
      is: (col: string, val: unknown) => { filters.push((r) => (r[col] ?? null) === val); return q; },
      or: (expr: string) => {
        // Only the orgOrLocation shape: location_id.eq.<uuid>,location_id.is.null
        const m = /^location_id\.eq\.([^,]+),location_id\.is\.null$/.exec(expr);
        if (!m) throw new Error(`fakeDb: unsupported or() ${expr}`);
        filters.push((r) => r.location_id === m[1] || r.location_id == null);
        return q;
      },
      order: () => q,
      limit: (n: number) => { limitN = n; return q; },
      then: (resolve: (v: unknown) => void) => resolve(rows()),
    };
    return q;
  }
  return {
    db: {
      from: (table: string) => builder(table),
      rpc: async (fn: string, args: unknown) => rpcImpl ? rpcImpl(fn, args) : { data: null, error: { message: "no rpc", code: "PGRST202" } },
    } as never,
    state,
  };
}

function emptyTables(): Record<string, Record<string, unknown>[]> {
  return {
    finance_settings: [],
    finance_expense_categories: [],
    finance_targets: [],
    finance_budgets: [],
    finance_recurring_expenses: [],
    finance_recurring_expense_postings: [],
    finance_cost_versions: [],
    finance_monthly_closes: [],
    finance_monthly_snapshots: [],
    finance_audit_log: [],
  };
}

describe("smart-settings validation", () => {
  it("normalizes period months and rejects bad ones", () => {
    expect(parsePeriodMonth("2026-12")).toBe("2026-12-01");
    expect(parsePeriodMonth("2026-12-01")).toBe("2026-12-01");
    expect(() => parsePeriodMonth("2026-13")).toThrow();
    expect(() => parsePeriodMonth("2026-12-15")).toThrow();
  });

  it("count metrics use targetCount, amount metrics use targetAmountMinor", () => {
    const count = parseSaveTargetInput({ periodMonth: "2026-12", metric: "transaction_count", targetCount: 300 });
    expect(count.targetCount).toBe(300);
    expect(count.targetAmountMinor).toBeNull();
    const amount = parseSaveTargetInput({ periodMonth: "2026-12", metric: "NET_RECEIPTS", targetAmountMinor: 500000, stretchAmountMinor: 600000 });
    expect(amount.targetAmountMinor).toBe(500000);
    expect(() => parseSaveTargetInput({ periodMonth: "2026-12", metric: "NET_RECEIPTS", targetAmountMinor: 500000, stretchAmountMinor: 1 })).toThrow();
    expect(() => parseSaveTargetInput({ periodMonth: "2026-12", metric: "NOPE", targetAmountMinor: 1 })).toThrow();
  });

  it("package cost requires unitsPerPackage and a subject", () => {
    const base = { subjectType: "PACKAGE", subjectAppId: "pkg-1", nameSnapshot: "套票", unitCostMinor: 10000, effectiveFrom: "2026-12-01" };
    expect(() => parseSaveCostInput(base)).toThrow(/unitsPerPackage/);
    expect(parseSaveCostInput({ ...base, unitsPerPackage: 10 }).unitsPerPackage).toBe(10);
    expect(() => parseSaveCostInput({ ...base, unitsPerPackage: 10, subjectAppId: "" })).toThrow();
  });

  it("closeMonth refuses truncated or unmarked sources", () => {
    const base = {
      periodMonth: "2026-11",
      metrics: {},
      netReceiptsMinor: 1, grossReceiptsMinor: 2, refundDeductedMinor: 1, expenseTotalMinor: 0,
    };
    expect(() => parseCloseMonthInput({ ...base, sourceCounts: { truncated: true } })).toThrow(/截斷/);
    expect(() => parseCloseMonthInput({ ...base, sourceCounts: {} })).toThrow();
    expect(parseCloseMonthInput({ ...base, sourceCounts: { truncated: false } }).periodMonth).toBe("2026-11-01");
  });

  it("recurring due dates clamp to month end and frequencies align", () => {
    expect(recurringDueDate("2027-02-01", 31)).toBe("2027-02-28");
    expect(recurringDueDate("2026-12-01", 5)).toBe("2026-12-05");
    expect(recurringPeriodAligned("QUARTERLY", "2026-01-01", "2026-04-01")).toBe(true);
    expect(recurringPeriodAligned("QUARTERLY", "2026-01-01", "2026-05-01")).toBe(false);
    expect(recurringPeriodAligned("YEARLY", "2026-01-01", "2027-01-01")).toBe(true);
    const due = dueRecurringPeriods(
      { frequency: "MONTHLY", startPeriodMonth: "2026-10-01", endPeriodMonth: null, isActive: true },
      new Set(["2026-11-01"]),
      "2026-12-01",
    );
    expect(due.periods).toEqual(["2026-10-01", "2026-12-01"]);
  });

  it("missing-table errors are detected, other errors are not", () => {
    expect(isFinanceSettingsMissingTableError({ code: "PGRST205", message: "x" })).toBe(true);
    expect(isFinanceSettingsMissingTableError({ code: "42P01", message: "x" })).toBe(true);
    expect(isFinanceSettingsMissingTableError({ code: "42501", message: "permission denied" })).toBe(false);
  });
});

describe("smart-settings server", () => {
  it("list on missing tables throws unavailable, never zeros", async () => {
    const { db } = fakeDb({});
    await expect(listFinanceSettings(db, scope)).rejects.toMatchObject({
      code: "FINANCE_SETTINGS_TABLES_MISSING",
      status: 503,
    });
  });

  it("list returns defaults labeled as default when nothing is saved", async () => {
    const { db } = fakeDb(emptyTables());
    const result = await listFinanceSettings(db, scope, { now: new Date("2026-12-15T04:00:00Z") });
    expect(result.availability).toBe("ready");
    expect(result.settings.source).toBe("default");
    expect(result.settings.cardFeeBps).toBeNull();
    expect(result.targets).toEqual([]);
    expect(result.systemCategories).toHaveLength(11);
  });

  it("saveTarget inserts, replays by idempotency key, and enforces rowVersion", async () => {
    const { db, state } = fakeDb(emptyTables());
    const input = parseSaveTargetInput({
      periodMonth: "2026-12", metric: "NET_RECEIPTS", targetAmountMinor: 500000,
      idempotencyKey: "target-2026-12-net-1",
    });
    const first = await saveFinanceTarget(db, scope, input);
    expect(first.replay).toBe(false);
    expect(first.target.rowVersion).toBe(1);
    const replay = await saveFinanceTarget(db, scope, input);
    expect(replay.replay).toBe(true);
    expect(state.get("finance_targets")).toHaveLength(1);
    // Update without rowVersion is refused; with it, version bumps.
    await expect(saveFinanceTarget(db, scope, parseSaveTargetInput({
      periodMonth: "2026-12", metric: "NET_RECEIPTS", targetAmountMinor: 550000,
    }))).rejects.toMatchObject({ code: "FINANCE_SETTINGS_ROW_VERSION_CONFLICT" });
    const updated = await saveFinanceTarget(db, scope, parseSaveTargetInput({
      periodMonth: "2026-12", metric: "NET_RECEIPTS", targetAmountMinor: 550000, rowVersion: 1,
    }));
    expect(updated.target.targetAmountMinor).toBe(550000);
    expect(updated.target.rowVersion).toBe(2);
    expect(state.get("finance_audit_log")!.length).toBeGreaterThan(0);
  });

  it("closed month blocks target edits", async () => {
    const tables = emptyTables();
    tables.finance_monthly_closes = [{
      id: "00000000-0000-4000-8000-0000000000cc", organization_id: ORG, location_id: LOC,
      period_month: "2026-11-01", status: "CLOSED", current_revision: 1, row_version: 2,
    }];
    const { db } = fakeDb(tables);
    await expect(saveFinanceTarget(db, scope, parseSaveTargetInput({
      periodMonth: "2026-11", metric: "NET_RECEIPTS", targetAmountMinor: 1,
    }))).rejects.toMatchObject({ code: "FINANCE_SETTINGS_MONTH_CLOSED", status: 409 });
  });

  it("organization-shared settings are OWNER-only", async () => {
    const { db } = fakeDb(emptyTables());
    const input = { scope: "organization" as const, currency: "TWD", timezone: "Asia/Taipei", cardFeeBps: 200, targetBasis: "NET_RECEIPTS" as const, monthCloseLockDay: null, recurringAutoPost: false, settings: {}, rowVersion: null, idempotencyKey: null };
    await expect(saveFinanceSettings(db, scope, input)).rejects.toMatchObject({ status: 403 });
    const owner = await saveFinanceSettings(db, { ...scope, role: "OWNER" }, input);
    expect(owner.settings.scope).toBe("organization");
    expect(owner.settings.cardFeeBps).toBe(200);
  });

  it("postRecurring maps RPC result and skipped conflict", async () => {
    const posting = {
      id: "00000000-0000-4000-8000-0000000000dd", recurring_expense_id: "00000000-0000-4000-8000-0000000000ee",
      period_month: "2026-12-01", status: "POSTED", expense_id: "00000000-0000-4000-8000-0000000000ff",
      expense_app_id: "exp-abc-123", expense_date: "2026-12-05", posted_amount_minor: 30000,
      note: null, posted_by_staff_id: "staff-001", created_at: "2026-12-15T00:00:00Z",
    };
    const ok = fakeDb(emptyTables(), () => ({ data: { posting, replay: false }, error: null }));
    const result = await postFinanceRecurring(ok.db, scope, {
      recurringExpenseId: posting.recurring_expense_id, periodMonth: "2026-12-01",
      amountMinor: null, expenseDate: null, idempotencyKey: null,
    });
    expect(result.posting.expenseAppId).toBe("exp-abc-123");

    const skipped = fakeDb(emptyTables(), () => ({ data: { posting: { ...posting, status: "SKIPPED" }, replay: true }, error: null }));
    await expect(postFinanceRecurring(skipped.db, scope, {
      recurringExpenseId: posting.recurring_expense_id, periodMonth: "2026-12-01",
      amountMinor: null, expenseDate: null, idempotencyKey: null,
    })).rejects.toMatchObject({ code: "FINANCE_SETTINGS_RECURRING_SKIPPED" });

    const closed = fakeDb(emptyTables(), () => ({ data: null, error: { message: "2026-11 已封存", code: "FS001" } }));
    await expect(postFinanceRecurring(closed.db, scope, {
      recurringExpenseId: posting.recurring_expense_id, periodMonth: "2026-11-01",
      amountMinor: null, expenseDate: null, idempotencyKey: null,
    })).rejects.toMatchObject({ code: "FINANCE_SETTINGS_MONTH_CLOSED", status: 409 });
  });
});

import { describe, expect, it } from "vitest";
import {
  isFinanceExpenseAppId,
  newFinanceExpenseAppId,
  parseFinanceExpenseCreateInput,
  parseFinanceExpenseRow,
} from "./expense-server";

describe("finance expense server parsing", () => {
  it("accepts a valid create payload and normalizes enums", () => {
    const input = parseFinanceExpenseCreateInput({
      expenseDate: "2026-12-15",
      category: "supplies",
      name: "  耗材  ",
      amountMinor: 1200,
      paymentMethod: "cash",
      vendor: " 廠商 ",
      note: "",
      appId: "EXP-ABC123-XYZ9",
    });
    expect(input).toEqual({
      expenseDate: "2026-12-15",
      category: "SUPPLIES",
      name: "耗材",
      amountMinor: 1200,
      paymentMethod: "CASH",
      vendor: "廠商",
      note: null,
      appId: "exp-abc123-xyz9",
    });
  });

  it("rejects bad date, category, amount, payment method and app_id", () => {
    const base = {
      expenseDate: "2026-12-15",
      category: "RENT",
      name: "店租",
      amountMinor: 100,
    };
    expect(() => parseFinanceExpenseCreateInput({ ...base, expenseDate: "2026-02-30" })).toThrow();
    expect(() => parseFinanceExpenseCreateInput({ ...base, category: "NOPE" })).toThrow();
    expect(() => parseFinanceExpenseCreateInput({ ...base, amountMinor: 0 })).toThrow();
    expect(() => parseFinanceExpenseCreateInput({ ...base, amountMinor: 1.5 })).toThrow();
    expect(() => parseFinanceExpenseCreateInput({ ...base, paymentMethod: "STORED_VALUE" })).toThrow();
    expect(() => parseFinanceExpenseCreateInput({ ...base, appId: "exp_1_2" })).toThrow();
    expect(() => parseFinanceExpenseCreateInput({ ...base, name: " " })).toThrow();
  });

  it("generated app ids match the database format constraint", () => {
    expect(isFinanceExpenseAppId(newFinanceExpenseAppId())).toBe(true);
    expect(isFinanceExpenseAppId("exp-abc-123")).toBe(true);
    expect(isFinanceExpenseAppId("EXP-abc-123")).toBe(false);
  });

  it("maps a Finance row to Expense with app_id as id", () => {
    const expense = parseFinanceExpenseRow(
      {
        id: "00000000-0000-4000-8000-000000000001",
        app_id: "exp-abc-123",
        expense_date: "2026-12-15",
        category: "UTILITIES",
        name: "水電",
        amount_minor: 3456,
        payment_method: "TRANSFER",
        vendor: null,
        note: null,
        receipt_url: null,
        created_by_staff_id: "staff-001",
        created_at: "2026-12-15T01:00:00Z",
        updated_at: "2026-12-15T01:00:00Z",
      },
      { organizationId: "org-the-enjoye", locationId: "loc-main" },
    );
    expect(expense.id).toBe("exp-abc-123");
    expect(expense.organizationId).toBe("org-the-enjoye");
    expect(expense.amountMinor).toBe(3456);
    expect(expense.createdByStaffId).toBe("staff-001");
  });

  it("fails closed on malformed rows", () => {
    expect(() =>
      parseFinanceExpenseRow(
        { id: "x", app_id: "exp-a-b", expense_date: "2026-12-15", category: "NOPE" },
        { organizationId: "org", locationId: "loc" },
      ),
    ).toThrow();
  });
});

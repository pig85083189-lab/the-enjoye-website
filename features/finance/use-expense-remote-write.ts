"use client";

import type { Expense } from "@/lib/finance/domain";
import type { ExpenseRemoteCreateInput } from "@/lib/finance/expense-remote-write-pilot";

/**
 * Expense creates go through the server route: public.expenses lives in
 * the Finance Supabase project, while the browser client is connected
 * to Booking/auth. The route validates role (OWNER/MANAGER), store and
 * the write pilot, and fills created_by_staff_id from the authenticated
 * membership. Server error messages name the true cause and are shown
 * verbatim in the dialog.
 */
export async function submitExpenseRemoteCreate(
  input: ExpenseRemoteCreateInput,
): Promise<Expense> {
  let response: Response;
  try {
    response = await fetch("/api/staff/finance/expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        action: "create",
        organizationId: input.organizationId,
        locationId: input.locationId,
        expense: {
          expenseDate: input.expenseDate,
          category: input.category,
          name: input.name,
          amountMinor: input.amountMinor,
          paymentMethod: input.paymentMethod ?? null,
          vendor: input.vendor ?? null,
          note: input.note ?? null,
          appId: input.appId ?? null,
        },
      }),
    });
  } catch {
    throw new Error("支出新增失敗：無法連線支出新增服務。未寫入任何支出。");
  }
  const payload = (await response.json().catch(() => null)) as
    | { expense?: Expense; error?: unknown; code?: unknown }
    | null;
  if (!response.ok || !payload?.expense) {
    const message =
      payload && typeof payload.error === "string" && payload.error
        ? payload.error
        : `支出新增失敗（HTTP ${response.status}）。未寫入任何支出。`;
    throw Object.assign(new Error(message), {
      code: typeof payload?.code === "string" ? payload.code : undefined,
    });
  }
  return payload.expense;
}

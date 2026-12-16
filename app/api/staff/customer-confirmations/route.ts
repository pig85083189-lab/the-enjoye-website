import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import {
  CUSTOMER_CONFIRMATION_UNAVAILABLE_MESSAGE,
  isValidYm,
  summarizeBeauticianPerformance,
} from "@/lib/customer-confirmation/domain";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import {
  listEmployeeCategorySales,
  listEmployeeRoster,
} from "@/lib/customer-confirmation/employee-stats-server";
import {
  backfillConfirmations,
  createBookingConfirmationClient,
  getCustomerConfirmationDiagnostics,
  isCustomerConfirmationEnabled,
  isMissingConfirmationTableError,
  listConfirmations,
  reopenConfirmation,
  resolveConfirmationScope,
} from "@/lib/customer-confirmation/server";

const headers = { "Cache-Control": "private, no-store" };
const READERS = new Set(["OWNER", "MANAGER", "ACCOUNTANT"]);
const WRITERS = new Set(["OWNER", "MANAGER"]);

/**
 * POST /api/staff/customer-confirmations
 * Body: { action: "list" | "backfill" | "reopen", organizationId,
 *         locationId, month: "YYYY-MM", confirmationId? }
 *
 * 客人消費確認 back office. Records live in the Booking project; membership,
 * role (read OWNER/MANAGER/ACCOUNTANT, write OWNER/MANAGER) and location
 * scope are validated before the Booking service_role client is used.
 * Month-end beautician summary counts ONLY customer-confirmed records;
 * pending/issue are returned separately. Until the Booking SQL is run the
 * route fails closed with availability:"unavailable" (no fake rows).
 * Backfill additionally requires BEAUTY_OS_CUSTOMER_CONFIRMATION_ENABLED=1.
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "客人消費確認處理失敗：請檢查組織、門市與月份", code: "CONFIRMATION_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const action =
    body.action === "list" || body.action === "backfill" || body.action === "reopen"
      ? body.action
      : null;
  const organizationId =
    typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  const locationId =
    typeof body.locationId === "string" ? body.locationId.trim() : "";
  const month = typeof body.month === "string" ? body.month.trim() : "";
  const confirmationId =
    typeof body.confirmationId === "string" ? body.confirmationId.trim() : "";
  if (
    !action ||
    !organizationId ||
    organizationId.length > 100 ||
    !locationId ||
    locationId.length > 100 ||
    !isValidYm(month) ||
    (action === "reopen" && !confirmationId)
  ) {
    return Response.json(
      { error: "客人消費確認處理失敗：請選擇組織、門市與月份", code: "CONFIRMATION_BAD_REQUEST" },
      { status: 400, headers },
    );
  }
  const isWrite = action !== "list";

  const identity = await getAuthenticatedStaffMembership({ organizationId });
  const role =
    identity.status === "ok" ? identity.membership.role.trim().toUpperCase() : null;
  const allowed = isWrite ? WRITERS : READERS;
  if (
    identity.status !== "ok" ||
    !identity.membership.isActive ||
    !role ||
    !allowed.has(role)
  ) {
    return Response.json(
      {
        error:
          `客人消費確認${isWrite ? "處理" : "讀取"}失敗：目前登入角色不符合權限` +
          `（${isWrite ? "限 OWNER / MANAGER" : "讀取限 OWNER / MANAGER / ACCOUNTANT"}）。` +
          (isWrite ? "未寫入任何資料。" : "目前不顯示確認資料。"),
        code: "CONFIRMATION_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }
  if (role !== "OWNER" && !identity.membership.locationIds.includes(locationId)) {
    return Response.json(
      {
        error:
          "客人消費確認處理失敗：目前帳號沒有這個門市的權限。" +
          (isWrite ? "未寫入任何資料。" : ""),
        code: "CONFIRMATION_LOCATION_FORBIDDEN",
      },
      { status: 403, headers },
    );
  }

  const db = createBookingConfirmationClient();
  if (!db) {
    return Response.json(
      {
        availability: "unavailable",
        message: CUSTOMER_CONFIRMATION_UNAVAILABLE_MESSAGE,
        diagnostics: await getCustomerConfirmationDiagnostics(null),
      },
      { headers },
    );
  }

  try {
    const scope = await resolveConfirmationScope(db, organizationId, locationId);
    if (!scope) {
      return Response.json(
        {
          error: "客人消費確認處理失敗：這個門市不屬於目前組織，或帳號沒有這個門市的權限。",
          code: "CONFIRMATION_LOCATION_FORBIDDEN",
        },
        { status: 403, headers },
      );
    }

    let backfill: Awaited<ReturnType<typeof backfillConfirmations>> | null =
      null;
    if (action === "backfill") {
      if (!isCustomerConfirmationEnabled()) {
        return Response.json(
          {
            availability: "unavailable",
            message: CUSTOMER_CONFIRMATION_UNAVAILABLE_MESSAGE,
            diagnostics: await getCustomerConfirmationDiagnostics(db, scope),
          },
          { headers },
        );
      }
      backfill = await backfillConfirmations(db, scope, month);
    }
    if (action === "reopen") {
      const reopened = await reopenConfirmation(
        db,
        scope,
        confirmationId,
        identity.membership.userId,
      );
      if (!reopened) {
        return Response.json(
          {
            error: "這筆不是「有問題」狀態，或不屬於本門市，未變更。請重新整理後再試。",
            code: "CONFIRMATION_REOPEN_CONFLICT",
          },
          { status: 409, headers },
        );
      }
    }

    const rows = await listConfirmations(db, scope, month);

    // Checkout employee stats extras (list only): every active employee at
    // this location plus completed product / stored-value / package sales.
    // Each extra fails beside the card; confirmed therapy numbers still show.
    let roster: Awaited<ReturnType<typeof listEmployeeRoster>> = [];
    let rosterError: string | undefined;
    let categorySales: Awaited<
      ReturnType<typeof listEmployeeCategorySales>
    > = [];
    let categorySalesError: string | undefined;
    if (action === "list") {
      const [rosterResult, categoryResult] = await Promise.allSettled([
        listEmployeeRoster(db, organizationId, locationId),
        listEmployeeCategorySales({
          bookingDb: db,
          bookingScope: scope,
          financeDb: createBeautyOsFinanceClient(),
          organizationAppId: organizationId,
          locationAppId: locationId,
          month,
        }),
      ]);
      if (rosterResult.status === "fulfilled") {
        roster = rosterResult.value;
      } else {
        rosterError = "EMPLOYEE_ROSTER_UNAVAILABLE";
        console.error("[staff-customer-confirmations] roster_unavailable");
      }
      if (categoryResult.status === "fulfilled") {
        categorySales = categoryResult.value;
      } else {
        categorySalesError = "EMPLOYEE_CATEGORY_SALES_UNAVAILABLE";
        console.error(
          "[staff-customer-confirmations] category_sales_unavailable",
        );
      }
    }

    return Response.json(
      {
        availability: "ready",
        generationEnabled: isCustomerConfirmationEnabled(),
        diagnostics: await getCustomerConfirmationDiagnostics(db, scope),
        month,
        rows,
        summary: summarizeBeauticianPerformance(rows),
        roster,
        rosterError,
        categorySales,
        categorySalesError,
        backfill,
      },
      { headers },
    );
  } catch (error) {
    if (isMissingConfirmationTableError(error)) {
      return Response.json(
        {
          availability: "unavailable",
          message: CUSTOMER_CONFIRMATION_UNAVAILABLE_MESSAGE,
          diagnostics: await getCustomerConfirmationDiagnostics(db),
        },
        { headers },
      );
    }
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    console.error("[staff-customer-confirmations]", action, code || "failed");
    return Response.json(
      {
        error:
          `客人消費確認處理失敗${code ? `（錯誤代碼 ${code}）` : ""}。` +
          (isWrite ? "未寫入任何資料。" : "目前不顯示確認資料。"),
        code: code || "CONFIRMATION_FAILED",
      },
      { status: 503, headers },
    );
  }
}

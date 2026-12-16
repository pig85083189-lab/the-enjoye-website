import { describe, expect, it } from "vitest";
import {
  BOOKING_SUPABASE_ORIGIN,
  buildDetailSnapshot,
  isConfirmationOutcomeFailure,
  isValidYm,
  parseCustomerConfirmationEnabled,
  resolveBookingServiceRoleConfig,
  summarizeBeauticianPerformance,
  taipeiMonthBoundsUtc,
  type ConfirmationSourceTransaction,
  type ConsumptionConfirmation,
} from "./domain";

const tx: ConfirmationSourceTransaction = {
  id: "tx-1",
  transaction_number: "R-1001",
  status: "COMPLETED",
  subtotal_minor: 2800,
  discount_total_minor: 300,
  total_minor: 2500,
  created_by_staff_id: "staff-handler",
  completed_at: "2026-12-16T06:00:00.000Z",
  appointment_id: "appt-1",
  package_redemption: { sessions: 1 },
  customer: { app_id: "cust-1", full_name: "小美" },
  items: [
    {
      type: "SERVICE",
      name_snapshot: "臉部保養",
      quantity: 1,
      unit_price_minor: 2800,
      line_total_minor: 2500,
      sort_order: 0,
    },
  ],
  payments: [
    { method: "STORED_VALUE", amount_minor: 1000 },
    { method: "CARD", amount_minor: 1500 },
  ],
};

function row(
  status: ConsumptionConfirmation["status"],
  totalMinor: number,
  sessions = 0,
  voided = false,
): ConsumptionConfirmation {
  return {
    id: `${status}-${totalMinor}`,
    status,
    customerAppId: "cust-1",
    detail: {
      transactionNumber: "R-1",
      completedAt: "2026-12-16T06:00:00.000Z",
      customerName: "小美",
      beauticianStaffId: "staff-a",
      beauticianName: "宜欣",
      beauticianSource: "APPOINTMENT",
      appointmentAppId: "appt-1",
      items: [
        {
          name: "臉部保養",
          type: "SERVICE",
          quantity: 1,
          unitPriceMinor: totalMinor,
          lineTotalMinor: totalMinor,
        },
      ],
      payments: [],
      subtotalMinor: totalMinor,
      discountMinor: 0,
      totalMinor,
      packageSessions: sessions,
      storedValueMinor: 0,
    },
    issueNote: null,
    confirmedAt: null,
    createdAt: "2026-12-16T06:00:00.000Z",
    transactionVoided: voided,
  };
}

describe("客人消費確認明細快照", () => {
  it("課程/美容師/金額/付款/扣堂/儲值都進快照，美容師用預約服務者", () => {
    const detail = buildDetailSnapshot(
      tx,
      { app_id: "appt-app-1", staff_id: "staff-a", staff_name_snapshot: "宜欣" },
      "經手人",
    );
    expect(detail.beauticianStaffId).toBe("staff-a");
    expect(detail.beauticianName).toBe("宜欣");
    expect(detail.beauticianSource).toBe("APPOINTMENT");
    expect(detail.items[0].name).toBe("臉部保養");
    expect(detail.totalMinor).toBe(2500);
    expect(detail.packageSessions).toBe(1);
    expect(detail.storedValueMinor).toBe(1000);
    expect(detail.payments).toHaveLength(2);
  });

  it("無預約散客用結帳經手人並標明來源", () => {
    const detail = buildDetailSnapshot(tx, null, "櫃檯小王");
    expect(detail.beauticianStaffId).toBe("staff-handler");
    expect(detail.beauticianName).toBe("櫃檯小王");
    expect(detail.beauticianSource).toBe("CHECKOUT_HANDLER");
  });
});

describe("月底美容師績效只算客人已確認", () => {
  it("未確認/有問題另外列、不進績效；作廢完全不計", () => {
    const [summary] = summarizeBeauticianPerformance([
      row("CONFIRMED", 2500, 1),
      row("CONFIRMED", 1000),
      row("PENDING", 3000, 1),
      row("ISSUE", 2000),
      row("CONFIRMED", 9999, 0, true),
    ]);
    expect(summary.confirmedCount).toBe(2);
    expect(summary.confirmedAmountMinor).toBe(3500);
    expect(summary.confirmedCourseAmountMinor).toBe(3500);
    expect(summary.confirmedSessions).toBe(1);
    expect(summary.pendingCount).toBe(1);
    expect(summary.pendingAmountMinor).toBe(3000);
    expect(summary.issueCount).toBe(1);
    expect(summary.issueAmountMinor).toBe(2000);
  });
});

describe("月份邊界（Asia/Taipei）", () => {
  it("2026-12 的 UTC 界線是 11/30 16:00Z 到 12/31 16:00Z", () => {
    expect(taipeiMonthBoundsUtc("2026-12")).toEqual({
      startIso: "2026-11-30T16:00:00.000Z",
      endIso: "2026-12-31T16:00:00.000Z",
    });
    expect(isValidYm("2026-13")).toBe(false);
    expect(isValidYm("2026-12")).toBe(true);
  });
});


const SERVICE_JWT = "header.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.signature";
const ANON_JWT = "header.eyJyb2xlIjoiYW5vbiJ9.signature";

describe("Booking client env 解析（Production fallback）", () => {
  it("主要 env 只在 Preview 時，用 COURSE_CMS_BOOKING_* 配對", () => {
    const config = resolveBookingServiceRoleConfig({
      COURSE_CMS_BOOKING_SUPABASE_URL: BOOKING_SUPABASE_ORIGIN,
      COURSE_CMS_BOOKING_SUPABASE_KEY: SERVICE_JWT,
    });
    expect(config.configured).toBe(true);
    expect(config.source).toBe("course_cms_booking");
    expect(config.reason).toBe("ok");
  });

  it("主要配對可用時優先用主要配對，不需要 publishable key", () => {
    const config = resolveBookingServiceRoleConfig({
      NEXT_PUBLIC_SUPABASE_URL: `${BOOKING_SUPABASE_ORIGIN}/`,
      SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test",
      COURSE_CMS_BOOKING_SUPABASE_URL: BOOKING_SUPABASE_ORIGIN,
      COURSE_CMS_BOOKING_SUPABASE_KEY: SERVICE_JWT,
    });
    expect(config.configured).toBe(true);
    expect(config.source).toBe("primary");
  });

  it("origin 不是 Booking 專案時拒絕（不寫錯專案）", () => {
    const config = resolveBookingServiceRoleConfig({
      COURSE_CMS_BOOKING_SUPABASE_URL:
        "https://bfzquejrtgqzzarhkiya.supabase.co",
      COURSE_CMS_BOOKING_SUPABASE_KEY: SERVICE_JWT,
    });
    expect(config.configured).toBe(false);
    expect(config.reason).toBe("origin_mismatch");
    expect(config.key).toBeNull();
  });

  it("key 不是 service_role 時拒絕並回固定代碼", () => {
    const config = resolveBookingServiceRoleConfig({
      COURSE_CMS_BOOKING_SUPABASE_URL: BOOKING_SUPABASE_ORIGIN,
      COURSE_CMS_BOOKING_SUPABASE_KEY: ANON_JWT,
    });
    expect(config.configured).toBe(false);
    expect(config.reason).toBe("key_not_service_role");
  });

  it("完全沒設定時 missing_env，只回名稱不回值", () => {
    const config = resolveBookingServiceRoleConfig({
      COURSE_CMS_BOOKING_SUPABASE_URL: BOOKING_SUPABASE_ORIGIN,
    });
    expect(config.configured).toBe(false);
    expect(config.reason).toBe("missing_env");
    expect(config.presentEnvNames).toEqual([
      "COURSE_CMS_BOOKING_SUPABASE_URL",
    ]);
  });
});

describe("產生開關與 outcome 代碼", () => {
  it("1 / true（含空白）開啟，其他值關閉", () => {
    expect(parseCustomerConfirmationEnabled("1")).toBe(true);
    expect(parseCustomerConfirmationEnabled(" true ")).toBe(true);
    expect(parseCustomerConfirmationEnabled("0")).toBe(false);
    expect(parseCustomerConfirmationEnabled(undefined)).toBe(false);
  });

  it("只有失敗代碼需要提示員工", () => {
    expect(isConfirmationOutcomeFailure("created")).toBe(false);
    expect(isConfirmationOutcomeFailure("existing")).toBe(false);
    expect(isConfirmationOutcomeFailure("disabled")).toBe(false);
    expect(isConfirmationOutcomeFailure("client_unavailable")).toBe(true);
    expect(isConfirmationOutcomeFailure("missing_customer_app_id")).toBe(true);
    expect(isConfirmationOutcomeFailure("no_transaction")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  BOOKING_SUPABASE_ORIGIN,
  buildDetailSnapshot,
  employeeServiceStats,
  employeeServiceStatsTotal,
  isConfirmationOutcomeFailure,
  isValidYm,
  parseCustomerConfirmationEnabled,
  resolveBookingServiceRoleConfig,
  summarizeBeauticianPerformance,
  taipeiMonthBoundsUtc,
  taipeiYmdOfInstant,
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
  it("待確認/有問題另外列、不進績效；作廢完全不計", () => {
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

import {
  isPendingConfirmationVisibleToMember,
  planConfirmationGeneration,
  type ExistingConfirmationState,
} from "./domain";

describe("作廢後換課程重新結帳產生新待確認", () => {
  const oldDetail = buildDetailSnapshot(tx, null, "");
  // 重新結帳：新交易（新收據、新課程、新金額、新完成時間），
  // 客人 app_id 為空（缺少會員編號），customer_id 仍對得上。
  const recheckoutTx: ConfirmationSourceTransaction = {
    ...tx,
    id: "tx-2",
    transaction_number: "R-1002",
    total_minor: 2070,
    subtotal_minor: 2070,
    discount_total_minor: 0,
    completed_at: "2026-12-16T08:30:00.000Z",
    customer: { app_id: null, full_name: "杜宜欣" },
    items: [
      {
        type: "SERVICE",
        name_snapshot: "新課程",
        quantity: 1,
        unit_price_minor: 2070,
        line_total_minor: 2070,
        sort_order: 0,
      },
    ],
    payments: [{ method: "CASH", amount_minor: 2070 }],
  };
  const newDetail = buildDetailSnapshot(recheckoutTx, null, "");

  it("新交易必產生新待確認，空 app_id 不擋（customer_id 對得上）", () => {
    expect(
      planConfirmationGeneration({
        transactionStatus: "COMPLETED",
        customerId: "customer-db-1",
        detail: newDetail,
        existing: null,
      }),
    ).toEqual({ action: "create" });
  });

  it("舊 ISSUE 紀錄不擋新單：舊單屬舊交易，新交易照樣 create", () => {
    // 舊紀錄 source_transaction_id = tx-1（已作廢），新交易 tx-2
    // 查不到既有紀錄（existing=null），舊 ISSUE 不進績效也不擋。
    const plan = planConfirmationGeneration({
      transactionStatus: recheckoutTx.status,
      customerId: "customer-db-1",
      detail: newDetail,
      existing: null,
    });
    expect(plan.action).toBe("create");
    const [summary] = summarizeBeauticianPerformance([
      { ...row("ISSUE", 2500), transactionVoided: true },
      {
        ...row("PENDING", 2070),
        id: "new-pending",
        customerAppId: "",
        detail: newDetail,
      },
    ]);
    expect(summary.confirmedCount).toBe(0);
    expect(summary.issueCount).toBe(0);
    expect(summary.pendingCount).toBe(1);
    expect(summary.pendingAmountMinor).toBe(2070);
  });

  it("同交易列作廢後重新完成（換課程）：舊 ISSUE 刷新為新待確認", () => {
    const existing: ExistingConfirmationState = {
      status: "ISSUE",
      customerAppId: "",
      completedAt: oldDetail.completedAt,
      detail: oldDetail,
    };
    expect(
      planConfirmationGeneration({
        transactionStatus: "COMPLETED",
        customerId: "customer-db-1",
        detail: newDetail,
        existing,
      }),
    ).toEqual({ action: "recreate", reason: "recompleted_after_answer" });
  });

  it("customer_app_id 空但 customer_id 對得上，會員站仍顯示待確認", () => {
    expect(
      isPendingConfirmationVisibleToMember(
        {
          status: "PENDING",
          customerId: "customer-db-1",
          customerAppId: "",
          sourceTransactionStatus: "COMPLETED",
        },
        { bookingCustomerId: "customer-db-1", customerAppId: null },
      ),
    ).toBe(true);
    // 別人的紀錄不顯示；已作廢來源不顯示；已回覆不顯示。
    expect(
      isPendingConfirmationVisibleToMember(
        {
          status: "PENDING",
          customerId: "customer-db-2",
          customerAppId: "",
          sourceTransactionStatus: "COMPLETED",
        },
        { bookingCustomerId: "customer-db-1", customerAppId: null },
      ),
    ).toBe(false);
    expect(
      isPendingConfirmationVisibleToMember(
        {
          status: "PENDING",
          customerId: "customer-db-1",
          customerAppId: "",
          sourceTransactionStatus: "VOIDED",
        },
        { bookingCustomerId: "customer-db-1", customerAppId: null },
      ),
    ).toBe(false);
    expect(
      isPendingConfirmationVisibleToMember(
        {
          status: "ISSUE",
          customerId: "customer-db-1",
          customerAppId: "",
          sourceTransactionStatus: "COMPLETED",
        },
        { bookingCustomerId: "customer-db-1", customerAppId: null },
      ),
    ).toBe(false);
  });

  it("重複 settle / 補產生不重複產生，也不重置已回覆狀態", () => {
    const answered: ExistingConfirmationState = {
      status: "CONFIRMED",
      customerAppId: "cust-1",
      // DB timestamptz 格式（+00:00）與快照 Z 格式同一瞬間。
      completedAt: "2026-12-16T06:00:00+00:00",
      detail: oldDetail,
    };
    expect(
      planConfirmationGeneration({
        transactionStatus: "COMPLETED",
        customerId: "customer-db-1",
        detail: buildDetailSnapshot(tx, null, ""),
        existing: answered,
      }),
    ).toEqual({ action: "existing" });
  });

  it("作廢交易不產生；完全沒有顧客編號才 skip 並回代碼", () => {
    expect(
      planConfirmationGeneration({
        transactionStatus: "VOIDED",
        customerId: "customer-db-1",
        detail: oldDetail,
        existing: null,
      }),
    ).toEqual({ action: "skip", reason: "transaction_not_completed" });
    expect(
      planConfirmationGeneration({
        transactionStatus: "COMPLETED",
        customerId: "  ",
        detail: newDetail,
        existing: null,
      }),
    ).toEqual({ action: "skip", reason: "missing_customer_id" });
    expect(isConfirmationOutcomeFailure("recreated")).toBe(false);
    expect(isConfirmationOutcomeFailure("missing_customer_id")).toBe(true);
  });
});

describe("結帳員工服務消費統計（只算客人已確認）", () => {
  it("依員工筆數/總額只算 CONFIRMED，待確認/有問題/作廢不計", () => {
    const other = row("CONFIRMED", 3000);
    other.detail.beauticianStaffId = "staff-b";
    other.detail.beauticianName = "琪琪";
    const stats = employeeServiceStats([
      row("CONFIRMED", 2500),
      row("CONFIRMED", 1500),
      row("PENDING", 9999),
      row("ISSUE", 8888),
      row("CONFIRMED", 7777, 0, true),
      other,
    ]);
    expect(stats).toEqual([
      expect.objectContaining({
        beauticianName: "宜欣",
        confirmedCount: 2,
        confirmedAmountMinor: 4000,
        confirmedCourseAmountMinor: 4000,
      }),
      expect.objectContaining({
        beauticianName: "琪琪",
        confirmedCount: 1,
        confirmedAmountMinor: 3000,
      }),
    ]);
    expect(employeeServiceStatsTotal(stats)).toEqual(
      expect.objectContaining({
        count: 3,
        amountMinor: 7000,
        courseAmountMinor: 7000,
        totalCount: 3,
        totalAmountMinor: 7000,
        pendingCheckoutCount: 0,
      }),
    );
  });

  it("可縮到單日（台北日期），跨日不算", () => {
    const nextDay = row("CONFIRMED", 5000);
    // 2026-12-16T16:30Z = 台北 2026-12-17 00:30
    nextDay.detail.completedAt = "2026-12-16T16:30:00.000Z";
    expect(taipeiYmdOfInstant(nextDay.detail.completedAt)).toBe("2026-12-17");
    const rows = [row("CONFIRMED", 2500), nextDay];
    expect(employeeServiceStats(rows, "2026-12-16")[0]?.confirmedAmountMinor).toBe(2500);
    expect(employeeServiceStats(rows, "2026-12-17")[0]?.confirmedAmountMinor).toBe(5000);
    expect(employeeServiceStats(rows, "2026-12-18")).toEqual([]);
  });

  it("現有員工自動全部列出，零筆也顯示；分類與未結帳分開算", () => {
    const stats = employeeServiceStats(
      [row("CONFIRMED", 2500)],
      null,
      [
        { staffId: "staff-a", displayName: "宜欣", role: "MANAGER" },
        { staffId: "staff-zero", displayName: "琪琪", role: "STAFF" },
      ],
      [
        {
          staffId: "staff-a",
          category: "PRODUCT",
          amountMinor: 1200,
          completedAt: "2026-12-16T06:00:00.000Z",
        },
        {
          staffId: "staff-zero",
          category: "STORED_VALUE",
          amountMinor: 6600,
          completedAt: "2026-12-16T06:00:00.000Z",
        },
        {
          staffId: "staff-zero",
          category: "PACKAGE",
          amountMinor: 12000,
          completedAt: "2026-12-16T06:00:00.000Z",
        },
      ],
      [
        { staffId: "staff-a", staffName: "宜欣", count: 2 },
        { staffId: "staff-zero", staffName: "琪琪", count: 1 },
      ],
    );
    expect(stats).toHaveLength(2);
    expect(stats.find((entry) => entry.beauticianName === "宜欣")).toEqual(
      expect.objectContaining({
        confirmedCount: 1,
        productCount: 1,
        productAmountMinor: 1200,
        pendingCheckoutCount: 2,
        totalCount: 2,
        totalAmountMinor: 3700,
      }),
    );
    expect(stats.find((entry) => entry.beauticianName === "琪琪")).toEqual(
      expect.objectContaining({
        confirmedCount: 0,
        storedValueAmountMinor: 6600,
        packageAmountMinor: 12000,
        pendingCheckoutCount: 1,
        totalAmountMinor: 18600,
      }),
    );
    expect(employeeServiceStatsTotal(stats)).toEqual(
      expect.objectContaining({
        productAmountMinor: 1200,
        storedValueAmountMinor: 6600,
        packageAmountMinor: 12000,
        pendingCheckoutCount: 3,
        totalAmountMinor: 22300,
      }),
    );
  });

  it("部分產品退款在退款期扣金額，不增加銷售筆數", () => {
    const stats = employeeServiceStats(
      [],
      null,
      [{ staffId: "staff-yi", displayName: "宜欣", role: "MANAGER" }],
      [
        {
          staffId: "staff-yi",
          category: "PRODUCT",
          amountMinor: 50000,
          completedAt: "2026-12-10T02:00:00.000Z",
        },
        {
          staffId: "staff-yi",
          category: "PRODUCT",
          amountMinor: -20000,
          completedAt: "2026-12-12T02:00:00.000Z",
          countDelta: 0,
        },
      ],
    );
    expect(stats[0].productCount).toBe(1);
    expect(stats[0].productAmountMinor).toBe(30000);
    expect(stats[0].totalAmountMinor).toBe(30000);
  });

  it("單日篩選保留零筆員工，分類只算當日，未結帳是目前筆數", () => {
    const stats = employeeServiceStats(
      [],
      "2026-12-17",
      [{ staffId: "staff-zero", displayName: "琪琪", role: "STAFF" }],
      [
        {
          staffId: "staff-zero",
          category: "PRODUCT",
          amountMinor: 1200,
          completedAt: "2026-12-16T06:00:00.000Z",
        },
      ],
      [{ staffId: "staff-zero", staffName: "琪琪", count: 3 }],
    );
    expect(stats).toEqual([
      expect.objectContaining({
        beauticianName: "琪琪",
        productCount: 0,
        pendingCheckoutCount: 3,
        totalAmountMinor: 0,
      }),
    ]);
  });
});

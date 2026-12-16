import { describe, expect, it } from "vitest";
import {
  buildDetailSnapshot,
  isValidYm,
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

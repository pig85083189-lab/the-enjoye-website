// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  canRetryCustomerCareDelivery,
  customerCareDedupeKey,
  dueBirthdayOccurrence,
  dueHoliday,
  isCouponDue,
  isCustomerCarePushOpen,
  isSatisfactionDue,
  renderCustomerCareTemplate,
} from "@/lib/line/automations/customer-care";
import { LINE_AUTOMATION_SEND_OPEN } from "@/lib/line/automations/production-safe-flags";

// Taipei 10:00 = 02:00 UTC.
const taipei = (ymd: string, hm = "10:00") =>
  new Date(`${ymd}T${hm}:00+08:00`);

describe("customer-care env gate (fail-closed)", () => {
  it("is closed by default and only opens for the exact org", () => {
    expect(LINE_AUTOMATION_SEND_OPEN).toBe(false);
    expect(isCustomerCarePushOpen("org-a", {})).toBe(false);
    expect(
      isCustomerCarePushOpen("org-a", {
        BEAUTY_OS_LINE_AUTOMATIONS_PUSH_OPEN: "1",
      }),
    ).toBe(false);
    expect(
      isCustomerCarePushOpen("org-a", {
        BEAUTY_OS_LINE_AUTOMATIONS_PUSH_OPEN: "1",
        BEAUTY_OS_LINE_AUTOMATIONS_PUSH_ORG: "org-b",
      }),
    ).toBe(false);
    expect(
      isCustomerCarePushOpen("org-a", {
        BEAUTY_OS_LINE_AUTOMATIONS_PUSH_OPEN: "true",
        BEAUTY_OS_LINE_AUTOMATIONS_PUSH_ORG: "org-a",
      }),
    ).toBe(false);
    expect(
      isCustomerCarePushOpen("org-a", {
        BEAUTY_OS_LINE_AUTOMATIONS_PUSH_OPEN: "1",
        BEAUTY_OS_LINE_AUTOMATIONS_PUSH_ORG: "org-a",
      }),
    ).toBe(true);
  });
});

describe("birthday due logic", () => {
  it("fires on the birthday at 10:00 Taipei, not before, not next day", () => {
    const birthday = "1990-05-20";
    expect(
      dueBirthdayOccurrence({
        birthdayYmd: birthday,
        timingId: "birthday_morning",
        now: taipei("2027-05-20", "09:59"),
      }),
    ).toBeNull();
    expect(
      dueBirthdayOccurrence({
        birthdayYmd: birthday,
        timingId: "birthday_morning",
        now: taipei("2027-05-20", "10:00"),
      }),
    ).toBe("2027-05-20");
    expect(
      dueBirthdayOccurrence({
        birthdayYmd: birthday,
        timingId: "birthday_morning",
        now: taipei("2027-05-21", "10:00"),
      }),
    ).toBeNull();
  });

  it("supports 3-days-before across the year boundary", () => {
    expect(
      dueBirthdayOccurrence({
        birthdayYmd: "1990-01-01",
        timingId: "days_before_3",
        now: taipei("2026-12-29", "10:30"),
      }),
    ).toBe("2027-01-01");
  });

  it("maps Feb 29 to Feb 28 in non-leap years and rejects missing birthday", () => {
    expect(
      dueBirthdayOccurrence({
        birthdayYmd: "2000-02-29",
        timingId: "birthday_morning",
        now: taipei("2027-02-28", "10:00"),
      }),
    ).toBe("2027-02-28");
    expect(
      dueBirthdayOccurrence({
        birthdayYmd: null,
        timingId: "birthday_morning",
        now: taipei("2027-02-28", "10:00"),
      }),
    ).toBeNull();
  });
});

describe("holiday due logic (date table, fail-closed)", () => {
  const rows = [
    {
      organizationId: null,
      holidayId: "cny",
      occursOn: "2027-02-06",
      label: "春節",
    },
  ];
  it("sends only when a date row exists for today and timing selected", () => {
    expect(
      dueHoliday({
        rows,
        organizationId: "org-a",
        selectedTimingIds: ["cny"],
        now: taipei("2027-02-06", "10:00"),
      }),
    ).toEqual({ holidayId: "cny", occursOn: "2027-02-06", label: "春節" });
    // Missing date row for that year: no send, never a guessed date.
    expect(
      dueHoliday({
        rows,
        organizationId: "org-a",
        selectedTimingIds: ["cny"],
        now: taipei("2028-02-06", "10:00"),
      }),
    ).toBeNull();
    // Holiday not selected by the store: no send.
    expect(
      dueHoliday({
        rows,
        organizationId: "org-a",
        selectedTimingIds: ["christmas"],
        now: taipei("2027-02-06", "10:00"),
      }),
    ).toBeNull();
    // Another store's override row does not leak into this store.
    expect(
      dueHoliday({
        rows: [
          {
            organizationId: "org-other",
            holidayId: "cny",
            occursOn: "2027-02-07",
            label: "春節",
          },
        ],
        organizationId: "org-a",
        selectedTimingIds: ["cny"],
        now: taipei("2027-02-07", "10:00"),
      }),
    ).toBeNull();
  });
});

describe("satisfaction due logic", () => {
  it("fires 2h after completion once, within grace", () => {
    const completedAt = taipei("2027-03-01", "14:00").toISOString();
    expect(
      isSatisfactionDue({
        completedAt,
        timingId: "hours_after_2",
        now: taipei("2027-03-01", "15:59"),
      }),
    ).toBe(false);
    expect(
      isSatisfactionDue({
        completedAt,
        timingId: "hours_after_2",
        now: taipei("2027-03-01", "16:00"),
      }),
    ).toBe(true);
    expect(
      isSatisfactionDue({
        completedAt,
        timingId: "hours_after_2",
        now: taipei("2027-03-02", "16:00"),
      }),
    ).toBe(false);
  });

  it("defers late-night completions to the next morning", () => {
    const completedAt = taipei("2027-03-01", "23:30").toISOString();
    // Fire time 01:30 is quiet hours: wait.
    expect(
      isSatisfactionDue({
        completedAt,
        timingId: "hours_after_2",
        now: taipei("2027-03-02", "01:30"),
      }),
    ).toBe(false);
    expect(
      isSatisfactionDue({
        completedAt,
        timingId: "hours_after_2",
        now: taipei("2027-03-02", "08:00"),
      }),
    ).toBe(true);
  });
});

describe("coupon expiry due logic", () => {
  it("never sends without an expiry date", () => {
    expect(
      isCouponDue({
        expiresOn: null,
        timingId: "days_before_7",
        now: taipei("2027-03-01", "10:00"),
      }),
    ).toBe(false);
    expect(
      isCouponDue({
        expiresOn: "",
        timingId: "days_before_1",
        now: taipei("2027-03-01", "10:00"),
      }),
    ).toBe(false);
  });

  it("fires 7 and 1 days before expiry at 10:00", () => {
    expect(
      isCouponDue({
        expiresOn: "2027-03-08",
        timingId: "days_before_7",
        now: taipei("2027-03-01", "10:00"),
      }),
    ).toBe(true);
    expect(
      isCouponDue({
        expiresOn: "2027-03-08",
        timingId: "days_before_1",
        now: taipei("2027-03-01", "10:00"),
      }),
    ).toBe(false);
    expect(
      isCouponDue({
        expiresOn: "2027-03-08",
        timingId: "days_before_1",
        now: taipei("2027-03-07", "10:00"),
      }),
    ).toBe(true);
  });
});

describe("dedupe keys and template rendering", () => {
  it("separates years, timings and events", () => {
    const base = {
      automationType: "birthday_greeting" as const,
      customerId: "cust-1",
      timingId: "birthday_morning",
    };
    expect(customerCareDedupeKey({ ...base, eventKey: "2027-05-20" })).not.toBe(
      customerCareDedupeKey({ ...base, eventKey: "2028-05-20" }),
    );
    expect(canRetryCustomerCareDelivery("QUEUED")).toBe(true);
    expect(canRetryCustomerCareDelivery("SEND_CLOSED")).toBe(true);
    expect(canRetryCustomerCareDelivery("ACCEPTED")).toBe(false);
    expect(canRetryCustomerCareDelivery("SENDING")).toBe(false);
  });

  it("renders variables, drops missing lines, refuses unknown tokens", () => {
    const ok = renderCustomerCareTemplate({
      automationType: "coupon_expiry",
      template: "{{顧客姓名}}您好\n到期日：{{優惠券到期日}}\n{{店名}}",
      customerName: "小美",
      storeName: "",
      couponExpiresOn: "2027-03-08",
    });
    expect(ok).toEqual({ ok: true, text: "小美您好\n到期日：2027-03-08" });

    const unknown = renderCustomerCareTemplate({
      automationType: "birthday_greeting",
      template: "{{顧客姓名}} {{未知變數}}",
      customerName: "小美",
      storeName: "店",
    });
    expect(unknown).toEqual({ ok: false, reason: "unknown_token" });
  });
});

import { describe, expect, it } from "vitest";
import {
  bookingLineRequestId, buildStaffApprovedMessage, canRetryNotification,
  isApprovalOverdue, isBookingApprovalLinePushOpen, isPendingApproval,
} from "./domain";

describe("booking approval domain", () => {
  it("pending holds slot semantics: PENDING_APPROVAL and legacy member BOOKED", () => {
    expect(isPendingApproval({ status: "PENDING_APPROVAL" })).toBe(true);
    expect(isPendingApproval({ status: "BOOKED", appId: "apt-member-x" })).toBe(true);
    expect(isPendingApproval({ status: "BOOKED", appId: "apt-staff-x" })).toBe(false);
    expect(isPendingApproval({ status: "CONFIRMED", appId: "apt-member-x" })).toBe(false);
  });
  it("push gate fails closed without explicit org allowlist", () => {
    expect(isBookingApprovalLinePushOpen("org-the-enjoye", {})).toBe(false);
    expect(isBookingApprovalLinePushOpen("org-the-enjoye", {
      BEAUTY_OS_BOOKING_APPROVAL_LINE_PUSH_OPEN: "1",
      BEAUTY_OS_BOOKING_APPROVAL_LINE_PUSH_ORG: "org-other",
    })).toBe(false);
    expect(isBookingApprovalLinePushOpen("org-the-enjoye", {
      BEAUTY_OS_BOOKING_APPROVAL_LINE_PUSH_OPEN: "1",
      BEAUTY_OS_BOOKING_APPROVAL_LINE_PUSH_ORG: "org-the-enjoye",
    })).toBe(true);
  });
  it("overdue, idempotent request id, retry, message", () => {
    expect(isApprovalOverdue("2026-12-14T00:00:00Z", new Date("2026-12-14T00:31:00Z"), 30)).toBe(true);
    expect(isApprovalOverdue("2026-12-14T00:00:00Z", new Date("2026-12-14T00:10:00Z"), 30)).toBe(false);
    expect(bookingLineRequestId("a1", "STAFF_APPROVED", "staff-1"))
      .toBe(bookingLineRequestId("a1", "STAFF_APPROVED", "staff-1"));
    expect(canRetryNotification("FAILED")).toBe(true);
    expect(canRetryNotification("ACCEPTED")).toBe(false);
    const msg = buildStaffApprovedMessage({
      customerName: "王小明", serviceName: "臉部課程",
      startsAt: "2026-12-15T02:00:00Z", endsAt: "2026-12-15T03:00:00Z",
      appUrl: "https://example.test",
    });
    expect(msg).toContain("王小明");
    expect(msg).toContain("https://example.test/staff/calendar");
  });
});

import { describe, expect, it } from "vitest";
import {
  BOOKING_APPROVAL_LIST_OR_FILTER, bookingLineRequestId,
  buildStaffApprovedMessage, canRetryNotification, isApprovalOverdue,
  isBookingApprovalLinePushOpen, isPendingApproval,
} from "./domain";
import {
  appointmentDisplayLabel, isAwaitingApproval, normalizeAppointmentStatus,
} from "@/lib/appointments/domain";

describe("booking approval domain", () => {
  it("pending = BOOKED + approval PENDING (no PENDING_APPROVAL enum)", () => {
    expect(isPendingApproval({
      status: "BOOKED", appId: "apt-member-x", approvalStatus: "PENDING",
    })).toBe(true);
    // Approved keeps BOOKED; rejected is CANCELLED. Neither is pending.
    expect(isPendingApproval({
      status: "BOOKED", appId: "apt-member-x", approvalStatus: "APPROVED",
    })).toBe(false);
    expect(isPendingApproval({
      status: "CANCELLED", appId: "apt-member-x", approvalStatus: "REJECTED",
    })).toBe(false);
    // Pre-SQL / staff bookings carry no approval state: not pending.
    expect(isPendingApproval({ status: "BOOKED", appId: "apt-member-x" })).toBe(false);
    expect(isPendingApproval({
      status: "BOOKED", appId: "apt-staff-x", approvalStatus: "PENDING",
    })).toBe(false);
    // Legacy in-memory string: display compatibility only, never queried.
    expect(isPendingApproval({ status: "PENDING_APPROVAL" })).toBe(true);
    expect(normalizeAppointmentStatus("PENDING_APPROVAL")).toBe("BOOKED");
  });
  it("list query never filters on the nonexistent status enum value", () => {
    expect(BOOKING_APPROVAL_LIST_OR_FILTER).not.toContain("PENDING_APPROVAL");
    expect(BOOKING_APPROVAL_LIST_OR_FILTER).toContain("status.eq.BOOKED");
    expect(BOOKING_APPROVAL_LIST_OR_FILTER).toContain("approval_status.eq.PENDING");
  });
  it("calendar display: BOOKED+PENDING reads as awaiting approval", () => {
    expect(isAwaitingApproval("BOOKED", "PENDING")).toBe(true);
    expect(appointmentDisplayLabel("BOOKED", "PENDING")).toBe("待審核");
    expect(appointmentDisplayLabel("BOOKED", "APPROVED")).toBe("已預約");
    expect(appointmentDisplayLabel("BOOKED", null)).toBe("已預約");
    expect(appointmentDisplayLabel("CANCELLED", "REJECTED")).toBe("已取消");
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

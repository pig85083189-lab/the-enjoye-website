import { describe, expect, it } from "vitest";
import {
  APPOINTMENT_STAFF_LEAVE_CONFLICT_MESSAGE,
  assertNoApprovedStaffLeaveConflict,
  isInsideStaffOvertime,
  staffLeaveOverlapsRange,
} from "./appointment-write-leave-guard";

describe("appointment write leave guard", () => {
  it("detects overlapping approved leave", () => {
    expect(
      staffLeaveOverlapsRange(
        {
          starts_at: "2026-11-13T02:00:00.000Z",
          ends_at: "2026-11-13T06:00:00.000Z",
        },
        "2026-11-13T04:00:00.000Z",
        "2026-11-13T05:00:00.000Z",
      ),
    ).toBe(true);
    expect(
      staffLeaveOverlapsRange(
        {
          starts_at: "2026-11-13T02:00:00.000Z",
          ends_at: "2026-11-13T03:00:00.000Z",
        },
        "2026-11-13T04:00:00.000Z",
        "2026-11-13T05:00:00.000Z",
      ),
    ).toBe(false);
  });

  it("blocks create when the selected staff has approved leave", () => {
    expect(() =>
      assertNoApprovedStaffLeaveConflict({
        staffId: "staff-1",
        startAt: "2026-11-13T04:00:00.000Z",
        endAt: "2026-11-13T05:00:00.000Z",
        leaveRows: [
          {
            staff_id: "staff-1",
            starts_at: "2026-11-13T00:00:00.000Z",
            ends_at: "2026-11-13T08:00:00.000Z",
          },
        ],
      }),
    ).toThrow(APPOINTMENT_STAFF_LEAVE_CONFLICT_MESSAGE);
  });

  it("lets an appointment fully inside opened overtime pass full-day leave", () => {
    const leaveRows = [
      {
        staff_id: "staff-1",
        starts_at: "2026-11-13T00:00:00.000Z",
        ends_at: "2026-11-14T00:00:00.000Z",
      },
    ];
    const overtimeRows = [
      {
        staff_id: "staff-1",
        starts_at: "2026-11-13T10:00:00.000Z",
        ends_at: "2026-11-13T12:00:00.000Z",
      },
    ];
    expect(
      isInsideStaffOvertime({
        staffId: "staff-1",
        startAt: "2026-11-13T11:00:00.000Z",
        endAt: "2026-11-13T12:00:00.000Z",
        overtimeRows,
      }),
    ).toBe(true);
    expect(() =>
      assertNoApprovedStaffLeaveConflict({
        staffId: "staff-1",
        startAt: "2026-11-13T11:00:00.000Z",
        endAt: "2026-11-13T12:00:00.000Z",
        leaveRows,
        overtimeRows,
      }),
    ).not.toThrow();
    // Partially outside the opened window: leave still blocks.
    expect(() =>
      assertNoApprovedStaffLeaveConflict({
        staffId: "staff-1",
        startAt: "2026-11-13T11:30:00.000Z",
        endAt: "2026-11-13T12:30:00.000Z",
        leaveRows,
        overtimeRows,
      }),
    ).toThrow(APPOINTMENT_STAFF_LEAVE_CONFLICT_MESSAGE);
    // Another staff member's overtime does not open this staff member.
    expect(() =>
      assertNoApprovedStaffLeaveConflict({
        staffId: "staff-2",
        startAt: "2026-11-13T11:00:00.000Z",
        endAt: "2026-11-13T12:00:00.000Z",
        leaveRows: [{ ...leaveRows[0], staff_id: "staff-2" }],
        overtimeRows,
      }),
    ).toThrow(APPOINTMENT_STAFF_LEAVE_CONFLICT_MESSAGE);
  });
});

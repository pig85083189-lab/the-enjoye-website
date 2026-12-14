import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import {
  BOOKING_CLOSE_TIME,
  BOOKING_LAST_START_TIME,
  BOOKING_OPEN_TIME,
  noOvertimeBlockedBy,
  noOvertimeCutoff,
} from "@/lib/staff-schedule/booking-rules";
import {
  isMissingTableError,
  loadBookingDayState,
  loadNoOvertimeMarkers,
} from "@/lib/staff-schedule/booking-day-context";
import { normalizeOvertimeSticker } from "@/lib/staff-schedule/overtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const headers = { "Cache-Control": "no-store" };

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers });
}

function taipeiToday(): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function validFutureDate(date: string): boolean {
  if (!DATE.test(date)) return false;
  const ms = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return false;
  const today = Date.parse(taipeiToday() + "T00:00:00Z");
  return ms >= today && ms <= today + 180 * 86400000;
}

async function context(locationId: string) {
  const auth = await getAuthenticatedStaffMembership();
  if (auth.status !== "ok") return { error: fail(401, "UNAUTHORIZED") };
  if (!locationId || !auth.membership.locationIds.includes(locationId)) {
    return { error: fail(403, "LOCATION_NOT_AUTHORIZED") };
  }
  const admin = createServiceRoleClient();
  if (!admin) return { error: fail(503, "DATABASE_UNAVAILABLE") };
  return { admin, member: auth.membership };
}

/**
 * GET ?locationId&from&to[&staffId]
 * No-overtime markers （不加班） for the range. Working days are open
 * 10:00–20:30 by default, so only markers are listed. Single-day reads
 * also return that staff member's shift / leave / breaks / existing
 * appointment times (no customer data) so the create-appointment form can
 * validate the same rules the submit path enforces.
 * Before the Booking SQL runs, `ready:false` with an empty list: marking
 * is blocked, default-open booking still applies.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const locationId = params.get("locationId") ?? "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const staffId = params.get("staffId") ?? "";
  if (!DATE.test(from) || !DATE.test(to) || from > to) return fail(400, "INVALID_DATE_RANGE");
  const span = Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z");
  if (!Number.isFinite(span) || span > 93 * 86400000) return fail(400, "INVALID_DATE_RANGE");
  if (staffId && !/^[\w-]{1,128}$/.test(staffId)) return fail(400, "INVALID_STAFF");

  const ctx = await context(locationId);
  if (ctx.error) return ctx.error;
  const { admin, member } = ctx;

  let markers;
  try {
    markers = await loadNoOvertimeMarkers(
      admin!, member!.organizationId, locationId, from, to, staffId || undefined,
    );
  } catch {
    return fail(503, "NO_OVERTIME_READ_FAILED");
  }

  const membershipIds = [...new Set(markers.markers.map((row) => row.staffMembershipId))];
  let names = new Map<string, string>();
  if (membershipIds.length) {
    const people = await admin!
      .from("staff_auth_memberships")
      .select("id,display_name")
      .eq("organization_id", member!.organizationId)
      .in("id", membershipIds);
    if (!people.error) {
      names = new Map((people.data ?? []).map((p) => [p.id, p.display_name || "未設定姓名"]));
    }
  }
  const noOvertime = markers.markers.map((row) => ({
    ...row,
    staffDisplayName: names.get(row.staffMembershipId) ?? "",
  }));

  let day: Record<string, unknown> | null = null;
  if (from === to) {
    try {
      const state = await loadBookingDayState(admin!, {
        organizationId: member!.organizationId,
        locationId,
        staffId: staffId || member!.userId,
        date: from,
      });
      day = {
        working: state.working,
        onLeave: state.onLeave,
        // Day off / leave: whole day unbookable, no marker option.
        isWorkingDay: Boolean(state.working?.isWorking) && !state.onLeave,
        cutoffTime: state.marker?.cutoffTime ?? noOvertimeCutoff(state.working?.endTime),
        marker: state.marker,
        breaks: state.context.breaks ?? [],
        existing: state.context.existing ?? [],
      };
    } catch {
      return fail(503, "BOOKING_DAY_READ_FAILED");
    }
  }

  return NextResponse.json(
    {
      status: markers.ready ? "ready" : "no_overtime_not_ready",
      ready: markers.ready,
      noOvertime,
      // Legacy field name kept empty so stale clients show no open windows.
      overtime: [],
      rules: {
        openTime: BOOKING_OPEN_TIME,
        lastStartTime: BOOKING_LAST_START_TIME,
        closeTime: BOOKING_CLOSE_TIME,
      },
      day,
      working: day?.working ?? null,
      onLeave: day?.onLeave ?? false,
      viewer: { role: member!.role, staffId: member!.userId },
    },
    { headers },
  );
}

/**
 * POST { locationId, action: "mark", date, sticker }
 * POST { locationId, action: "unmark", id }
 * Staff only mark/unmark their own days, via RPCs so the day-off check and
 * the evening-appointment block are atomic with the write. The old
 * "create overtime window" action is rejected: leave days cannot be opened.
 */
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return fail(403, "ORIGIN_REQUIRED");
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return fail(403, "INVALID_ORIGIN");
  }
  if (
    url.host !== host ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
  ) {
    return fail(403, "CROSS_ORIGIN_FORBIDDEN");
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return fail(415, "JSON_REQUIRED");
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "INVALID_JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "INVALID_BODY");
  const input = body as Record<string, unknown>;
  if (typeof input.locationId !== "string") return fail(400, "INVALID_BODY");

  const ctx = await context(input.locationId);
  if (ctx.error) return ctx.error;
  const { admin, member } = ctx;

  if (input.action === "create" || input.action === "cancel") {
    // Old overtime-open flow is gone. Never open a window, never pretend.
    return fail(410, "OVERTIME_DEPRECATED");
  }

  if (input.action === "unmark") {
    if (typeof input.id !== "string" || !/^[\w-]{1,128}$/.test(input.id)) {
      return fail(400, "INVALID_ID");
    }
    const { data, error } = await admin!.rpc("staff_no_overtime_cancel_v1", {
      p_membership_id: member!.id,
      p_location_id: input.locationId,
      p_marker_id: input.id,
    });
    if (error) {
      if (isMissingTableError(error)) return fail(503, "NO_OVERTIME_NOT_READY");
      const known = ["NO_OVERTIME_NOT_FOUND"].find((code) => (error.message ?? "").includes(code));
      console.error("[staff-no-overtime] unmark failed", error.code);
      return fail(known ? 404 : 503, known ?? "NO_OVERTIME_CANCEL_FAILED");
    }
    return NextResponse.json({ ok: true, unmarked: data }, { headers });
  }

  if (input.action !== "mark") return fail(400, "INVALID_ACTION");
  const { date } = input;
  if (typeof date !== "string" || !validFutureDate(date)) {
    return fail(400, "INVALID_DATE");
  }

  // Pre-checks for a plain message; the RPC re-checks atomically.
  let state;
  try {
    state = await loadBookingDayState(admin!, {
      organizationId: member!.organizationId,
      locationId: input.locationId,
      staffId: member!.userId,
      date,
    });
  } catch {
    return fail(503, "BOOKING_DAY_READ_FAILED");
  }
  if (!state.noOvertimeReady) return fail(503, "NO_OVERTIME_NOT_READY");
  if (!state.working?.isWorking || state.onLeave) return fail(409, "NO_OVERTIME_DAY_OFF");
  if (state.marker) return fail(409, "NO_OVERTIME_ALREADY_MARKED");
  const cutoffTime = noOvertimeCutoff(state.working.endTime);
  const blocked = noOvertimeBlockedBy(date, cutoffTime, state.context.existing ?? []);
  if (blocked.length > 0) return fail(409, "NO_OVERTIME_HAS_APPOINTMENT");

  const sticker = normalizeOvertimeSticker(input.sticker);
  const { data, error } = await admin!.rpc("staff_no_overtime_create_v1", {
    p_membership_id: member!.id,
    p_location_id: input.locationId,
    p_date: date,
    p_sticker: sticker,
  });
  if (error) {
    if (isMissingTableError(error)) return fail(503, "NO_OVERTIME_NOT_READY");
    const message = error.message ?? "";
    const known = [
      "NO_OVERTIME_HAS_APPOINTMENT",
      "NO_OVERTIME_DAY_OFF",
      "NO_OVERTIME_ALREADY_MARKED",
      "DATE_OUT_OF_RANGE",
      "STAFF_SCHEDULE_NOT_FOUND",
    ].find((code) => message.includes(code));
    console.error("[staff-no-overtime] mark failed", error.code);
    return fail(
      known === "NO_OVERTIME_HAS_APPOINTMENT" || known === "NO_OVERTIME_DAY_OFF" || known === "NO_OVERTIME_ALREADY_MARKED"
        ? 409
        : 503,
      known ?? "NO_OVERTIME_SAVE_FAILED",
    );
  }
  return NextResponse.json(
    { ok: true, marked: data, date, cutoffTime, sticker },
    { headers },
  );
}

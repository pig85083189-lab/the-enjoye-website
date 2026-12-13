import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import {
  defaultOvertimeWindow,
  normalizeOvertimeSticker,
  validateOvertimeWindow,
} from "@/lib/staff-schedule/overtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MANAGEMENT_ROLES = new Set(["OWNER", "MANAGER", "ADMIN"]);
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

function clockInTaipei(value: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Taipei",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

function dateInTaipei(value: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

/** Table/RPC not created yet (SQL not run): fail closed, never pretend open. */
function isNotReady(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    /booking_staff_overtime|staff_overtime_/i.test(error.message ?? "") &&
      /does not exist|not find|schema cache/i.test(error.message ?? "")
  );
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
 * - staffId given: that staff member's opened windows in this location
 *   (used by the staff create-appointment form; schedules are store-visible).
 * - no staffId: managers see everyone in the location, others only their own.
 * Also returns the viewer's shift end for `from` when from === to, so the
 * form can default to "shift end + 2 hours".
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

  const buildQuery = (withSticker: boolean) => {
    let q = admin!
      .from("booking_staff_overtime_slots")
      .select(withSticker
        ? "id,staff_id,staff_membership_id,work_date,starts_at,ends_at,status,sticker"
        : "id,staff_id,staff_membership_id,work_date,starts_at,ends_at,status")
    .eq("organization_id", member!.organizationId)
    .eq("location_id", locationId)
    .eq("status", "active")
    .gte("work_date", from)
    .lte("work_date", to)
      .order("starts_at", { ascending: true })
      .limit(501);
    if (staffId) q = q.eq("staff_id", staffId);
    else if (!MANAGEMENT_ROLES.has(member!.role)) q = q.eq("staff_id", member!.userId);
    return q;
  };
  let { data, error } = await buildQuery(true);
  // Sticker SQL not run yet: fall back to default sticker, never block reading.
  if (error && (error.code === "42703" || error.code === "PGRST204" || /sticker/i.test(error.message ?? ""))) {
    ({ data, error } = await buildQuery(false));
  }
  if (error) {
    if (isNotReady(error)) return fail(503, "OVERTIME_NOT_READY");
    console.error("[staff-overtime] read failed", error.code);
    return fail(503, "OVERTIME_READ_FAILED");
  }
  if ((data?.length ?? 0) > 500) return fail(503, "OVERTIME_RESULT_LIMIT");
  type OvertimeRow = { id: string; staff_id: string; staff_membership_id: string; work_date: string; starts_at: string; ends_at: string; sticker?: unknown };
  const rows = (data ?? []) as unknown as OvertimeRow[];

  const membershipIds = [...new Set(rows.map((row) => row.staff_membership_id).filter(Boolean))];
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

  const overtime = rows.map((row) => ({
    id: row.id,
    staffId: row.staff_id,
    staffDisplayName: names.get(row.staff_membership_id) ?? "",
    date: typeof row.work_date === "string" ? row.work_date.slice(0, 10) : dateInTaipei(row.starts_at),
    start: clockInTaipei(row.starts_at),
    end: clockInTaipei(row.ends_at),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    sticker: normalizeOvertimeSticker(row.sticker),
  }));

  // Shift end for a single-day read, for the create form's default window.
  let working: { isWorking: boolean; startTime: string; endTime: string } | null = null;
  let onLeave = false;
  if (from === to) {
    const targetStaffId = staffId || member!.userId;
    const dayOfWeek = new Date(from + "T00:00:00Z").getUTCDay();
    const shift = await admin!
      .from("booking_staff_working_hours")
      .select("start_time,end_time,is_working")
      .eq("organization_id", member!.organizationId)
      .eq("location_id", locationId)
      .eq("staff_id", targetStaffId)
      .eq("day_of_week", dayOfWeek)
      .limit(2);
    if (!shift.error && shift.data?.length === 1) {
      working = {
        isWorking: Boolean(shift.data[0].is_working),
        startTime: String(shift.data[0].start_time ?? "").slice(0, 5),
        endTime: String(shift.data[0].end_time ?? "").slice(0, 5),
      };
    }
    const dayStart = from + "T00:00:00+08:00";
    const dayEnd = new Date(Date.parse(dayStart) + 86400000).toISOString();
    const leave = await admin!
      .from("staff_leave_requests")
      .select("id")
      .eq("organization_id", member!.organizationId)
      .eq("location_id", locationId)
      .eq("staff_membership_id", member!.id)
      .in("status", ["approved", "pending"])
      .lt("starts_at", dayEnd)
      .gt("ends_at", new Date(dayStart).toISOString())
      .limit(2);
    onLeave = !leave.error && (leave.data?.length ?? 0) > 0;
  }

  const defaultWindow = defaultOvertimeWindow(
    working?.isWorking && !onLeave ? working.endTime : null,
  );

  return NextResponse.json(
    {
      status: "ready",
      overtime,
      working,
      onLeave,
      defaultWindow,
      viewer: { role: member!.role, staffId: member!.userId },
    },
    { headers },
  );
}

/**
 * POST { locationId, action: "create", date, start, end }
 * POST { locationId, action: "cancel", id }
 * Staff only ever open/cancel their own overtime. Creation and cancellation
 * go through RPCs so overlap / appointment checks are atomic with the write.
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

  if (input.action === "cancel") {
    if (typeof input.id !== "string" || !/^[\w-]{1,128}$/.test(input.id)) {
      return fail(400, "INVALID_ID");
    }
    const { data, error } = await admin!.rpc("staff_overtime_cancel_v1", {
      p_membership_id: member!.id,
      p_location_id: input.locationId,
      p_overtime_id: input.id,
    });
    if (error) {
      if (isNotReady(error)) return fail(503, "OVERTIME_NOT_READY");
      const message = error.message ?? "";
      const known = ["OVERTIME_HAS_APPOINTMENT", "OVERTIME_NOT_FOUND"].find((code) =>
        message.includes(code),
      );
      console.error("[staff-overtime] cancel failed", error.code);
      return fail(known === "OVERTIME_HAS_APPOINTMENT" ? 409 : known ? 404 : 503, known ?? "OVERTIME_CANCEL_FAILED");
    }
    return NextResponse.json({ ok: true, cancelled: data }, { headers });
  }

  if (input.action !== "create") return fail(400, "INVALID_ACTION");
  const { date, start, end } = input;
  if (
    typeof date !== "string" ||
    typeof start !== "string" ||
    typeof end !== "string" ||
    !validFutureDate(date) ||
    !CLOCK.test(start) ||
    !CLOCK.test(end)
  ) {
    return fail(400, "INVALID_OVERTIME_DETAILS");
  }
  // Opening a window that already ended helps nobody; block it plainly.
  if (Date.parse(`${date}T${end}:00+08:00`) <= Date.now()) {
    return fail(400, "OVERTIME_IN_PAST");
  }

  // Working-day rule: overtime starts at/after shift end, unless the day is
  // a day off or a full-day leave day (then any window may be opened).
  const dayOfWeek = new Date(date + "T00:00:00Z").getUTCDay();
  const [shift, leave, existing] = await Promise.all([
    admin!
      .from("booking_staff_working_hours")
      .select("end_time,is_working")
      .eq("organization_id", member!.organizationId)
      .eq("location_id", input.locationId)
      .eq("staff_id", member!.userId)
      .eq("day_of_week", dayOfWeek)
      .limit(2),
    admin!
      .from("staff_leave_requests")
      .select("id")
      .eq("organization_id", member!.organizationId)
      .eq("location_id", input.locationId)
      .eq("staff_membership_id", member!.id)
      .in("status", ["approved", "pending"])
      .lt("starts_at", new Date(Date.parse(date + "T00:00:00+08:00") + 86400000).toISOString())
      .gt("ends_at", new Date(date + "T00:00:00+08:00").toISOString())
      .limit(2),
    admin!
      .from("booking_staff_overtime_slots")
      .select("starts_at,ends_at")
      .eq("organization_id", member!.organizationId)
      .eq("location_id", input.locationId)
      .eq("staff_id", member!.userId)
      .eq("status", "active")
      .eq("work_date", date)
      .limit(21),
  ]);
  if (existing.error) {
    if (isNotReady(existing.error)) return fail(503, "OVERTIME_NOT_READY");
    return fail(503, "OVERTIME_READ_FAILED");
  }
  const workingEndTime =
    !shift.error && shift.data?.length === 1 && shift.data[0].is_working &&
    !(leave.data?.length)
      ? String(shift.data[0].end_time ?? "").slice(0, 5)
      : null;
  const invalid = validateOvertimeWindow({
    date,
    start,
    end,
    workingEndTime,
    existing: (existing.data ?? []).map((row) => ({
      start: clockInTaipei(row.starts_at),
      end: clockInTaipei(row.ends_at),
    })),
  });
  if (invalid) return fail(invalid === "OVERLAP_EXISTING" ? 409 : 400, invalid);

  const { data, error } = await admin!.rpc("staff_overtime_create_v1", {
    p_membership_id: member!.id,
    p_location_id: input.locationId,
    p_date: date,
    p_start: start,
    p_end: end,
  });
  if (error) {
    if (isNotReady(error)) return fail(503, "OVERTIME_NOT_READY");
    const message = error.message ?? "";
    const known = [
      "OVERTIME_OVERLAP",
      "OVERTIME_BREAK_CONFLICT",
      "INVALID_OVERTIME_DETAILS",
      "DATE_OUT_OF_RANGE",
      "STAFF_SCHEDULE_NOT_FOUND",
    ].find((code) => message.includes(code));
    console.error("[staff-overtime] create failed", error.code);
    return fail(known === "OVERTIME_OVERLAP" || known === "OVERTIME_BREAK_CONFLICT" ? 409 : 503, known ?? "OVERTIME_SAVE_FAILED");
  }
  const sticker = normalizeOvertimeSticker(input.sticker);
  let stickerSaved = false;
  let stickerError: string | null = null;
  if (typeof data === "string" && data) {
    const update = await admin!
      .from("booking_staff_overtime_slots")
      .update({ sticker })
      .eq("id", data)
      .eq("staff_membership_id", member!.id)
      .select("id,sticker")
      .maybeSingle();
    stickerSaved = !update.error && update.data?.sticker === sticker;
    if (!stickerSaved) {
      const code = update.error?.code ?? "";
      stickerError =
        code === "42703" || code === "PGRST204"
          ? "STICKER_COLUMN_MISSING"
          : code === "23514"
            ? "STICKER_VALUE_NOT_ALLOWED"
            : code || "STICKER_UPDATE_FAILED";
      console.error("[staff-overtime] sticker update failed", stickerError, sticker);
    }
  } else {
    stickerError = "STICKER_UPDATE_FAILED";
  }
  return NextResponse.json({ ok: true, saved: data, sticker, stickerSaved, stickerError }, { headers });
}

import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { runAppointmentReminders } from "@/lib/line/automations/appointment-reminder-confirm-server";
import { APPOINTMENT_REMINDER_PUSH_ORG_ENV } from "@/lib/line/automations/appointment-reminder-confirm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET ?? "";
  const actual = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return NextResponse.json({ ok: false }, { status: 401, headers });
  }
  const organizationId = (process.env[APPOINTMENT_REMINDER_PUSH_ORG_ENV] ?? "").trim();
  if (!organizationId) {
    // Preview mode: no org configured for reminder push, nothing is sent.
    return NextResponse.json({ ok: true, status: "disabled", attempted: 0 }, { headers });
  }
  // Every minute: due day-before / 3-hours-before reminders with
  // 方便前來／不方便需改期 confirm buttons. Fail-closed gates inside.
  const result = await runAppointmentReminders(organizationId);
  return NextResponse.json(result, { status: result.ok ? 200 : 503, headers });
}

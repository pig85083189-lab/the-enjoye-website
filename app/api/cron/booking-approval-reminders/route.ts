import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { notifyManagersNewPending, runOverdueReminders } from "@/lib/booking-approval/server";
import { BOOKING_APPROVAL_PUSH_ORG_ENV } from "@/lib/booking-approval/domain";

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
  const organizationId = (process.env[BOOKING_APPROVAL_PUSH_ORG_ENV] ?? "").trim();
  if (!organizationId) {
    return NextResponse.json({ ok: true, status: "disabled", reminded: 0 }, { headers });
  }
  // Every minute: push managers buttons for new pending bookings, then
  // overdue reminders. Both are outbox-idempotent and fail-closed.
  const fresh = await notifyManagersNewPending(organizationId);
  const result = await runOverdueReminders(organizationId);
  return NextResponse.json(
    { ok: fresh.ok && result.ok, fresh, overdue: result },
    { status: fresh.ok && result.ok ? 200 : 503, headers });
}

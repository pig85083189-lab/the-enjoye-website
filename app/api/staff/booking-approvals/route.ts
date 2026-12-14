import { NextRequest, NextResponse } from "next/server";
import {
  acknowledgeBooking, decideBookingApproval, listBookingApprovals,
  requireApprovalActor, retryBookingLinePush, startStaffLineBind,
} from "@/lib/booking-approval/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET() {
  const auth = await requireApprovalActor(["OWNER", "MANAGER"]);
  if (!auth.ok) return reply(auth.status, { ok: false, message: auth.message });
  const result = await listBookingApprovals(auth.actor);
  return result.ok
    ? reply(200, { ok: true, ...result.data })
    : reply(result.status, { ok: false, message: result.message });
}

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return reply(403, { ok: false, message: "來源不符" });
  }
  let raw: unknown;
  try { raw = await request.json(); } catch { return reply(400, { ok: false, message: "格式錯誤" }); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return reply(400, { ok: false, message: "格式錯誤" });
  }
  const body = raw as Record<string, unknown>;
  const action = String(body.action ?? "");
  // Employee acknowledgement: any active staff, server checks it is their booking.
  const auth = await requireApprovalActor(
    action === "ack" ? ["OWNER", "MANAGER", "STAFF", "RECEPTIONIST"] : ["OWNER", "MANAGER"],
  );
  if (!auth.ok) return reply(auth.status, { ok: false, message: auth.message });

  if (action === "approve" || action === "reject") {
    const id = String(body.appointmentId ?? "");
    if (!UUID.test(id)) return reply(400, { ok: false, message: "預約識別錯誤" });
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) || null : null;
    const result = await decideBookingApproval(
      auth.actor, id, action === "approve" ? "APPROVED" : "REJECTED", reason);
    return reply(result.ok ? 200 : result.status, { ...result });
  }
  if (action === "retry_push") {
    const id = String(body.notificationId ?? "");
    if (!UUID.test(id)) return reply(400, { ok: false, message: "推播識別錯誤" });
    const result = await retryBookingLinePush(auth.actor, id);
    return reply(result.status, { ...result });
  }
  if (action === "ack") {
    const id = String(body.appointmentId ?? "");
    if (!UUID.test(id)) return reply(400, { ok: false, message: "預約識別錯誤" });
    const result = await acknowledgeBooking(auth.actor, id);
    return reply(result.ok ? 200 : result.status, { ...result });
  }
  if (action === "start_staff_bind") {
    const staffId = String(body.staffId ?? "").trim();
    if (!staffId || staffId.length > 128) return reply(400, { ok: false, message: "員工識別錯誤" });
    const result = await startStaffLineBind(auth.actor, staffId);
    return reply(result.ok ? 200 : result.status, { ...result });
  }
  return reply(400, { ok: false, message: "未知操作" });
}

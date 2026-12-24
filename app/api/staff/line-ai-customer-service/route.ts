import { NextRequest, NextResponse } from "next/server";
import { requireApprovalActor } from "@/lib/booking-approval/server";
import {
  loadLineAiDashboard,
  saveLineAiSettings,
} from "@/lib/line/ai-customer-service/server";
import { normalizeLineAiSettings } from "@/lib/line/ai-customer-service/domain";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers });

export async function GET() {
  const auth = await requireApprovalActor(["OWNER", "MANAGER"]);
  if (!auth.ok) return reply(auth.status, { ok: false, message: auth.message });
  const dashboard = await loadLineAiDashboard(auth.actor.organizationId);
  return reply(200, { ok: true, ...dashboard });
}

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return reply(403, { ok: false, message: "來源不符" });
  }
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return reply(400, { ok: false, message: "格式錯誤" });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return reply(400, { ok: false, message: "格式錯誤" });
  }
  const body = raw as Record<string, unknown>;
  if (body.action !== "save_settings") {
    return reply(400, { ok: false, message: "未知操作" });
  }
  const auth = await requireApprovalActor(["OWNER", "MANAGER"]);
  if (!auth.ok) return reply(auth.status, { ok: false, message: auth.message });

  const settingsRaw =
    body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)
      ? (body.settings as Record<string, unknown>)
      : {};
  const settings = normalizeLineAiSettings({
    enabled: settingsRaw.enabled === true,
    serviceStartTime: String(settingsRaw.serviceStartTime ?? ""),
    serviceEndTime: String(settingsRaw.serviceEndTime ?? ""),
    answerCourses: settingsRaw.answerCourses !== false,
    answerStoreInfo: settingsRaw.answerStoreInfo !== false,
    answerAvailability: settingsRaw.answerAvailability !== false,
    handoffOnBooking: settingsRaw.handoffOnBooking !== false,
    storeAddress: String(settingsRaw.storeAddress ?? ""),
    storeHoursText: String(settingsRaw.storeHoursText ?? ""),
    storePhone: String(settingsRaw.storePhone ?? ""),
    toneExamples: String(settingsRaw.toneExamples ?? ""),
    extraHandoffKeywords: String(settingsRaw.extraHandoffKeywords ?? ""),
  });
  if (settings.enabled && settings.serviceStartTime === settings.serviceEndTime) {
    return reply(400, {
      ok: false,
      message: "服務開始與結束時間不能相同，請調整後再儲存",
    });
  }
  const result = await saveLineAiSettings({
    organizationId: auth.actor.organizationId,
    staffId: auth.actor.staffId,
    settings,
  });
  return result.ok
    ? reply(200, { ok: true, message: "已儲存", settings: result.settings })
    : reply(result.status, { ok: false, message: result.message });
}

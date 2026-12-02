import { NextRequest, NextResponse } from "next/server";
import { notificationStatuses } from "@/lib/live-consultation/notification-status";
import { staffConsultationContext } from "@/lib/live-consultation/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const error = (status: number, code: string) => NextResponse.json({ error: code }, { status, headers });

function parseDate(value: string | null) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const date = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== value) return NaN;
  return date - 8 * 3600000;
}

export async function GET(req: NextRequest) {
  const ctx = await staffConsultationContext();
  if (!ctx?.manager) return error(403, "FORBIDDEN");
  const params = req.nextUrl.searchParams;
  const start = parseDate(params.get("start"));
  const end = parseDate(params.get("end"));
  const status = params.get("status") || null;
  const search = params.get("q")?.trim() || null;
  const page = Number(params.get("page") || "0");
  const id = params.get("id") || null;
  if (Number.isNaN(start) || Number.isNaN(end) || (start !== null && end !== null && start > end) ||
      (status && !Object.hasOwn(notificationStatuses, status)) || (search && search.length > 100) ||
      !Number.isInteger(page) || page < 0 || page > 5000 || (id && !uuid.test(id))) {
    return error(400, "INVALID_FILTER");
  }
  const result = await ctx.db.rpc("live_consultation_line_history", {
    p_start: start === null ? null : new Date(start).toISOString(),
    p_end: end === null ? null : new Date(end + 86400000).toISOString(),
    p_status: status,
    p_search: search,
    p_offset: id ? 0 : page * 25,
    p_id: id,
  });
  if (result.error) return error(503, "HISTORY_UNAVAILABLE");
  const rows = result.data ?? [];
  if (id && !rows.length) return error(404, "NOT_FOUND");
  return NextResponse.json({ rows: rows.slice(0, 25), hasMore: rows.length > 25 }, { headers });
}

export async function POST(req: NextRequest) {
  if (req.headers.get("origin") !== req.nextUrl.origin) return error(403, "FORBIDDEN");
  const ctx = await staffConsultationContext();
  if (!ctx?.manager) return error(403, "FORBIDDEN");
  const id = req.nextUrl.searchParams.get("id");
  if (!id || !uuid.test(id)) return error(400, "INVALID_ID");
  const result = await ctx.db.rpc("live_consultation_line_requeue_v2", { p_message_id: id });
  if (result.error) return error(503, "REQUEUE_UNAVAILABLE");
  if (result.data !== true) return error(409, "REQUEUE_NOT_SAFE");
  return NextResponse.json({ ok: true }, { headers });
}

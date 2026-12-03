import { NextRequest } from "next/server";
import { staffConsultationContext } from "@/lib/live-consultation/server";
import { broadcastReply, memberBroadcastOrg, memberBroadcastUuid } from "@/lib/member-broadcast/campaigns";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const ctx = await staffConsultationContext();
  if (!ctx?.manager) return broadcastReply({ error: "FORBIDDEN" }, 403);
  const page = Number(req.nextUrl.searchParams.get("page") || "0");
  if (!Number.isInteger(page) || page < 0 || page > 1000) return broadcastReply({ error: "INVALID_PAGE" }, 400);
  const result = await ctx.db.rpc("member_broadcast_history", { p_org: memberBroadcastOrg, p_offset: page * 25, p_scheduled: req.nextUrl.searchParams.get("scheduled") === "1" });
  if (result.error) return broadcastReply({ error: "HISTORY_UNAVAILABLE" }, 503);
  const rows = result.data ?? [];
  return broadcastReply({ rows: rows.slice(0, 25), hasMore: rows.length > 25 });
}

export async function DELETE(req: NextRequest) {
  if (req.headers.get("origin") !== req.nextUrl.origin) return broadcastReply({ error: "FORBIDDEN" }, 403);
  const ctx = await staffConsultationContext();
  if (!ctx?.manager) return broadcastReply({ error: "FORBIDDEN" }, 403);
  const id = req.nextUrl.searchParams.get("id");
  if (!id || !memberBroadcastUuid.test(id)) return broadcastReply({ error: "INVALID_ID" }, 400);
  const result = await ctx.db.rpc("member_broadcast_cancel", { p_org: memberBroadcastOrg, p_id: id });
  if (result.error) return broadcastReply({ error: "CANCEL_UNAVAILABLE" }, 503);
  return result.data === true ? broadcastReply({ ok: true }) : broadcastReply({ error: "ALREADY_STARTED" }, 409);
}

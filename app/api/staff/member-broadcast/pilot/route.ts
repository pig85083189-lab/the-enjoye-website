import { NextRequest } from "next/server";
import { staffConsultationContext } from "@/lib/live-consultation/server";
import { sendSingleMemberPilot } from "@/lib/member-broadcast/single-member-push";
import { broadcastReply, memberBroadcastUuid } from "@/lib/member-broadcast/campaigns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (req.headers.get("origin") !== req.nextUrl.origin) return broadcastReply({ error: "FORBIDDEN" }, 403);
  const ctx = await staffConsultationContext();
  if (!ctx?.manager) return broadcastReply({ error: "FORBIDDEN" }, 403);
  const id = req.nextUrl.searchParams.get("id");
  if (!id || !memberBroadcastUuid.test(id)) return broadcastReply({ error: "INVALID_ID" }, 400);
  try {
    const result = await sendSingleMemberPilot(ctx.db, id, ctx.membershipId);
    return broadcastReply(result, result.status === "attempted" ? 200 : 409);
  } catch {
    return broadcastReply({ error: "PILOT_UNAVAILABLE" }, 503);
  }
}

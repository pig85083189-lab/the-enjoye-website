import { readCareBookingSource } from "@/lib/member-broadcast/care-booking-source";
import { timingSafeEqual } from "node:crypto";
import { NextRequest } from "next/server";
import { broadcastReply, bulkEnabled, memberBroadcastOrg, processMemberBroadcast } from "@/lib/member-broadcast/campaigns";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const expected = Buffer.from("Bearer " + (secret ?? ""));
  const actual = Buffer.from(req.headers.get("authorization") ?? "");
  if (!secret || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return broadcastReply({ error: "UNAUTHORIZED" }, 401);
  }
  const db = createBeautyOsFinanceClient();
  if (!db) return broadcastReply({ error: "DATABASE_UNAVAILABLE" }, 503);
  try {
    if (!bulkEnabled()) {
      // An interrupted pilot claim must still be finalized without sending again.
      const result = await db.rpc("member_broadcast_settle", { p_org: memberBroadcastOrg });
      return result.error ? broadcastReply({ error: "PROCESSING_UNAVAILABLE" }, 503) : broadcastReply({ status: "disabled" });
    }
    // Care enqueue failures must not stop the existing broadcast queue.
    if (process.env.MEMBER_CARE_AUTOMATION_ENABLED === "true") {
      try {
        const observedAt = new Date().toISOString();
        try {
          const { mappings, appointments, treatments, lineActive, diagnostics } = await readCareBookingSource(db, observedAt);
          const update = await db.rpc("member_care_replace_booking_snapshot", {
            p_org: memberBroadcastOrg, p_observed_at: observedAt,
            p_snapshot: { mappings, appointments, treatments, line_active: lineActive },
          });
          if (update.error) throw update.error;
          if (Object.values(diagnostics).some(Boolean)) console.info("Member care booking exclusions", diagnostics);
        } catch {
          const invalidated = await db.rpc("member_care_replace_booking_snapshot", {
            p_org: memberBroadcastOrg, p_observed_at: observedAt, p_snapshot: null,
          });
          if (invalidated.error) throw invalidated.error;
          console.error("Official booking snapshot unavailable; booking-dependent care omitted");
        }
        const care = await db.rpc("member_care_enqueue", { p_org: memberBroadcastOrg });
        if (care.error) console.error("Member care enqueue unavailable");
      } catch { console.error("Member care enqueue unavailable"); }
    }
    const outcomes = await processMemberBroadcast(db, null);
    return broadcastReply({ processed: outcomes.length });
  } catch {
    return broadcastReply({ error: "PROCESSING_UNAVAILABLE" }, 503);
  }
}

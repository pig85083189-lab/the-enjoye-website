import { NextResponse } from "next/server";
import { CONSULTATION_ORG, staffConsultationContext } from "@/lib/live-consultation/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "private, no-store" };
export async function GET() {
  const ctx = await staffConsultationContext();
  if (!ctx) return NextResponse.json({ error: "NOT_AUTHORIZED" }, { status: 403, headers: noStore });
  let query = ctx.db.from("live_consultation_conversations").select("id,topic,status,assigned_membership_id,line_subject_hash,last_message_at,member_read_at,staff_read_at,completed_at,created_at")
    .eq("organization_id", CONSULTATION_ORG).order("last_message_at", { ascending: false, nullsFirst: false }).limit(150);
  if (!ctx.manager) query = query.eq("assigned_membership_id", ctx.membershipId);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: "LIST_UNAVAILABLE" }, { status: 503, headers: noStore });
  const rows = data || [];
  const hashes = [...new Set(rows.map(c => c.line_subject_hash))];
  const names = new Map<string, { display_name: string | null; picture_url: string | null }>();
  if (hashes.length) {
    const profiles = await ctx.db.from("line_member_profiles").select("line_subject_hash,display_name,picture_url").in("line_subject_hash", hashes);
    if (!profiles.error) for (const p of profiles.data || []) names.set(p.line_subject_hash, p);
  }
  const consultations = await Promise.all(rows.map(async c => {
    const recent = await ctx.db.from("live_consultation_messages").select("body,kind,created_at").eq("conversation_id", c.id).order("created_at", { ascending: false }).limit(1);
    const pending = await ctx.db.from("live_consultation_messages").select("id", { count: "exact", head: true })
      .eq("conversation_id", c.id).eq("sender_kind", "member").gt("created_at", c.staff_read_at || "1970-01-01T00:00:00Z");
    const profile = names.get(c.line_subject_hash);
    return {
      id: c.id, topic: c.topic, status: c.status, assignedMembershipId: c.assigned_membership_id,
      displayName: profile?.display_name || "LINE 會員", avatar: profile?.picture_url || null,
      latestMessage: recent.data?.[0]?.kind === "image" ? "傳送了圖片" : (recent.data?.[0]?.body || ""),
      latestAt: c.last_message_at || c.created_at, unreadCount: pending.count || 0,
    };
  }));
  return NextResponse.json({
    consultations,
    stats: {
      pending: consultations.filter(c => c.status === "pending").length,
      active: consultations.filter(c => c.status === "active").length,
      unread: consultations.reduce((sum,c) => sum+c.unreadCount,0),
      completedToday: rows.filter(c => c.status === "completed" && !!c.completed_at && c.completed_at.slice(0,10) === new Date().toISOString().slice(0,10)).length,
    }, manager: ctx.manager,
  }, { headers: noStore });
}

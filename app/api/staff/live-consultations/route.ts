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
  // One scoped message query replaces two requests per conversation.
  const allMessages = rows.length
    ? await ctx.db.from("live_consultation_messages")
        .select("conversation_id,body,kind,created_at,sender_kind")
        .eq("organization_id",CONSULTATION_ORG)
        .in("conversation_id",rows.map(c=>c.id))
        .order("created_at",{ascending:false}).limit(10000)
    : {data:[],error:null};
  if(allMessages.error)return NextResponse.json({error:"MESSAGES_UNAVAILABLE"},{status:503,headers:noStore});
  const recentByConversation=new Map<string,{body:string;kind:string;created_at:string}>();
  const unreadByConversation=new Map<string,number>();
  const reads=new Map(rows.map(c=>[c.id,c.staff_read_at||"1970-01-01T00:00:00Z"]));
  for(const message of allMessages.data||[]){
    if(!recentByConversation.has(message.conversation_id))
      recentByConversation.set(message.conversation_id,message);
    if(message.sender_kind==="member" && message.created_at>(reads.get(message.conversation_id)||""))
      unreadByConversation.set(message.conversation_id,(unreadByConversation.get(message.conversation_id)||0)+1);
  }
  const consultations = rows.map(c => {
    const recent = recentByConversation.get(c.id);
    const profile = names.get(c.line_subject_hash);
    return {
      id: c.id, topic: c.topic, status: c.status, assignedMembershipId: c.assigned_membership_id,
      displayName: profile?.display_name || "LINE 會員", avatar: profile?.picture_url || null,
      latestMessage: recent?.kind === "image" ? "傳送了圖片" : recent?.kind === "course" ? "推薦了一項課程" : recent?.kind === "article" ? "分享了一篇保養文章" : (recent?.body || ""),
      latestAt: c.last_message_at || c.created_at, unreadCount: unreadByConversation.get(c.id) || 0,
    };
  });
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

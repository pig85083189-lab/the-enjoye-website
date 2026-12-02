import { NextResponse } from "next/server";
import { CONSULTATION_ORG, staffConsultationContext } from "@/lib/live-consultation/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "private, no-store" };
export async function GET(request: Request) {
  const ctx = await staffConsultationContext();
  if (!ctx) return NextResponse.json({ error: "NOT_AUTHORIZED" }, { status: 403, headers: noStore });
  const params = new URL(request.url).searchParams;
  const history = params.get("history") === "1";
  const page = Number(params.get("page") || "0");
  if(history && (!Number.isSafeInteger(page)||page<0||page>10000)) return NextResponse.json({error:"INVALID_PAGE"},{status:400,headers:noStore});
  let query = ctx.db.from("live_consultation_conversations").select("id,topic,status,assigned_membership_id,line_subject_hash,last_message_at,member_read_at,staff_read_at,completed_at,created_at")
    .eq("organization_id", CONSULTATION_ORG).order("last_message_at", { ascending: false, nullsFirst: false }).order("id",{ascending:false});
  query = history ? query.eq("status","completed").range(page*50,page*50+50) : query.neq("status", "completed").limit(150);
  if (!ctx.manager) query = query.eq("assigned_membership_id", ctx.membershipId);
  // Taipei business days start at 16:00 UTC on the preceding date.
  const taipeiDay = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const dayStart = new Date(taipeiDay + "T00:00:00+08:00");
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  let completed = ctx.db.from("live_consultation_conversations").select("id", { count: "exact", head: true })
    .eq("organization_id", CONSULTATION_ORG).eq("status", "completed")
    .gte("completed_at", dayStart.toISOString()).lt("completed_at", dayEnd.toISOString());
  if (!ctx.manager) completed = completed.eq("assigned_membership_id", ctx.membershipId);
  const [{ data, error }, completedCount] = await Promise.all([query, completed]);
  if (error || completedCount.error) return NextResponse.json({ error: "LIST_UNAVAILABLE" }, { status: 503, headers: noStore });
  const hasMore = history && (data?.length || 0)>50;
  const rows = history ? (data || []).slice(0,50) : data || [];
  const hashes = [...new Set(rows.map(c => c.line_subject_hash))];
  const names = new Map<string, { display_name: string | null; picture_url: string | null }>();
  if (hashes.length) {
    const profiles = await ctx.db.from("line_member_profiles").select("line_subject_hash,display_name,picture_url").in("line_subject_hash", hashes);
    if (!profiles.error) for (const p of profiles.data || []) names.set(p.line_subject_hash, p);
  }
  // Resolve names only for already authorized conversations and verified, non-revoked bindings.
  const customerNames = new Map<string,string>();
  if(hashes.length){
    const [links,bindings]=await Promise.all([
      ctx.db.from("member_line_customer_links").select("line_subject_hash,customer_id,verified_at").eq("organization_id",CONSULTATION_ORG).in("line_subject_hash",hashes).not("verified_at","is",null).limit(1001),
      ctx.db.from("line_customer_bindings").select("line_user_id_hash,customer_uuid,verified,status,bound_at,confirmed_at,unbound_at,blocked_at").eq("organization_id","org-the-enjoye").in("line_user_id_hash",hashes).limit(1001)
    ]);
    if(!links.error&&!bindings.error&&links.data&&bindings.data&&links.data.length<1000&&bindings.data.length<1000){
      const eligible=new Map<string,string>();
      for(const hash of hashes){
        const l=links.data.filter(x=>x.line_subject_hash===hash);
        const b=bindings.data.filter(x=>x.line_user_id_hash===hash);
        if(l.length!==1||b.length>50||b.some(x=>x.unbound_at||x.blocked_at||["unbound","blocked"].includes(x.status||"")))continue;
        if(b.some(x=>x.customer_uuid===l[0].customer_id&&x.verified===true&&x.status==="active"&&x.confirmed_at&&x.bound_at))eligible.set(hash,l[0].customer_id);
      }
      if(eligible.size){
        const customers=await ctx.db.from("customers").select("id,full_name").eq("organization_id",CONSULTATION_ORG).in("id",[...new Set(eligible.values())]);
        if(!customers.error)for(const [hash,id] of eligible){
          const name=customers.data?.find(x=>x.id===id)?.full_name?.trim();
          if(name)customerNames.set(hash,name);
        }
      }
    }
  }
  // One scoped message query replaces two requests per conversation.
  const allMessages = rows.length
    ? await ctx.db.from("live_consultation_messages")
        .select("conversation_id,body,kind,created_at,sender_kind")
        .eq("organization_id",CONSULTATION_ORG)
        .in("conversation_id",rows.map(c=>c.id))
        .order("created_at",{ascending:false}).limit(1000)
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
      displayName: customerNames.get(c.line_subject_hash) || profile?.display_name || "LINE 會員", avatar: profile?.picture_url || null,
      latestMessage: recent?.kind === "image" ? "傳送了圖片" : recent?.kind === "course" ? "推薦了一項課程" : recent?.kind === "article" ? "分享了一篇保養文章" : (recent?.body || ""),
      latestAt: c.last_message_at || c.created_at, unreadCount: unreadByConversation.get(c.id) || 0,
    };
  });
  return NextResponse.json({
    consultations, hasMore,
    stats: {
      pending: consultations.filter(c => c.status === "pending").length,
      active: consultations.filter(c => c.status === "active").length,
      unread: consultations.reduce((sum,c) => sum+c.unreadCount,0),
      completedToday: completedCount.count ?? 0,
    }, manager: ctx.manager,
  }, { headers: noStore });
}

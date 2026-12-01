import { NextRequest, NextResponse } from "next/server";
import {
  CONSULTATION_ORG, staffConsultationContext, staffConversation, signedMessagePictures,
} from "@/lib/live-consultation/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
type Params = { params: Promise<{ conversationId: string }> };

export async function GET(request: NextRequest, props: Params) {
  const ctx = await staffConsultationContext();
  if (!ctx) return fail(403, "NOT_AUTHORIZED");
  const { conversationId } = await props.params;
  const row = await staffConversation(ctx, conversationId);
  if (!row) return fail(404, "NOT_FOUND");
  const after = request.nextUrl.searchParams.get("after");
  let query = ctx.db.from("live_consultation_messages")
    .select("id,conversation_id,sender_kind,kind,body,attachment_path,created_at,client_message_id")
    .eq("conversation_id", row.id).eq("organization_id", CONSULTATION_ORG).order("created_at", { ascending: true }).limit(150);
  if (after && !Number.isNaN(Date.parse(after))) query = query.gt("created_at", after);
  const result = await query;
  if (result.error) return fail(503, "MESSAGES_UNAVAILABLE");
  return NextResponse.json({ messages: await signedMessagePictures(ctx.db, result.data || []), status: row.status,
    assignedMembershipId: row.assigned_membership_id, memberReadAt: row.member_read_at,
    staffReadAt: row.staff_read_at }, { headers });
}
export async function POST(request: NextRequest, props: Params) {
  if (request.headers.get("origin") !== request.nextUrl.origin) return fail(403,"ORIGIN_DENIED");
  if (Number(request.headers.get("content-length") || 0) > 10000) return fail(413,"TOO_LARGE");
  const ctx = await staffConsultationContext();
  if (!ctx) return fail(403,"NOT_AUTHORIZED");
  const { conversationId } = await props.params;
  let body: any;
  try { body = await request.json(); } catch { return fail(400,"INVALID_JSON"); }
  if (!body || typeof body !== "object") return fail(400,"INVALID_BODY");
  // Taking an unassigned ticket is the only action available before assignment to a STAFF actor.
  if (body.action === "take") {
    const lookup = await ctx.db.from("live_consultation_conversations").select("id,assigned_membership_id")
      .eq("organization_id", CONSULTATION_ORG).eq("id", conversationId).maybeSingle();
    if (!lookup.data || lookup.error) return fail(404,"NOT_FOUND");
    if (lookup.data.assigned_membership_id && !ctx.manager) return fail(403,"ALREADY_ASSIGNED");
    let query = ctx.db.from("live_consultation_conversations").update({
      assigned_membership_id: ctx.membershipId, status:"active",updated_at:new Date().toISOString(),
    }).eq("id", conversationId).eq("organization_id", CONSULTATION_ORG);
    if (!ctx.manager) query = query.is("assigned_membership_id", null);
    const update = await query.select("id").maybeSingle();
    if (update.error || !update.data) return fail(409,"TAKE_CONFLICT");
    await ctx.db.from("live_consultation_assignments").insert({
      conversation_id:conversationId,from_membership_id:lookup.data.assigned_membership_id,
      to_membership_id:ctx.membershipId,changed_by_membership_id:ctx.membershipId,
    });
    return NextResponse.json({ok:true},{headers});
  }
  const row = await staffConversation(ctx, conversationId);
  if (!row) return fail(404,"NOT_FOUND");
  if (body.action === "read") {
    const at = new Date().toISOString();
    const result = await ctx.db.from("live_consultation_conversations").update({staff_read_at:at})
      .eq("organization_id",CONSULTATION_ORG).eq("id",conversationId);
    return result.error ? fail(503,"READ_FAILED") : NextResponse.json({ok:true},{headers});
  }
  if (body.action === "status" && ["active","completed"].includes(body.status)) {
    const result = await ctx.db.from("live_consultation_conversations").update({
      status:body.status,updated_at:new Date().toISOString(),
    }).eq("id",conversationId).eq("organization_id",CONSULTATION_ORG);
    return result.error ? fail(503,"STATUS_FAILED") : NextResponse.json({ok:true},{headers});
  }
  if (body.action === "assign") {
    if (!ctx.manager || typeof body.membershipId !== "string") return fail(403,"NOT_AUTHORIZED");
    const target = await ctx.db.from("staff_auth_memberships").select("id").eq("id",body.membershipId)
      .eq("organization_id","org-the-enjoye").eq("is_active",true).in("role",["OWNER","MANAGER","STAFF"]).maybeSingle();
    if (!target.data || target.error) return fail(400,"INVALID_ASSIGNEE");
    const result = await ctx.db.from("live_consultation_conversations").update({
      assigned_membership_id:target.data.id,status:"active",updated_at:new Date().toISOString(),
    }).eq("id",conversationId).eq("organization_id",CONSULTATION_ORG);
    if (result.error) return fail(503,"ASSIGN_FAILED");
    await ctx.db.from("live_consultation_assignments").insert({
      conversation_id:conversationId,from_membership_id:row.assigned_membership_id,
      to_membership_id:target.data.id,changed_by_membership_id:ctx.membershipId,
    });
    return NextResponse.json({ok:true},{headers});
  }
  if (body.action !== "send" || typeof body.text !== "string" || !body.text.trim() ||
      body.text.length > 4000 || !/^[0-9a-f-]{36}$/i.test(String(body.clientMessageId))) return fail(400,"INVALID_MESSAGE");
  const message = await ctx.db.from("live_consultation_messages").upsert({
    conversation_id:conversationId,organization_id:CONSULTATION_ORG,sender_kind:"staff",
    sender_key:ctx.membershipId,client_message_id:body.clientMessageId,kind:"text",body:body.text.trim(),
  },{onConflict:"conversation_id,sender_kind,client_message_id",ignoreDuplicates:true}).select("id").maybeSingle();
  if (message.error) return fail(503,"SEND_FAILED");
  const latest = await ctx.db.from("live_consultation_messages").select("id,created_at").eq("conversation_id",conversationId)
    .eq("sender_kind","staff").eq("client_message_id",body.clientMessageId).maybeSingle();
  if (!latest.data || latest.error) return fail(503,"SEND_UNCONFIRMED");
  await ctx.db.from("live_consultation_conversations").update({
    status:"active",last_message_at:latest.data.created_at,updated_at:new Date().toISOString(),
  }).eq("id",conversationId).eq("organization_id",CONSULTATION_ORG);
  return NextResponse.json({ok:true,id:latest.data.id},{headers});
}

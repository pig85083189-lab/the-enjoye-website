import "server-only";
import { broadcastVapidAuthorization } from "./vapid";
import type { SupabaseClient } from "@supabase/supabase-js";
import { memberBroadcastOrg, processMemberBroadcast } from "./campaigns";

export async function sendSingleMemberPilot(db: SupabaseClient, id: string, actor: string) {
  const subject = process.env.MEMBER_BROADCAST_SINGLE_TEST_SUBJECT_HASH;
  if (process.env.VERCEL_ENV !== "production" ||
      process.env.MEMBER_BROADCAST_PUSH_ENABLED !== "true" ||
      process.env.MEMBER_BROADCAST_SINGLE_TEST_ENABLED !== "true" ||
      process.env.MEMBER_BROADCAST_SINGLE_TEST_ORG !== memberBroadcastOrg ||
      !subject || !/^[a-f0-9]{64}$/.test(subject)) return { status: "disabled" };

  try { broadcastVapidAuthorization("https://fcm.googleapis.com"); }
  catch { return { status: "disabled" }; }
  const devices = await db.from("member_broadcast_push_subscriptions").select("id")
    .eq("organization_id", memberBroadcastOrg).eq("line_subject_hash", subject).limit(3);
  if (devices.error) throw devices.error;
  if (devices.data.length < 1 || devices.data.length > 2) return { status: "requires_one_device" };

  const saved = await db.rpc("member_broadcast_create", {
    p_id: id, p_org: memberBroadcastOrg, p_actor: actor, p_title: "手機推播測試",
    p_body: "這是您指定的 THE ENJOYE 推播測試。", p_mode: "pilot",
    p_at: new Date().toISOString(), p_subjects: [subject],
  });
  if (saved.error) throw saved.error;
  if (!saved.data) return { status: "not_queued" };
  const results = await processMemberBroadcast(db, id, true);
  return { status: results.length ? "attempted" : "no_new_delivery", results };
}

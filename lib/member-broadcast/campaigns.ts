import "server-only";
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { after, NextResponse } from "next/server";
import { sendMemberBroadcastPush } from "./send-push";

export const memberBroadcastOrg = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
export const memberBroadcastUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const broadcastReply = (data: object, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
export const bulkEnabled = () => process.env.VERCEL_ENV === "production" &&
  process.env.MEMBER_BROADCAST_BULK_ENABLED === "true";
export const scheduleEnabled = () => bulkEnabled() && process.env.MEMBER_BROADCAST_SCHEDULE_ENABLED === "true";

type AudienceRow = { id: string; name: string; binding: string; hash: string };
export async function memberBroadcastAudience(
  db: SupabaseClient, actor: string, matches: AudienceRow[], scope: string, command: unknown,
) {
  const result = await db.rpc("member_broadcast_audience", {
    p_org: memberBroadcastOrg, p_subjects: matches.map(m => m.hash),
  });
  if (result.error) throw result.error;
  const eligible = new Map<string, boolean>((result.data ?? []).map((r: { subject_hash: string; has_device: boolean }) =>
    [r.subject_hash, r.has_device]));
  const members = matches.filter(m => eligible.has(m.hash)).map(({ id, name, binding }) => ({ id, name, binding }));
  const subjects = [...eligible.keys()].sort();
  const secret = process.env.CRON_SECRET;
  const digest = secret ? createHmac("sha256", secret)
    .update(JSON.stringify(["member-broadcast", memberBroadcastOrg, actor, subjects])).digest("base64url") : null;
  if (command === undefined) return broadcastReply({
    count: members.length, members, scope, pushReady: process.env.MEMBER_BROADCAST_PUSH_ENABLED === "true",
    pushCount: [...eligible.values()].filter(Boolean).length, audienceDigest: digest,
    bulkEnabled: bulkEnabled(), scheduleEnabled: scheduleEnabled(),
  });
  if (!bulkEnabled()) return broadcastReply({ error: "正式大量群發尚未開放" }, 409);
  if (!command || typeof command !== "object") return broadcastReply({ error: "無效通知" }, 400);
  const draft = command as Record<string, unknown>;
  if (typeof draft.id !== "string" || !memberBroadcastUuid.test(draft.id) ||
      typeof draft.title !== "string" || !draft.title.trim() || draft.title.length > 80 ||
      typeof draft.body !== "string" || !draft.body.trim() || draft.body.length > 500 ||
      (draft.mode !== "immediate" && draft.mode !== "scheduled")) {
    return broadcastReply({ error: "請完整填寫通知" }, 400);
  }
  if (!digest || draft.audienceDigest !== digest || !subjects.length) {
    return broadcastReply({ error: "發送對象已變動，請重新查詢並確認。" }, 409);
  }

  let scheduledAt = new Date().toISOString();
  if (draft.mode === "scheduled") {
    if (!scheduleEnabled()) return broadcastReply({ error: "正式排程發送尚未開放" }, 409);
    if (subjects.length > 2) {
      return broadcastReply({ error: "目前排程僅開放 Jin 與杜宜欣測試，請重新篩選會員。" }, 409);
    }
    if (typeof draft.localTime !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(draft.localTime)) {
      return broadcastReply({ error: "請填寫台灣時間" }, 400);
    }
    const time = Date.parse(draft.localTime + ":00+08:00");
    if (!Number.isFinite(time) || new Date(time + 8 * 3600000).toISOString().slice(0, 16) !== draft.localTime ||
        time <= Date.now() || time > Date.now() + 366 * 86400000) {
      return broadcastReply({ error: "請選擇一年內的未來時間" }, 400);
    }
    scheduledAt = new Date(time).toISOString();
  }
  const saved = await db.rpc("member_broadcast_create", {
    p_id: draft.id, p_org: memberBroadcastOrg, p_actor: actor, p_title: draft.title.trim(),
    p_body: draft.body.trim(), p_mode: draft.mode, p_at: scheduledAt, p_subjects: subjects,
  });
  if (saved.error) throw saved.error;
  if (saved.data === true && draft.mode === "immediate") {
    const id = draft.id;
    after(async () => {
      try { await processMemberBroadcast(db, id); }
      catch { console.error("Immediate broadcast processing deferred to queue"); }
    });
  }
  return saved.data === true ? broadcastReply({ id: draft.id, status: "pending" }, 202)
    : broadcastReply({ error: "通知未建立，請重新確認發送對象。預約排程目前僅限 Jin 與杜宜欣。" }, 409);
}

export async function processMemberBroadcast(db: SupabaseClient, id: string | null, pilot = false) {
  const schedule = !pilot && scheduleEnabled();
  const push = process.env.MEMBER_BROADCAST_PUSH_ENABLED === "true";
  const start = await db.rpc("member_broadcast_start", {
    p_org: memberBroadcastOrg, p_id: id, p_schedule: schedule, p_pilot: pilot, p_push: push,
  });
  if (start.error) throw start.error;
  const outcomes: string[] = [];
  const deadline = Date.now() + 14000;
  const maxBatches = pilot || id !== null ? 1 : 3;
  for (let batch = 0; push && batch < maxBatches && Date.now() < deadline; batch++) {
    const before = outcomes.length;
    const jobs = await Promise.all(Array.from({ length: pilot ? 2 : id !== null ? 4 : 12 }, () =>
      db.rpc("member_broadcast_claim", {
        p_org: memberBroadcastOrg, p_id: id, p_schedule: schedule, p_pilot: pilot,
      })));
    await Promise.all(jobs.map(async job => {
      if (job.error) throw job.error;
      const row = job.data?.[0];
      if (!row) return;
      const result = await sendMemberBroadcastPush(row.endpoint);
      const status = result.status === "retryable" && !pilot ? "retry"
        : result.status === "rejected" || result.status === "retryable" || result.status === "disabled" ? "failed"
        : result.status;
      const finish = await db.rpc("member_broadcast_finish", {
        p_org: memberBroadcastOrg, p_delivery: row.delivery_id, p_lease: row.claim_token, p_result: status,
      });
      if (finish.error || finish.data !== true) throw new Error("Delivery confirmation unavailable");
      outcomes.push(status);
    }));
    if (outcomes.length === before) break;
  }
  const settle = await db.rpc("member_broadcast_settle", { p_org: memberBroadcastOrg });
  if (settle.error) throw settle.error;
  return outcomes;
}

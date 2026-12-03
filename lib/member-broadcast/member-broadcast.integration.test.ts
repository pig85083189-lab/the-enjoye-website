// @vitest-environment node
import { createECDH } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, DELETE } from "@/app/api/staff/member-broadcast/campaigns/route";
import { POST } from "@/app/api/staff/member-broadcast/pilot/route";
import { memberBroadcastAudience } from "./campaigns";
import { sendMemberBroadcastPush } from "./send-push";
import type { SupabaseClient } from "@supabase/supabase-js";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/live-consultation/server", () => ({ staffConsultationContext: auth }));
const origin = "https://local.test";
const endpoint = "https://fcm.googleapis.com/opaque-fixture";
const hash = "a".repeat(64);

beforeEach(() => {
  const pair=createECDH("prime256v1");
  pair.generateKeys();
  vi.stubEnv("MEMBER_BROADCAST_VAPID_PUBLIC_KEY",pair.getPublicKey().toString("base64url"));
  vi.stubEnv("MEMBER_BROADCAST_VAPID_PRIVATE_KEY",pair.getPrivateKey().toString("base64url"));
  vi.stubEnv("MEMBER_BROADCAST_VAPID_SUBJECT","mailto:test@example.test");
  vi.stubEnv("MEMBER_BROADCAST_PUSH_ENABLED","true");
  vi.stubEnv("MEMBER_BROADCAST_BULK_ENABLED","false");
  vi.stubEnv("CRON_SECRET","local-fixture-only");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each([[201,"accepted"],[202,"accepted"],[404,"expired"],[410,"expired"],[429,"retryable"],[500,"uncertain"],[503,"uncertain"],[403,"rejected"]])(
  "classifies provider %i as %s without exposing authenticated data", async (code,status) => {
    const fetcher=vi.fn().mockResolvedValue(new Response(null,{status:code as number}));
    vi.stubGlobal("fetch",fetcher);
    expect((await sendMemberBroadcastPush(endpoint)).status).toBe(status);
    expect(fetcher.mock.calls[0][1]).not.toHaveProperty("body");
    expect(fetcher.mock.calls[0][1].headers.Authorization).toMatch(/^vapid /);
  },
);
it("does not request unapproved hosts or retry an ambiguous timeout",async()=>{
  const fetcher=vi.fn().mockRejectedValue(new DOMException("time out","TimeoutError"));
  vi.stubGlobal("fetch",fetcher);
  expect((await sendMemberBroadcastPush("https://unapproved.example.test")).status).toBe("rejected");
  expect(fetcher).not.toHaveBeenCalled();
  expect((await sendMemberBroadcastPush(endpoint)).status).toBe("uncertain");
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("authorizes manager actions before database dispatch and verifies origin", async()=>{
  const rpc=vi.fn();
  auth.mockResolvedValue({manager:false,db:{rpc}});
  expect((await GET(new NextRequest(origin+"/api/staff/member-broadcast/campaigns"))).status).toBe(403);
  expect((await POST(new NextRequest(origin+"/api/staff/member-broadcast/pilot",{method:"POST",headers:{origin}}))).status).toBe(403);
  auth.mockResolvedValue({manager:true,db:{rpc}});
  expect((await DELETE(new NextRequest(origin+"/api/staff/member-broadcast/campaigns",{method:"DELETE",headers:{origin:"https://other.test"}}))).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();
});
it("returns only eligible audience labels and push count without exposing hashes, and blocks mass send by default",async()=>{
  const rpc=vi.fn().mockResolvedValue({data:[{subject_hash:hash,has_device:true}]});
  const db={rpc} as unknown as SupabaseClient;
  const audience=[{id:"member",name:"會員",binding:"已驗證綁定",hash}];
  const preview=await memberBroadcastAudience(db,"manager",audience,"正式會員",undefined);
  const data=await preview.json();
  expect(data).toMatchObject({count:1,pushCount:1,bulkEnabled:false});
  expect(JSON.stringify(data)).not.toContain(hash);
  expect((await memberBroadcastAudience(db,"manager",audience,"正式會員",{audienceDigest:data.audienceDigest})).status).toBe(409);
  expect(rpc.mock.calls.map(x=>x[0])).toEqual(["member_broadcast_audience","member_broadcast_audience"]);
});

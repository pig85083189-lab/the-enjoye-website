// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/staff/live-consultations/notifications/route";
import { sendEncryptedConsultationAuto } from "./encrypted-line-auto-transport";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn(), probe: vi.fn() }));
vi.mock("./server", () => ({ staffConsultationContext: mocks.context, CONSULTATION_ORG: "test" }));
vi.mock("./recipient-crypto", () => ({ decryptConsultationRecipient: () => "U" + "a".repeat(32) }));
vi.mock("@/lib/line/line-crypto", () => ({ decryptLineCredential: () => ({ ok: true, plaintext: "local-test-token" }) }));
vi.mock("./recipient-provider-probe", () => ({ probeConsultationLineProfile: mocks.probe }));

const id = "61978883-bd90-49c5-941e-0b0bdf62e998";
const url = "https://local.test/api/staff/live-consultations/notifications";
const retryKey = "e91a8d9a-4b76-427d-a7d5-1895dd65043f";

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.context.mockResolvedValue({ manager: true, db: { rpc: mocks.rpc } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("notification history", () => {
  it("enforces the manager scope and rejects cross-origin reprocessing", async () => {
    mocks.context.mockResolvedValueOnce({ manager: false, db: { rpc: mocks.rpc } });
    expect((await GET(new NextRequest(url))).status).toBe(403);
    expect((await POST(new NextRequest(url + "?id=" + id, {
      method: "POST", headers: { origin: "https://elsewhere.test" },
    }))).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("filters by Taipei business date, member and status and paginates", async () => {
    mocks.rpc.mockResolvedValue({ data: Array.from({ length: 26 }, () => ({ id })) });
    const response = await GET(new NextRequest(url + "?" + new URLSearchParams({
      start: "2026-12-02", end: "2026-12-02", q: "會員甲", page: "1", status: "failed",
    })));
    expect(mocks.rpc).toHaveBeenCalledWith("live_consultation_line_history", {
      p_start: "2026-12-01T16:00:00.000Z", p_end: "2026-12-02T16:00:00.000Z",
      p_status: "failed", p_search: "會員甲", p_offset: 25, p_id: null,
    });
    const result = await response.json();
    expect(result.hasMore).toBe(true);
    expect(result.rows).toHaveLength(25);
  });
  it("checks the notification identifier and the database requeue decision", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: false });
    const request = new NextRequest(url + "?id=" + id, {
      method: "POST", headers: { origin: "https://local.test" },
    });
    expect((await POST(request)).status).toBe(409);
    expect(mocks.rpc).toHaveBeenCalledWith("live_consultation_line_requeue_v2", { p_message_id: id });
  });
});

describe("automatic LINE transport without live delivery", () => {
  const input = {
    messageId: id, customerId: id, subjectHash: "a".repeat(64),
    recipientCipher: "test", tokenCipher: "test", retryKey,
    recheck: async () => "eligible" as const,
  };
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("BEAUTY_OS_CONSULTATION_LINE_OPEN", "true");
    vi.stubEnv("BEAUTY_OS_CONSULTATION_LINE_ORG", "org-the-enjoye");
    vi.stubEnv("CONSULTATION_LINE_SINGLE_TEST_ENABLED", "false");
    mocks.probe.mockResolvedValue("line_profile_identity_verified");
  });
  it.each([
    { code: 200, accepted: "", state: "sent" },
    { code: 409, accepted: "proof-from-original-request", state: "sent" },
    { code: 409, accepted: "", state: "uncertain" },
    { code: 429, accepted: "", state: "retry" },
    { code: 503, accepted: "", state: "uncertain" },
    { code: 400, accepted: "", state: "failed" },
  ])("classifies LINE HTTP $code ($state) and sends the existing retry key", async ({ code, accepted, state }) => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, {
      status: code, headers: { "x-line-accepted-request-id": accepted },
    }));
    vi.stubGlobal("fetch", fetcher);
    expect((await sendEncryptedConsultationAuto(input)).status).toBe(state);
    const options = fetcher.mock.calls[0][1];
    expect(options.headers["X-Line-Retry-Key"]).toBe(retryKey);
    expect(JSON.parse(options.body).messages[0].text).toBe("您的美容諮詢有新回覆囉！請返回會員中心查看最新訊息。\nhttps://the-enjoye-member.vercel.app/member");
  });
  it("does not send while online or when the recipient cannot be verified", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await sendEncryptedConsultationAuto({ ...input, recheck: async () => "defer" })).toEqual({ status: "defer" });
    mocks.probe.mockResolvedValueOnce("line_profile_unavailable");
    expect((await sendEncryptedConsultationAuto(input)).status).toBe("skipped");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("treats network timeouts as uncertain", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("Timed out", "TimeoutError")));
    expect(await sendEncryptedConsultationAuto(input)).toEqual({ status: "uncertain", reason: "network_timeout" });
  });
});

// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  lineSubjectHash,
  runLineCustomerAutoBinding,
  type LineAutoBindingDeps,
} from "@/lib/line/automations/customer-auto-binding-core";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const SUBJECT = "U0123456789abcdef0123456789abcdef";
const OTHER = "Ufedcba9876543210fedcba9876543210";
const ORG_UUID = "f59c48df-68d1-4718-822c-f03e21aa5d9d";
const ORG_APP_ID = "org-the-enjoye";
const CUSTOMER = "22222222-2222-4222-8222-222222222222";
const ACTIVE_CUSTOMER = "33333333-3333-4333-8333-333333333333";

function currentBinding(customerUuid: string) {
  return {
    verified: true,
    status: "active",
    confirmedAt: "2026-12-01T00:00:00Z",
    boundAt: "2026-12-01T00:00:00Z",
    unboundAt: null,
    blockedAt: null,
    customerUuid,
    organizationAppId: ORG_APP_ID,
  };
}

function idToken(aud = "1234567890"): string {
  const payload = Buffer.from(JSON.stringify({ aud })).toString("base64url");
  return `header.${payload}.signature`;
}

function claims(overrides: Record<string, unknown> = {}) {
  return {
    iss: "https://access.line.me",
    aud: "1234567890",
    nonce: "nonce-1",
    sub: SUBJECT,
    iat: Math.floor(NOW / 1000) - 30,
    exp: Math.floor(NOW / 1000) + 3600,
    ...overrides,
  };
}

function deps(overrides: Partial<LineAutoBindingDeps> = {}) {
  const rpcCalls: Array<Record<string, unknown>> = [];
  const base: LineAutoBindingDeps = {
    now: () => NOW,
    verifyIdToken: async () => claims(),
    fetchAccessTokenUserId: async () => SUBJECT,
    loadLinks: async () => [
      {
        organizationId: ORG_UUID,
        customerId: CUSTOMER,
        verifiedAt: "2026-12-01T00:00:00Z",
      },
    ],
    loadOrganizationAppId: async () => ORG_APP_ID,
    loadCustomerState: async () => "active" as const,
    loadBindings: async () => [],
    checkOfficialAccountFriend: async () => true,
    encryptLineUserId: () => ({ cipher: "v1.iv.tag.data", keyId: "line-cred-v1" }),
    rpcBind: async (params) => {
      rpcCalls.push(params as unknown as Record<string, unknown>);
      return { ok: true, already_bound: false };
    },
    ...overrides,
  };
  return { deps: base, rpcCalls };
}

const input = { idToken: idToken(), nonce: "nonce-1", accessToken: "access" };

describe("LINE customer auto-binding (backend)", () => {
  it("binds via cipher/hint/hash only and never returns plaintext", async () => {
    const { deps: d, rpcCalls } = deps();
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.httpStatus).toBe(200);
    expect(res.body).toEqual({ ok: true, status: "bound" });
    expect(JSON.stringify(res.body)).not.toContain(SUBJECT);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]).toEqual({
      p_organization_id: ORG_APP_ID,
      p_location_id: null,
      p_customer_id: CUSTOMER,
      p_line_user_id_cipher: "v1.iv.tag.data",
      p_line_user_id_hint: "••••cdef",
      p_line_user_id_hash: lineSubjectHash(SUBJECT),
      p_key_id: "line-cred-v1",
    });
    expect(JSON.stringify(rpcCalls)).not.toContain(SUBJECT);
  });

  it("ignores forged customer/organization/user fields in the request", async () => {
    const { deps: d, rpcCalls } = deps();
    const res = await runLineCustomerAutoBinding(
      {
        ...input,
        customerId: "attacker-customer",
        organizationId: "org-attacker",
        lineUserId: OTHER,
      },
      d,
    );
    expect(res.body.status).toBe("bound");
    expect(rpcCalls[0]?.p_customer_id).toBe(CUSTOMER);
    expect(rpcCalls[0]?.p_organization_id).toBe(ORG_APP_ID);
    expect(rpcCalls[0]?.p_line_user_id_hash).toBe(lineSubjectHash(SUBJECT));
  });

  it("rejects unverifiable, stale and wrong-nonce ID tokens", async () => {
    for (const bad of [
      null,
      claims({ nonce: "other" }),
      claims({ iss: "https://example.com" }),
      claims({ iat: Math.floor(NOW / 1000) - 3600 }),
      claims({ exp: Math.floor(NOW / 1000) - 10 }),
      claims({ sub: "not-a-line-id" }),
    ]) {
      const { deps: d, rpcCalls } = deps({
        verifyIdToken: async () => bad,
      });
      const res = await runLineCustomerAutoBinding(input, d);
      expect(res.httpStatus).toBe(401);
      expect(res.body.error_code).toBe("invalid_line_token");
      expect(rpcCalls).toHaveLength(0);
    }
  });

  it("rejects access token belonging to another LINE account", async () => {
    const { deps: d, rpcCalls } = deps({
      fetchAccessTokenUserId: async () => OTHER,
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.httpStatus).toBe(401);
    expect(res.body.error_code).toBe("line_token_mismatch");
    expect(rpcCalls).toHaveLength(0);
  });

  it("rejects audience outside the optional channel pin", async () => {
    const { deps: d, rpcCalls } = deps({
      expectedLoginChannelId: "9999999999",
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.httpStatus).toBe(401);
    expect(rpcCalls).toHaveLength(0);
  });

  it("no verified link is identity_unmapped and writes nothing", async () => {
    const { deps: d, rpcCalls } = deps({ loadLinks: async () => [] });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.body.status).toBe("identity_unmapped");
    expect(rpcCalls).toHaveLength(0);
  });

  it("not a friend / friendship unverifiable writes nothing", async () => {
    for (const [friend, status] of [
      [false, "not_friend"],
      [null, "friendship_unknown"],
    ] as const) {
      const { deps: d, rpcCalls } = deps({
        checkOfficialAccountFriend: async () => friend,
      });
      const res = await runLineCustomerAutoBinding(input, d);
      expect(res.body.status).toBe(status);
      expect(rpcCalls).toHaveLength(0);
    }
  });

  it("RPC conflict returns error_code without overwriting", async () => {
    const { deps: d } = deps({
      rpcBind: async () => ({
        ok: false,
        error_code: "customer_already_bound_other_line",
      }),
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.httpStatus).toBe(409);
    expect(res.body).toEqual({
      ok: false,
      status: "conflict",
      error_code: "customer_already_bound_other_line",
    });
  });

  it("already bound to same customer is idempotent, no RPC write", async () => {
    const { deps: d, rpcCalls } = deps({
      loadBindings: async () => [currentBinding(CUSTOMER)],
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.body.status).toBe("already_bound");
    expect(rpcCalls).toHaveLength(0);
  });

  it("verified link to archived customer is identity_unmapped, never guessed", async () => {
    const { deps: d, rpcCalls } = deps({
      loadCustomerState: async () => "inactive" as const,
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.httpStatus).toBe(200);
    expect(res.body).toEqual({
      ok: false,
      status: "identity_unmapped",
      error_code: "identity_customer_inactive",
    });
    expect(rpcCalls).toHaveLength(0);
  });

  it("verified link to missing customer is identity_unmapped", async () => {
    const { deps: d, rpcCalls } = deps({
      loadCustomerState: async () => "missing" as const,
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.body).toEqual({
      ok: false,
      status: "identity_unmapped",
      error_code: "identity_customer_missing",
    });
    expect(rpcCalls).toHaveLength(0);
  });

  it("customer lookup failure is identity_lookup_failed, not conflict", async () => {
    const { deps: d, rpcCalls } = deps({
      loadCustomerState: async () => null,
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.httpStatus).toBe(503);
    expect(res.body.error_code).toBe("identity_lookup_failed");
    expect(rpcCalls).toHaveLength(0);
  });

  it("store-code binding on active customer wins over stale archived link", async () => {
    const { deps: d, rpcCalls } = deps({
      loadCustomerState: async (_org, customerId) =>
        customerId === ACTIVE_CUSTOMER
          ? ("active" as const)
          : ("inactive" as const),
      loadBindings: async () => [currentBinding(ACTIVE_CUSTOMER)],
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.body.status).toBe("already_bound");
    expect(rpcCalls).toHaveLength(0);
  });

  it("active link vs binding on another active customer stays conflict", async () => {
    const { deps: d, rpcCalls } = deps({
      loadBindings: async () => [currentBinding(ACTIVE_CUSTOMER)],
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.httpStatus).toBe(409);
    expect(res.body.status).toBe("conflict");
    expect(rpcCalls).toHaveLength(0);
  });

  it("archived link vs binding on another inactive customer stays conflict", async () => {
    const { deps: d, rpcCalls } = deps({
      loadCustomerState: async () => "inactive" as const,
      loadBindings: async () => [currentBinding(ACTIVE_CUSTOMER)],
    });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.httpStatus).toBe(409);
    expect(res.body.status).toBe("conflict");
    expect(rpcCalls).toHaveLength(0);
  });

  it("missing encryption key fails closed", async () => {
    const { deps: d, rpcCalls } = deps({ encryptLineUserId: () => null });
    const res = await runLineCustomerAutoBinding(input, d);
    expect(res.httpStatus).toBe(503);
    expect(res.body.status).toBe("unavailable");
    expect(rpcCalls).toHaveLength(0);
  });
});

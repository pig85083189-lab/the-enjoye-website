import { createServiceRoleClient } from "@/lib/supabase/admin";
import {
  decryptLineCredential,
  encryptLineCredential,
} from "@/lib/line/line-crypto";
import {
  runLineCustomerAutoBinding,
  type LineAutoBindingDeps,
  type LineAutoBindingResult,
} from "@/lib/line/automations/customer-auto-binding-core";

/**
 * Server wiring for LINE Login auto-binding. The encryption key
 * (BEAUTY_OS_LINE_CREDENTIAL_KEY) exists only on this backend; the member
 * site holds no copy. Plaintext LINE user ids and tokens are never logged
 * or returned to the caller.
 */

const AUTO_BINDING_RPC = "upsert_line_customer_binding_from_login";
const LINE_TIMEOUT_MS = 3000;

type Db = NonNullable<ReturnType<typeof createServiceRoleClient>>;

/**
 * Non-secret step diagnostic: which identity lookup failed and the
 * PostgREST/Postgres error code only (e.g. 42703 undefined column,
 * 42501 insufficient privilege). Never log row data, hashes or tokens,
 * so the next identity_lookup_failed is attributable from runtime logs.
 */
function logLookupFailure(
  step: string,
  error: { code?: string } | null,
): void {
  console.error("LINE auto binding lookup failed", {
    step,
    code: error?.code ?? null,
  });
}

async function fetchJson(
  url: string,
  init: RequestInit,
): Promise<{ status: number; data: Record<string, unknown> | null } | null> {
  try {
    const response = await fetch(url, {
      ...init,
      cache: "no-store",
      signal: AbortSignal.timeout(LINE_TIMEOUT_MS),
    });
    const data = (await response.json().catch(() => null)) as
      | Record<string, unknown>
      | null;
    return { status: response.status, data };
  } catch {
    return null;
  }
}

function buildDeps(db: Db): LineAutoBindingDeps {
  return {
    expectedLoginChannelId: process.env.LINE_LOGIN_CHANNEL_ID ?? null,
    async verifyIdToken({ idToken, clientId, nonce }) {
      const res = await fetchJson("https://api.line.me/oauth2/v2.1/verify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          id_token: idToken,
          client_id: clientId,
          nonce,
        }),
      });
      return res && res.status === 200 ? res.data : null;
    },
    async fetchAccessTokenUserId(accessToken) {
      const res = await fetchJson("https://api.line.me/v2/profile", {
        headers: { Authorization: "Bearer " + accessToken },
      });
      if (!res || res.status !== 200 || !res.data) return null;
      return typeof res.data.userId === "string" ? res.data.userId : null;
    },
    async loadLinks(subjectHash) {
      const { data, error } = await db
        .from("member_line_customer_links")
        .select("organization_id,customer_id,verified_at")
        .eq("line_subject_hash", subjectHash)
        .limit(21);
      if (error || !data || data.length > 20) {
        logLookupFailure("loadLinks", error);
        return null;
      }
      return data.map((row) => ({
        organizationId: (row.organization_id as string | null) ?? null,
        customerId: (row.customer_id as string | null) ?? null,
        verifiedAt: (row.verified_at as string | null) ?? null,
      }));
    },
    async loadOrganizationAppId(organizationUuid) {
      const { data, error } = await db
        .from("organizations")
        .select("id,app_id")
        .eq("id", organizationUuid)
        .limit(2);
      if (error || !data || data.length !== 1) {
        logLookupFailure("loadOrganizationAppId", error);
        return null;
      }
      const appId = data[0]!.app_id;
      return typeof appId === "string" && appId.startsWith("org-")
        ? appId
        : null;
    },
    async loadCustomerState(organizationUuid, customerId) {
      const { data, error } = await db
        .from("customers")
        .select("id,organization_id,status")
        .eq("id", customerId)
        .eq("organization_id", organizationUuid)
        .limit(2);
      if (error || !data || data.length > 1) {
        logLookupFailure("loadCustomerState", error);
        return null;
      }
      if (data.length === 0) return "missing";
      return data[0]!.status === "ACTIVE" ? "active" : "inactive";
    },
    async loadBindings(subjectHash) {
      // Booking line_customer_bindings (migration 20261017160000) has no
      // blocked_at column and its status check allows only
      // pending/active/unbound; blocked_at exists only in the Finance
      // shape. Selecting it made every lookup fail with 42703, surfaced
      // as identity_lookup_failed before the archived-customer check.
      const { data, error } = await db
        .from("line_customer_bindings")
        .select(
          "organization_id,customer_uuid,verified,status,confirmed_at,bound_at,unbound_at",
        )
        .eq("line_user_id_hash", subjectHash)
        .limit(51);
      if (error || !data || data.length > 50) {
        logLookupFailure("loadBindings", error);
        return null;
      }
      return data.map((row) => ({
        verified: row.verified === true,
        status: (row.status as string | null) ?? null,
        confirmedAt: (row.confirmed_at as string | null) ?? null,
        boundAt: (row.bound_at as string | null) ?? null,
        unboundAt: (row.unbound_at as string | null) ?? null,
        blockedAt: null,
        customerUuid: (row.customer_uuid as string | null) ?? null,
        organizationAppId: (row.organization_id as string | null) ?? null,
      }));
    },
    async checkOfficialAccountFriend({ organizationAppId, lineUserId }) {
      // Authoritative friendship check with the organization's own
      // Messaging channel access token: bot profile lookup succeeds only
      // for users who added the official account as a friend.
      const { data, error } = await db
        .from("line_official_account_secrets")
        .select("channel_access_token_cipher")
        .eq("organization_id", organizationAppId)
        .maybeSingle();
      const cipher =
        (data as { channel_access_token_cipher?: string } | null)
          ?.channel_access_token_cipher ?? "";
      if (error || !cipher.startsWith("v1.")) {
        if (error) logLookupFailure("loadOfficialAccountSecret", error);
        return null;
      }
      const token = decryptLineCredential(cipher);
      if (!token.ok) return null;
      const res = await fetchJson(
        "https://api.line.me/v2/bot/profile/" +
          encodeURIComponent(lineUserId),
        { headers: { Authorization: "Bearer " + token.plaintext } },
      );
      if (!res) return null;
      if (res.status === 200) {
        return res.data?.userId === lineUserId ? true : null;
      }
      if (res.status === 404) return false;
      return null;
    },
    encryptLineUserId(lineUserId) {
      const encrypted = encryptLineCredential(lineUserId);
      return encrypted.ok
        ? { cipher: encrypted.cipher, keyId: encrypted.keyId }
        : null;
    },
    async rpcBind(params) {
      const { data, error } = await db.rpc(AUTO_BINDING_RPC, params);
      if (error) {
        console.error("LINE auto binding RPC failed", { code: error.code });
        return null;
      }
      return data && typeof data === "object"
        ? (data as Record<string, unknown>)
        : null;
    },
  };
}

export async function handleLineCustomerAutoBinding(
  rawInput: unknown,
): Promise<LineAutoBindingResult> {
  const db = createServiceRoleClient();
  if (!db) {
    return {
      httpStatus: 503,
      body: { ok: false, status: "unavailable", error_code: "not_configured" },
    };
  }
  try {
    const result = await runLineCustomerAutoBinding(rawInput, buildDeps(db));
    // Non-secret diagnostic for Vercel runtime logs: status + error
    // code only. Never log tokens or the plaintext LINE user id.
    console.info("LINE customer auto binding outcome", {
      status: result.body.status,
      error_code: result.body.error_code ?? null,
      httpStatus: result.httpStatus,
    });
    return result;
  } catch {
    return {
      httpStatus: 503,
      body: { ok: false, status: "unavailable", error_code: "binding_unavailable" },
    };
  }
}

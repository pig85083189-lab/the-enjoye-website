import { createHash } from "node:crypto";

/**
 * LINE Login auto-binding core (backend side).
 *
 * The member site forwards only the fresh LINE ID token, its nonce and the
 * LINE access token from the login callback. It never sends a customer id,
 * organization id or plaintext LINE user id, and this module never trusts
 * such fields if present. Identity is derived here:
 *   1. ID token verified with LINE (signature/iss/aud/exp/nonce via the
 *      LINE verify endpoint) and required to be freshly issued, which
 *      bounds replay to a short window; a replay can only re-bind the same
 *      customer to the same LINE account (idempotent) or hit a conflict.
 *   2. Access token profile must return the same user id as the ID token
 *      subject, so the two tokens cannot be mixed across accounts.
 *   3. Customer + organization come only from an existing verified
 *      member_line_customer_links row matched by sha256(subject). No
 *      verified link means identity_unmapped; name/phone are never used.
 *      A verified link pointing at an archived/missing customer is also
 *      identity_unmapped (never guessed onto a same-name active record):
 *      the store re-binds the active customer with its in-store code, and
 *      that store-confirmed binding then wins over the stale archived
 *      link on later logins (already_bound, still no overwrite).
 *   4. Friendship is verified with the organization's own Messaging
 *      channel access token (bot profile lookup), not a member-site claim.
 *   5. The plaintext user id exists only in this server flow. It is
 *      encrypted with the backend credential key and only cipher/hint/hash
 *      reach the Booking RPC. Conflicts fail closed without overwriting.
 */

export type LineAutoBindingStatus =
  | "bound"
  | "already_bound"
  | "not_friend"
  | "friendship_unknown"
  | "identity_unmapped"
  | "conflict"
  | "unavailable";

export type LineAutoBindingResult = {
  httpStatus: number;
  body: {
    ok: boolean;
    status: LineAutoBindingStatus;
    error_code?: string;
  };
};

export type AutoBindingLink = {
  organizationId: string | null;
  customerId: string | null;
  verifiedAt: string | null;
};

export type AutoBindingCustomerState = "active" | "inactive" | "missing";

export type AutoBindingBindingState = {
  verified: boolean;
  status: string | null;
  confirmedAt: string | null;
  boundAt: string | null;
  unboundAt: string | null;
  blockedAt: string | null;
  customerUuid: string | null;
  organizationAppId: string | null;
};

export type LineAutoBindingDeps = {
  /** POST form to LINE ID-token verify; returns parsed JSON or null. */
  verifyIdToken(input: {
    idToken: string;
    clientId: string;
    nonce: string;
  }): Promise<Record<string, unknown> | null>;
  /** GET LINE profile with the user's access token; user id or null. */
  fetchAccessTokenUserId(accessToken: string): Promise<string | null>;
  loadLinks(subjectHash: string): Promise<AutoBindingLink[] | null>;
  loadOrganizationAppId(organizationUuid: string): Promise<string | null>;
  /**
   * Customer lifecycle in the organization: "active" (status ACTIVE),
   * "inactive" (row exists, e.g. ARCHIVED), "missing" (no such row), or
   * null when the lookup itself failed.
   */
  loadCustomerState(
    organizationUuid: string,
    customerId: string,
  ): Promise<AutoBindingCustomerState | null>;
  loadBindings(
    subjectHash: string,
  ): Promise<AutoBindingBindingState[] | null>;
  /**
   * Friendship via the organization's Messaging credentials.
   * true = friend, false = not friend/blocked, null = cannot verify.
   */
  checkOfficialAccountFriend(input: {
    organizationAppId: string;
    lineUserId: string;
  }): Promise<boolean | null>;
  encryptLineUserId(
    lineUserId: string,
  ): { cipher: string; keyId: string } | null;
  rpcBind(params: {
    p_organization_id: string;
    p_location_id: null;
    p_customer_id: string;
    p_line_user_id_cipher: string;
    p_line_user_id_hint: string;
    p_line_user_id_hash: string;
    p_key_id: string;
  }): Promise<Record<string, unknown> | null>;
  now?: () => number;
  /**
   * Optional non-secret pin: when set (LINE_LOGIN_CHANNEL_ID on the
   * backend), the ID token audience must equal it. When unset, security
   * still rests on the provider-scoped subject matching an existing
   * verified link hash plus the Messaging friendship check.
   */
  expectedLoginChannelId?: string | null;
};

const LINE_USER_ID = /^U[0-9a-f]{32}$/i;
const MAX_ID_TOKEN_AGE_MS = 10 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;

const CONFLICT_ERROR_CODES = new Set([
  "line_already_bound_other_customer",
  "customer_already_bound_other_line",
  "customer_has_pending_binding",
  "pending_rebind_conflict",
  "customer_not_found",
]);

function result(
  httpStatus: number,
  status: LineAutoBindingStatus,
  errorCode?: string,
): LineAutoBindingResult {
  return {
    httpStatus,
    body: {
      ok: status === "bound" || status === "already_bound",
      status,
      ...(errorCode ? { error_code: errorCode } : {}),
    },
  };
}

export function lineSubjectHash(subject: string): string {
  return createHash("sha256").update(subject.trim(), "utf8").digest("hex");
}

/** Read aud from the unverified payload only to call LINE verify. */
export function unverifiedIdTokenAudience(idToken: string): string | null {
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1]!, "base64url").toString("utf8"),
    ) as { aud?: unknown };
    const aud = typeof payload.aud === "string" ? payload.aud.trim() : "";
    return /^[0-9]{5,20}$/.test(aud) ? aud : null;
  } catch {
    return null;
  }
}

export function validateVerifiedIdTokenClaims(
  claims: Record<string, unknown> | null,
  input: { clientId: string; nonce: string; nowMs: number },
): string | null {
  if (!claims) return null;
  if (claims.iss !== "https://access.line.me") return null;
  if (claims.aud !== input.clientId) return null;
  if (claims.nonce !== input.nonce) return null;
  const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (!LINE_USER_ID.test(sub)) return null;
  const exp = typeof claims.exp === "number" ? claims.exp * 1000 : NaN;
  const iat = typeof claims.iat === "number" ? claims.iat * 1000 : NaN;
  if (!Number.isFinite(exp) || exp <= input.nowMs) return null;
  if (!Number.isFinite(iat)) return null;
  if (iat < input.nowMs - MAX_ID_TOKEN_AGE_MS) return null;
  if (iat > input.nowMs + MAX_CLOCK_SKEW_MS) return null;
  return sub;
}

function millis(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isCurrentVerifiedBinding(row: AutoBindingBindingState): boolean {
  return (
    row.verified === true &&
    row.status === "active" &&
    millis(row.confirmedAt) !== null &&
    millis(row.boundAt) !== null &&
    !row.unboundAt &&
    !row.blockedAt
  );
}

type Decision =
  | { action: "already_bound" }
  | { action: "bind"; customerId: string }
  | {
      action: "identity_unmapped";
      reason: "no_link" | "customer_inactive" | "customer_missing";
    }
  | { action: "conflict" };

export function currentVerifiedBindings(
  bindings: AutoBindingBindingState[],
): AutoBindingBindingState[] {
  return bindings.filter(isCurrentVerifiedBinding);
}

export function decideCustomerAutoBinding(input: {
  organizationUuid: string;
  organizationAppId: string;
  links: AutoBindingLink[];
  bindings: AutoBindingBindingState[];
  /** State of the verified link's customer; null = lookup failed. */
  customerState: AutoBindingCustomerState | null;
  /**
   * State of the current binding's customer when it differs from the
   * link's customer; null = lookup failed or not applicable.
   */
  bindingCustomerState: AutoBindingCustomerState | null;
}): Decision {
  const current = currentVerifiedBindings(input.bindings);
  const verifiedLinks = input.links.filter((link) => Boolean(link.verifiedAt));
  if (verifiedLinks.length > 1) return { action: "conflict" };
  const link = verifiedLinks.length === 1 ? verifiedLinks[0]! : null;
  if (
    link &&
    (link.organizationId !== input.organizationUuid || !link.customerId)
  ) {
    return { action: "conflict" };
  }
  if (current.length > 1) return { action: "conflict" };
  if (current.length === 1) {
    const binding = current[0]!;
    if (
      binding.organizationAppId !== input.organizationAppId ||
      !binding.customerUuid
    ) {
      return { action: "conflict" };
    }
    if (link && link.customerId === binding.customerUuid) {
      if (input.customerState === "active") return { action: "already_bound" };
      if (input.customerState === "inactive") {
        return { action: "identity_unmapped", reason: "customer_inactive" };
      }
      if (input.customerState === "missing") {
        return { action: "identity_unmapped", reason: "customer_missing" };
      }
      return { action: "conflict" };
    }
    if (link) {
      // The verified link points at a different customer than the current
      // store-confirmed binding. Only a stale link to an archived/missing
      // record may yield to a binding on an ACTIVE customer (the in-store
      // code re-bind path); two live identities stay a conflict and are
      // never overwritten or merged by name/phone/email guessing.
      if (
        (input.customerState === "inactive" ||
          input.customerState === "missing") &&
        input.bindingCustomerState === "active"
      ) {
        return { action: "already_bound" };
      }
      return { action: "conflict" };
    }
    return { action: "already_bound" };
  }
  if (!link || !link.customerId) {
    return { action: "identity_unmapped", reason: "no_link" };
  }
  if (
    input.bindings.some(
      (row) => Boolean(row.blockedAt) || row.status === "blocked",
    )
  ) {
    return { action: "conflict" };
  }
  if (input.customerState === "inactive") {
    return { action: "identity_unmapped", reason: "customer_inactive" };
  }
  if (input.customerState === "missing") {
    return { action: "identity_unmapped", reason: "customer_missing" };
  }
  if (input.customerState !== "active") return { action: "conflict" };
  return { action: "bind", customerId: link.customerId };
}

export async function runLineCustomerAutoBinding(
  rawInput: unknown,
  deps: LineAutoBindingDeps,
): Promise<LineAutoBindingResult> {
  const nowMs = deps.now ? deps.now() : Date.now();
  const input =
    rawInput && typeof rawInput === "object"
      ? (rawInput as Record<string, unknown>)
      : {};
  // Only token proofs are read. Any customerId / organizationId /
  // lineUserId fields in the request are ignored, never trusted.
  const idToken = typeof input.idToken === "string" ? input.idToken.trim() : "";
  const nonce = typeof input.nonce === "string" ? input.nonce.trim() : "";
  const accessToken =
    typeof input.accessToken === "string" ? input.accessToken.trim() : "";
  if (!idToken || !nonce || idToken.length > 4096 || nonce.length > 256) {
    return result(400, "unavailable", "invalid_input");
  }
  if (!accessToken || accessToken.length > 4096) {
    return result(400, "friendship_unknown", "missing_access_token");
  }
  const clientId = unverifiedIdTokenAudience(idToken);
  if (!clientId) return result(401, "unavailable", "invalid_line_token");
  const expected = (deps.expectedLoginChannelId ?? "").trim();
  if (expected && expected !== clientId) {
    return result(401, "unavailable", "invalid_line_token");
  }
  const claims = await deps.verifyIdToken({ idToken, clientId, nonce });
  const subject = validateVerifiedIdTokenClaims(claims, {
    clientId,
    nonce,
    nowMs,
  });
  if (!subject) return result(401, "unavailable", "invalid_line_token");
  const profileUserId = await deps.fetchAccessTokenUserId(accessToken);
  if (!profileUserId || profileUserId.trim() !== subject) {
    return result(401, "unavailable", "line_token_mismatch");
  }

  const subjectHash = lineSubjectHash(subject);
  const links = await deps.loadLinks(subjectHash);
  if (!links) return result(503, "unavailable", "identity_lookup_failed");
  const verifiedLinks = links.filter((link) => Boolean(link.verifiedAt));
  if (verifiedLinks.length === 0) {
    // Old customers without a verified identity link are never guessed.
    return result(200, "identity_unmapped");
  }
  if (verifiedLinks.length > 1 || !verifiedLinks[0]!.organizationId) {
    return result(409, "conflict", "identity_conflict");
  }
  const organizationUuid = verifiedLinks[0]!.organizationId!;
  const organizationAppId =
    await deps.loadOrganizationAppId(organizationUuid);
  if (!organizationAppId) {
    return result(503, "unavailable", "identity_lookup_failed");
  }
  const bindings = await deps.loadBindings(subjectHash);
  if (!bindings) return result(503, "unavailable", "identity_lookup_failed");
  const customerId = verifiedLinks[0]!.customerId;
  const customerState = customerId
    ? await deps.loadCustomerState(organizationUuid, customerId)
    : null;
  if (customerId && customerState === null) {
    return result(503, "unavailable", "identity_lookup_failed");
  }
  const current = currentVerifiedBindings(bindings);
  const bindingCustomerUuid =
    current.length === 1 ? current[0]!.customerUuid : null;
  let bindingCustomerState: AutoBindingCustomerState | null = null;
  if (bindingCustomerUuid && bindingCustomerUuid !== customerId) {
    bindingCustomerState = await deps.loadCustomerState(
      organizationUuid,
      bindingCustomerUuid,
    );
    if (bindingCustomerState === null) {
      return result(503, "unavailable", "identity_lookup_failed");
    }
  }
  const decision = decideCustomerAutoBinding({
    organizationUuid,
    organizationAppId,
    links,
    bindings,
    customerState,
    bindingCustomerState,
  });
  if (decision.action === "already_bound") {
    return result(200, "already_bound");
  }
  if (decision.action === "identity_unmapped") {
    // Explicit store-code guidance trigger: the member site shows the
    // in-store binding code flow for identity_unmapped. The error_code
    // only distinguishes a stale archived/missing link for diagnosis.
    return decision.reason === "no_link"
      ? result(200, "identity_unmapped")
      : result(
          200,
          "identity_unmapped",
          decision.reason === "customer_inactive"
            ? "identity_customer_inactive"
            : "identity_customer_missing",
        );
  }
  if (decision.action === "conflict") {
    return result(409, "conflict", "identity_conflict");
  }

  const friend = await deps.checkOfficialAccountFriend({
    organizationAppId,
    lineUserId: subject,
  });
  if (friend === null) return result(200, "friendship_unknown");
  if (!friend) return result(200, "not_friend");

  const encrypted = deps.encryptLineUserId(subject);
  if (!encrypted) return result(503, "unavailable", "encryption_unavailable");
  const rpc = await deps.rpcBind({
    p_organization_id: organizationAppId,
    p_location_id: null,
    p_customer_id: decision.customerId,
    p_line_user_id_cipher: encrypted.cipher,
    p_line_user_id_hint: "••••" + subject.slice(-4),
    p_line_user_id_hash: subjectHash,
    p_key_id: encrypted.keyId,
  });
  if (!rpc) return result(503, "unavailable", "binding_unavailable");
  if (rpc.ok === true) {
    return result(200, rpc.already_bound === true ? "already_bound" : "bound");
  }
  const errorCode =
    typeof rpc.error_code === "string" ? rpc.error_code : "binding_unavailable";
  if (CONFLICT_ERROR_CODES.has(errorCode)) {
    return result(409, "conflict", errorCode);
  }
  return result(503, "unavailable", errorCode);
}

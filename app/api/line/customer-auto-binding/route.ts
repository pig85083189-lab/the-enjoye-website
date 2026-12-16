import { NextRequest, NextResponse } from "next/server";
import { handleLineCustomerAutoBinding } from "@/lib/line/automations/customer-auto-binding-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };
const MAX_BODY_BYTES = 16384;

/**
 * Member-site server -> backend LINE auto-binding.
 * Body: { idToken, nonce, accessToken } (fresh LINE Login proofs only).
 * Customer, organization and LINE user id are derived on this backend;
 * any such fields in the request are ignored. The response contains only
 * a status and optional error_code, never a plaintext LINE user id.
 */
/**
 * Read-only reachability probe for the member site. Returns no data
 * and writes nothing; reaching this handler at all proves Vercel
 * Deployment Protection (SSO) let the server-to-server call through
 * (a blocked call gets a 401 HTML page before routing). The member
 * profile uses it to show "system not connected (backend_sso_blocked)"
 * instead of silently failing every login.
 */
export async function GET() {
  return NextResponse.json(
    { ok: true, status: "ready", service: "line-customer-auto-binding" },
    { status: 200, headers },
  );
}

export async function POST(req: NextRequest) {
  const raw = await req.text().catch(() => "");
  if (!raw || raw.length > MAX_BODY_BYTES) {
    return NextResponse.json(
      { ok: false, status: "unavailable", error_code: "invalid_input" },
      { status: 400, headers },
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json(
      { ok: false, status: "unavailable", error_code: "invalid_input" },
      { status: 400, headers },
    );
  }
  const result = await handleLineCustomerAutoBinding(body);
  return NextResponse.json(result.body, {
    status: result.httpStatus,
    headers,
  });
}

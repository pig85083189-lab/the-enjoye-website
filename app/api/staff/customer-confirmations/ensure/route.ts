import { NextResponse } from "next/server";
import { ensureConfirmationForDraft } from "@/lib/customer-confirmation/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/staff/customer-confirmations/ensure { draftId }
 *
 * For settle paths that complete in the browser via RPC and never pass
 * through /api/staff/commerce/checkout (single package purchase /
 * redemption). The server re-reads the completed Booking transaction
 * and verifies an active checkout-capable staff membership in its
 * organization/location before creating the PENDING confirmation.
 * Best-effort: always 200 with a fixed outcome code for valid input so
 * a confirmation problem never looks like a payment failure.
 */
export async function POST(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return NextResponse.json({ code: "INVALID_ORIGIN" }, { status: 403, headers });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400, headers });
  }
  const draftId =
    body && typeof body === "object" && "draftId" in body
      ? (body as { draftId?: unknown }).draftId
      : null;
  if (typeof draftId !== "string" || !draftId.trim() || draftId.length > 200) {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400, headers });
  }
  const outcome = await ensureConfirmationForDraft(draftId.trim(), {
    verifyStaff: true,
  });
  const log = { outcome: outcome.code, errorCode: outcome.errorCode ?? null };
  if (
    outcome.code === "created" ||
    outcome.code === "recreated" ||
    outcome.code === "existing" ||
    outcome.code === "disabled"
  ) {
    console.log("[customer-confirmations/ensure] outcome", log);
  } else {
    console.error("[customer-confirmations/ensure] outcome", log);
  }
  return NextResponse.json(
    {
      customerConfirmation: {
        outcome: outcome.code,
        errorCode: outcome.errorCode ?? null,
      },
    },
    { headers },
  );
}

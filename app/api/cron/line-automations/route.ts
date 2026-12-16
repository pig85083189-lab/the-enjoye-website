import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { runCustomerCareAutomations } from "@/lib/line/automations/customer-care-server";
import { CUSTOMER_CARE_PUSH_ORG_ENV } from "@/lib/line/automations/customer-care";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET ?? "";
  const actual = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return NextResponse.json({ ok: false }, { status: 401, headers });
  }
  const organizationId = (process.env[CUSTOMER_CARE_PUSH_ORG_ENV] ?? "").trim();
  if (!organizationId) {
    // Preview mode: no org configured for customer-care push, nothing sent.
    return NextResponse.json(
      { ok: true, status: "disabled", attempted: 0 },
      { headers },
    );
  }
  // Every minute: birthday / holiday / satisfaction / coupon-expiry
  // sends that are due now. Env gate + rule switches fail closed inside.
  const result = await runCustomerCareAutomations(organizationId);
  return NextResponse.json(result, {
    status: result.ok ? 200 : 503,
    headers,
  });
}

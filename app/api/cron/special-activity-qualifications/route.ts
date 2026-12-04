import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const expected = Buffer.from("Bearer " + (secret ?? ""));
  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  if (!secret || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const db = createBeautyOsFinanceClient();
  if (!db) return NextResponse.json({ error: "DATABASE_UNAVAILABLE" }, { status: 503 });
  const result = await db.rpc("special_activity_checkout_batch", { p_org: "62bd49b6-a4c3-4da1-b53e-4746923685f1" });
  if (result.error) {
    console.error("Special activity checkout sweep failed", { code: result.error.code });
    return NextResponse.json({ error: "QUALIFICATION_UNAVAILABLE" }, { status: 503 });
  }
  const { busy, evaluated, granted, adjusted } = result.data ?? {};
  console.info("Special activity checkout sweep completed", {
    busy: busy === true,
    evaluated: Number(evaluated) || 0,
    granted: Number(granted) || 0,
    adjusted: Number(adjusted) || 0,
  });
  return NextResponse.json({ result: result.data }, { headers: { "Cache-Control": "no-store" } });
}

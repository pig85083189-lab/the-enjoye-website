import { reconcileActivityCourseWallet } from "@/lib/commerce/activity-course-wallet-checkout";
import { reconcileTreatmentAwardReceipts } from "@/lib/commerce/special-activity-treatment-checkout";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { courseBookingCatalog } from "@/lib/course-cms/access";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";

async function syncBooking(db: NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>) {
  const targets = await db.rpc("special_activity_booking_targets", { p_org: org });
  if (targets.error) return false;
  const { activeSince, refresh } = targets.data ?? {};
  if (!activeSince && !refresh?.length) return true;
  const booking = courseBookingCatalog();
  if (!booking) return false;
  const checkedAt = new Date().toISOString();
  const reads = [];
  if (refresh?.length) reads.push(booking.rpc("special_activity_booking_receipts", {p_since: null,p_ids: refresh}));
  if (activeSince) {
    for (const offset of [0,60,120,180])
      reads.push(booking.rpc("special_activity_booking_receipts", {p_since: activeSince,p_offset: offset}));
  }
  let complete = true;
  for (const result of await Promise.all(reads)) {
    if (result.error || !Array.isArray(result.data)) { complete = false; continue; }
    if (!result.data.length) continue;
    const save = await db.rpc("special_activity_record_booking_evidence", {
      p_org: org,p_receipts: result.data,p_checked_at: checkedAt,
    });
    if (save.error) complete = false;
  }
  return complete;
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const expected = Buffer.from("Bearer " + (secret ?? ""));
  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  if (!secret || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const db = createBeautyOsFinanceClient();
  if (!db) return NextResponse.json({ error: "DATABASE_UNAVAILABLE" }, { status: 503 });
  const bookingSynced = await syncBooking(db);
  const awardsSynced = process.env.SPECIAL_ACTIVITY_TREATMENT_CHECKOUT_ENABLED !== "true"
    || await reconcileTreatmentAwardReceipts();
  const walletSynced = await reconcileActivityCourseWallet().catch(()=>false);
  const result = await db.rpc("special_activity_checkout_batch", { p_org: org });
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
  return NextResponse.json({ result: result.data, bookingSynced, walletSynced }, { status: bookingSynced && awardsSynced ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}

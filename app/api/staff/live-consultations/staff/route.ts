import { NextResponse } from "next/server";
import { staffConsultationContext } from "@/lib/live-consultation/server";
import { readConsultationRoster } from "@/lib/live-consultation/staff-roster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };

export async function GET() {
  const ctx = await staffConsultationContext();
  if (!ctx?.manager) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403, headers });
  try {
    return NextResponse.json({ staff: await readConsultationRoster() }, { headers });
  } catch {
    return NextResponse.json({ error: "UNAVAILABLE" }, { status: 503, headers });
  }
}

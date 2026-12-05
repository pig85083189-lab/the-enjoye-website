import { courseBookingCatalog, COURSE_BOOKING_ORG } from "@/lib/course-cms/access";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { idPattern } from "@/lib/special-activities/qualification";

export const dynamic = "force-dynamic";
const activityId = "1f394965-143c-4c0d-a24c-74ba09ecd90b";
const reply = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function context() {
  const auth = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (auth.status !== "ok" || !auth.membership.isActive || !["OWNER", "MANAGER"].includes(auth.membership.role)) {
    return reply({ error: "無操作權限" }, 403);
  }
  const db = createBeautyOsFinanceClient();
  const booking = courseBookingCatalog();
  if (!db || !booking) return reply({ error: "正式課程資料暫時無法使用" }, 503);
  return { db, booking, actor: auth.membership.id };
}

export async function GET() {
  const ctx = await context();
  if (ctx instanceof Response) return ctx;
  const [catalog, draft] = await Promise.all([
    ctx.booking.from("services").select("id,name").eq("organization_id", COURSE_BOOKING_ORG)
      .eq("is_active", true).order("name").order("id").limit(1000),
    ctx.db.from("course_bag_award_drafts").select("courses").eq("activity_id", activityId).maybeSingle(),
  ]);
  if (catalog.error || draft.error || catalog.data.length >= 1000) return reply({ error: "課程或草稿無法完整讀取" }, 503);
  return reply({ choices: catalog.data, selected: draft.data?.courses ?? [] });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "來源驗證失敗" }, 403);
  const ctx = await context();
  if (ctx instanceof Response) return ctx;
  const raw = await request.text();
  if (raw.length > 5000) return reply({ error: "課程資料過大" }, 413);
  let ids: unknown;
  try { ids = JSON.parse(raw)?.courseIds; } catch { return reply({ error: "資料格式錯誤" }, 400); }
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
    ids.some(id => typeof id !== "string" || !idPattern.test(id)) || new Set(ids).size !== ids.length) {
    return reply({ error: "請複選有效課程" }, 400);
  }
  const courses = await ctx.booking.from("services").select("id,name").eq("organization_id", COURSE_BOOKING_ORG)
    .eq("is_active", true).in("id", ids).order("id");
  if (courses.error) return reply({ error: "正式課程暫時無法驗證" }, 503);
  if (courses.data.length !== ids.length) return reply({ error: "選取的課程已失效，請重新讀取" }, 409);
  const saved = await ctx.db.from("course_bag_award_drafts").upsert({
    activity_id: activityId, courses: courses.data, updated_by: ctx.actor, updated_at: new Date().toISOString(),
  });
  return saved.error ? reply({ error: "草稿尚未儲存" }, 503) : reply({ saved: true });
}

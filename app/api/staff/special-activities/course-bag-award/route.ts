import { courseBookingCatalog, COURSE_BOOKING_ORG } from "@/lib/course-cms/access";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { idPattern } from "@/lib/special-activities/qualification";

export const dynamic = "force-dynamic";
const prices = [1440,1340,1240,1140];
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
    ctx.db.from("course_bag_award_drafts").select("courses,purchase_rules").eq("activity_id", activityId).maybeSingle(),
  ]);
  if (catalog.error || draft.error || catalog.data.length >= 1000) return reply({ error: "課程或草稿無法完整讀取" }, 503);
  return reply({ choices: catalog.data, selected: draft.data?.courses ?? [], purchaseRules: draft.data?.purchase_rules ?? null });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "來源驗證失敗" }, 403);
  const ctx = await context();
  if (ctx instanceof Response) return ctx;
  const raw = await request.text();
  if (raw.length > 5000) return reply({ error: "課程資料過大" }, 413);
  let input;
  try { input = JSON.parse(raw); } catch { return reply({ error: "資料格式錯誤" }, 400); }
  if (input?.action === "prepare") {
    const draft = await ctx.db.from("course_bag_award_drafts").select("courses").eq("activity_id", activityId).maybeSingle();
    if (draft.error) return reply({ error: "草稿暫時無法讀取" }, 503);
    if (!draft.data || !Array.isArray(draft.data.courses) || !draft.data.courses.length) return reply({ error: "請先儲存適用課程" }, 409);
    const expected = draft.data.courses as { id: string; name: string }[];
    const current = await ctx.booking.from("services").select("id,name").eq("organization_id", COURSE_BOOKING_ORG)
      .eq("is_active", true).in("id", expected.map(course => course.id));
    if (current.error) return reply({ error: "正式課程暫時無法驗證" }, 503);
    if (expected.length !== current.data.length || expected.some(course => !current.data.some(row => row.id === course.id && row.name === course.name))) {
      return reply({ error: "正式課程清單已更新，請重新儲存草稿" }, 409);
    }
    const prepared = await ctx.db.rpc("course_bag_prepare_release_candidate", {
      p_actor: ctx.actor, p_courses: expected,
    });
    return prepared.error ? reply({ error: "未能鎖定待審版本，請核對課程、資格規則及正式獎池" }, 409)
      : reply({ candidate: prepared.data });
  }
  const ids: unknown = input?.courseIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
    ids.some(id => typeof id !== "string" || !idPattern.test(id)) || new Set(ids).size !== ids.length) {
    return reply({ error: "請複選有效課程" }, 400);
  }
  const courses = await ctx.booking.from("services").select("id,name").eq("organization_id", COURSE_BOOKING_ORG)
    .eq("is_active", true).in("id", ids).order("id");
  if (courses.error) return reply({ error: "正式課程暫時無法驗證" }, 503);
  if (courses.data.length !== ids.length) return reply({ error: "選取的課程已失效，請重新讀取" }, 409);
  const rules = input?.purchaseRules;
  if (rules !== undefined && (!rules || typeof rules !== "object" || Object.keys(rules).length !== prices.length ||
      prices.some(price => !Number.isInteger(rules[price]?.limit) || rules[price].limit < 1 ||
        rules[price].limit > 999999999 || !["once","cumulative"].includes(rules[price]?.mode))))
    return reply({ error: "請輸入每個獎項的有效堂數與購買方式" }, 400);
  const saved = await ctx.db.from("course_bag_award_drafts").upsert({
    activity_id: activityId, courses: courses.data, ...(rules===undefined?{}:{purchase_rules:rules}), updated_by: ctx.actor, updated_at: new Date().toISOString(),
  });
  return saved.error ? reply({ error: "草稿尚未儲存" }, 503) : reply({ saved: true });
}

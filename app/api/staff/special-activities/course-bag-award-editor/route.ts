import { courseBookingCatalog, COURSE_BOOKING_ORG } from "@/lib/course-cms/access";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { idPattern } from "@/lib/special-activities/qualification";

export const dynamic = "force-dynamic";

const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function context() {
  const auth = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (auth.status !== "ok" || !auth.membership.isActive || !["OWNER", "MANAGER"].includes(auth.membership.role))
    return reply({ error: "無操作權限" }, 403);
  const db = createBeautyOsFinanceClient();
  const booking = courseBookingCatalog();
  if (!db || !booking) return reply({ error: "正式課程資料暫時無法使用" }, 503);
  return { db, booking, actor: auth.membership.id, canApprove: auth.membership.role === "OWNER" };
}

type Context = Exclude<Awaited<ReturnType<typeof context>>, Response>;
async function readEditor(ctx: Context) {
  return ctx.db.rpc("course_bag_custom_award_editor", { p_action: "read", p_actor: ctx.actor });
}
async function readCatalog(ctx: Context) {
  return ctx.booking.from("services").select("id,name").eq("organization_id", COURSE_BOOKING_ORG)
    .eq("is_active", true).order("name").order("id").limit(1000);
}

export async function GET() {
  const ctx = await context();
  if (ctx instanceof Response) return ctx;
  const [catalog, editor] = await Promise.all([readCatalog(ctx), readEditor(ctx)]);
  if (catalog.error || editor.error || catalog.data.length >= 1000)
    return reply({ error: "課程或草稿無法完整讀取" }, 503);
  return reply({ ...editor.data, courses: catalog.data, canApprove: ctx.canApprove });
}

const errors: Record<string, string> = {
  course_bag_editor_stale: "草稿已變更，請重新讀取後再操作。",
  course_bag_editor_lock_required: "請先鎖定已儲存的草稿。",
  course_bag_editor_pause_required: "核准新版本前，請先到活動總覽暫停販售。",
  course_bag_editor_stock_limit: "新獎池超過尚可發行的數量，或有舊交易尚待核對。",
  course_bag_rule_changed: "資格規則已更新，請重新儲存並鎖定草稿。",
  course_bag_editor_award_invalid: "請檢查各獎項的價格、庫存、購買上限及方式。",
  course_bag_editor_courses_invalid: "請為每個獎項選擇有效的適用課程。",
};

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return reply({ error: "來源驗證失敗" }, 403);
  const ctx = await context();
  if (ctx instanceof Response) return ctx;
  let input;
  try {
    const raw = await request.text();
    if (raw.length > 100_000) return reply({ error: "資料過大" }, 413);
    input = JSON.parse(raw);
  } catch {
    return reply({ error: "資料格式錯誤" }, 400);
  }
  const action = input?.action;
  const revision = input?.revision;
  if (!["save", "lock", "approve"].includes(action) ||
      (revision !== null && (typeof revision !== "string" || !idPattern.test(revision))))
    return reply({ error: "操作格式錯誤" }, 400);
  if (action === "approve" && (!ctx.canApprove || input.confirmed !== true))
    return reply({ error: "須由主管明確確認核准" }, 403);

  const submitted = action === "save" ? input.settings : null;
  const current = action === "save" ? null : await readEditor(ctx);
  if (current?.error) return reply({ error: "無法讀取已儲存的草稿" }, 503);
  if (current && current.data.revision !== revision) return reply({ error: errors.course_bag_editor_stale }, 409);
  const settings = current?.data.settings ?? submitted;
  if (!settings || typeof settings.title !== "string" || typeof settings.subtitle !== "string" ||
      !Array.isArray(settings.awards) || settings.awards.length < 1 || settings.awards.length > 12)
    return reply({ error: "請填寫標題及優惠項目" }, 400);
  const catalog = await readCatalog(ctx);
  if (catalog.error || catalog.data.length >= 1000) return reply({ error: "正式課程無法完整驗證" }, 503);
  const courseNames = new Map(catalog.data.map(row => [row.id, row.name]));
  const awards = [];
  for (const award of settings.awards) {
    if (!Array.isArray(award?.courses) || award.courses.length < 1 || award.courses.length > 100)
      return reply({ error: errors.course_bag_editor_courses_invalid }, 400);
    const courses = [];
    for (const course of award.courses) {
      const name = courseNames.get(course?.id);
      if (!name || (action !== "save" && name !== course.name))
        return reply({ error: "正式課程已變更，請重新讀取並儲存草稿。" }, 409);
      courses.push({ id: course.id, name });
    }
    awards.push({
      awardId: award.awardId,
      name: typeof award.name === "string" ? award.name.trim() : "",
      coursePrice: award.coursePrice,
      initialStock: award.initialStock,
      purchaseRule: { mode: award.purchaseRule?.mode, limit: award.purchaseRule?.limit },
      courses,
    });
  }
  const result = await ctx.db.rpc("course_bag_custom_award_editor", {
    p_action: action, p_actor: ctx.actor, p_revision: revision,
    p_settings: { title: settings.title.trim(), subtitle: settings.subtitle.trim(), drawDays: settings.drawDays, awards },
  });
  if (result.error) {
    const message = errors[result.error.message];
    return reply({ error: message ?? "優惠設定暫時無法更新" }, message ? 409 : 503);
  }
  return reply(result.data);
}

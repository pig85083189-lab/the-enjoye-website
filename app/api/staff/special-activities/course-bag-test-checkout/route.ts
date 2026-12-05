import { courseBookingCatalog, COURSE_BOOKING_ORG } from "@/lib/course-cms/access";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { idPattern } from "@/lib/special-activities/qualification";

export const dynamic = "force-dynamic";
const reply = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
const id = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);

async function authorize() {
  const auth = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (auth.status !== "ok" || !auth.membership.isActive || !["OWNER", "MANAGER"].includes(auth.membership.role)) {
    return reply({ error: "無測試結帳權限" }, 403);
  }
  const db = createBeautyOsFinanceClient();
  const booking = courseBookingCatalog();
  if (!db || !booking) return reply({ error: "測試資料暫時無法讀取" }, 503);
  return { db, booking, staff: auth.membership.id };
}

export async function GET(request: Request) {
  const scope = await authorize();
  if (scope instanceof Response) return scope;
  const member = new URL(request.url).searchParams.get("member");
  if (!id(member)) return reply({ error: "請選擇指定測試會員" }, 400);
  const [awards, courses] = await Promise.all([
    scope.db.rpc("course_bag_test_checkout_read", { p_member: member }),
    scope.booking.from("services").select("id,name,price_minor").eq("organization_id", COURSE_BOOKING_ORG)
      .eq("is_active", true).order("name").order("id").limit(1000),
  ]);
  if (awards.error || courses.error || courses.data.length >= 1000) return reply({ error: "測試優惠或課程暫時無法讀取" }, 503);
  return reply({ awards: awards.data, courses: courses.data });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "來源驗證失敗" }, 403);
  const scope = await authorize();
  if (scope instanceof Response) return scope;
  const raw = await request.text();
  if (raw.length > 2048) return reply({ error: "測試資料過大" }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return reply({ error: "測試資料格式錯誤" }, 400); }
  if (!body || !id(body.member) || !id(body.course) || !id(body.award) || !id(body.requestId)
    || !Number.isSafeInteger(body.extra) || body.extra < 0 || body.extra > 1000000
    || body.simulationConfirmed !== true) return reply({ error: "請確認測試優惠、課程及模擬付款" }, 400);
  const course = await scope.booking.from("services").select("name,price_minor").eq("organization_id", COURSE_BOOKING_ORG)
    .eq("is_active", true).eq("id", body.course).maybeSingle();
  if (course.error) return reply({ error: "正式課程價格暫時無法驗證" }, 503);
  if (!course.data || !Number.isSafeInteger(course.data.price_minor) || course.data.price_minor <= 0) {
    return reply({ error: "課程目前無可用價格" }, 409);
  }
  const result = await scope.db.rpc("course_bag_test_checkout_pay", {
    p_request: body.requestId, p_award: body.award, p_member: body.member, p_course: body.course,
    p_course_name: course.data.name, p_regular: course.data.price_minor, p_extra: body.extra, p_actor: scope.staff,
  });
  if (result.error) {
    const errors: Record<string,string> = {
      course_bag_test_award_unavailable: "此會員沒有這份測試優惠",
      course_bag_test_award_used: "這份測試優惠已核銷",
      course_bag_test_checkout_conflict: "測試交易內容已變更",
      course_bag_test_checkout_invalid: "請核對原價及測試金額",
    };
    const message = errors[result.error.message];
    return reply({ error: message || "測試付款結果待確認，請用同一編號重試" }, message ? 409 : 503);
  }
  return reply({ simulated: true, receipt: result.data });
}

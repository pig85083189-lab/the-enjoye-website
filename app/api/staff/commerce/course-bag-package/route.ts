import { readCourseBagCheckoutScope } from "@/lib/commerce/course-bag-checkout-quote";
import { validatePackageSaleTenders } from "@/lib/commerce/package-sale-tender-validation";
import { idPattern } from "@/lib/special-activities/qualification";

const enabled = () => process.env.COURSE_BAG_FORMAL_PACKAGE_PURCHASE_ENABLED === "true"
  && process.env.BEAUTY_OS_PACKAGE_FINANCE_BRIDGE_ENABLED === "1";
const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const isId = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);
const bookingOrg = "f59c48df-68d1-4718-822c-f03e21aa5d9d";

export async function GET(request: Request) {
  if (!enabled()) return reply({ available: false }, 404);
  const scope = await readCourseBagCheckoutScope(new URL(request.url).searchParams.get("draft"), true);
  if (scope instanceof Response) return scope;
  const rights = await scope.finance.rpc("course_bag_member_package_rights", { p_member: scope.customer });
  if (rights.error || !Array.isArray(rights.data?.records)) return reply({ error: "暫時無法讀取福袋權益" }, 503);
  return reply({ awards: rights.data.records
    .filter((award: { remainingPurchaseSessions: number | null }) => (award.remainingPurchaseSessions ?? 0) > 0)
    .map(({ purchaseId, awardPosition, prizeName, unitPrice, paidSessions, purchaseMode, remainingPurchaseSessions, courses }: {
      purchaseId: string; awardPosition: number; prizeName: string; unitPrice: number;
      paidSessions: number; purchaseMode: "once" | "cumulative"; remainingPurchaseSessions: number; courses: { id: string; name: string }[];
    }) => ({ purchaseId, awardPosition, prizeName, unitPrice, paidSessions, purchaseMode, remainingPurchaseSessions, courses })) });
}

export async function POST(request: Request) {
  if (!enabled()) return reply({ available: false }, 404);
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "來源驗證失敗" }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
    return reply({ error: "請使用 JSON" }, 415);
  let body: Record<string, unknown>;
  try {
    const input: unknown = await request.json();
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
    body = input as Record<string, unknown>;
  } catch {
    return reply({ error: "請求格式錯誤" }, 400);
  }
  const { draft, requestId, purchaseId, position, courseId, sessions, amount } = body;
  if (!isId(requestId) || !isId(purchaseId) || !isId(courseId) ||
      typeof position !== "number" || !Number.isSafeInteger(position) || position < 1 ||
      typeof sessions !== "number" || !Number.isSafeInteger(sessions) || sessions < 1 || sessions > 999999999 ||
      typeof amount !== "number") return reply({ error: "請確認福袋、課程及購買堂數" }, 400);

  let payments;
  try {
    payments = validatePackageSaleTenders(body.payments, amount)
      .map((payment, index) => ({ ...payment, id: requestId + ":tender:" + index }));
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : "付款資料無效" }, 400);
  }
  const scope = await readCourseBagCheckoutScope(draft, true);
  if (scope instanceof Response) return scope.ok ? reply({ error: "無法確認結帳會員" }, 409) : scope;
  const actor = scope.actor.membership.authUserId;
  if (!actor) return reply({ error: "沒有結帳權限" }, 403);
  const course = await scope.booking.from("services").select("app_id")
    .eq("id", courseId).eq("organization_id", bookingOrg).maybeSingle();
  if (course.error) return reply({ error: "暫時無法核對課程" }, 503);
  if (!course.data?.app_id) return reply({ error: "無法確認指定課程" }, 409);

  const payment = await scope.finance.rpc("course_bag_settle_finance_package", {
    p_request: requestId, p_purchase: purchaseId, p_position: position,
    p_member: scope.customer, p_booking_customer: scope.row.customer_id, p_course: courseId, p_course_app_id: course.data.app_id,
    p_sessions: sessions, p_actor: actor, p_location_app_id: scope.locationAppId, p_payments: payments,
  });
  if (payment.error) {
    if (payment.error.code === "P0001" && [
      "course_bag_package_quota_exceeded", "course_bag_award_unavailable",
      "course_bag_package_rule_unavailable", "course_bag_package_amount_changed", "course_bag_package_invalid_price",
    ].includes(payment.error.message))
      return reply({ error: "本次請求被財務庫拒絕。請核對課程、額度、金額及交易內容。", rejected: true }, 409);
    return reply({ error: "付款結果待確認，請重送原請求確認結果。" }, 503);
  }
  if (!payment.data?.receiptId || !payment.data?.packageId)
    return reply({ error: "付款結果待確認，請重送原請求確認結果。" }, 503);
  return reply({ purchase: payment.data });
}

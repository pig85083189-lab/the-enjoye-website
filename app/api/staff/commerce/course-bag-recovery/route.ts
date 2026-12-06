import { recoverCourseBagCheckout } from "@/lib/commerce/course-bag-checkout-recovery";
import { idPattern } from "@/lib/special-activities/qualification";

const reply = (body: object, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const isId = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);

export async function POST(request: Request) {
  if (process.env.COURSE_BAG_FORMAL_RECOVERY_ENABLED !== "true")
    return reply({ error: "FEATURE_DISABLED" }, 404);
  if (request.headers.get("origin") !== new URL(request.url).origin ||
      !request.headers.get("content-type")?.startsWith("application/json"))
    return reply({ error: "ORIGIN_DENIED" }, 403);

  const raw = await request.text();
  if (raw.length > 1024) return reply({ error: "INVALID_REQUEST" }, 400);
  let checkoutId: unknown;
  let draftId: unknown;
  try {
    ({ checkoutId, draftId } = JSON.parse(raw));
  } catch {
    return reply({ error: "INVALID_REQUEST" }, 400);
  }
  if (!isId(checkoutId) || !isId(draftId)) return reply({error: "INVALID_REQUEST"}, 400);

  return recoverCourseBagCheckout(checkoutId, draftId);
}

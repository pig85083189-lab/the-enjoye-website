import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { createClient } from "@/lib/supabase/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { idPattern } from "@/lib/special-activities/qualification";

const bookingOrg = "f59c48df-68d1-4718-822c-f03e21aa5d9d";
const reply = (body: object, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const isId = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);

export async function POST(request: Request) {
  if (process.env.COURSE_BAG_FORMAL_RECOVERY_ENABLED !== "true")
    return reply({ error: "FEATURE_DISABLED" }, 404);
  if (request.headers.get("origin") !== new URL(request.url).origin ||
      !request.headers.get("content-type")?.startsWith("application/json"))
    return reply({ error: "ORIGIN_DENIED" }, 403);

  const access = await getAuthenticatedStaffMembership({organizationId: "org-the-enjoye"});
  if (access.status !== "ok" || !access.membership.isActive ||
      !["OWNER", "MANAGER"].includes(access.membership.role))
    return reply({error: "FORBIDDEN"}, 403);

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

  // Use the staff-scoped client for the ACL check before reading service-only evidence.
  const booking = await createClient();
  const draft = await booking.from("checkout_drafts").select("id,customer_id,location_id")
    .eq("organization_id", bookingOrg).eq("id", draftId).maybeSingle();
  if (draft.error) return reply({ error: "DRAFT_UNAVAILABLE" }, 503);
  if (!draft.data) return reply({ error: "DRAFT_NOT_FOUND" }, 404);
  const admin = createServiceRoleClient();
  const finance = createBeautyOsFinanceClient();
  if (!admin || !finance) return reply({error: "RECOVERY_UNAVAILABLE"}, 503);
  const location = await admin.from("locations").select("app_id")
    .eq("organization_id", bookingOrg).eq("id", draft.data.location_id).maybeSingle();
  if (location.error || !location.data || !access.membership.locationIds.includes(location.data.app_id))
    return reply({ error: "FORBIDDEN" }, 403);

  const evidence = await admin.rpc("course_bag_read_booking_payment_evidence", {p_checkout: checkoutId});
  if (evidence.error) return reply({error: "EVIDENCE_UNAVAILABLE"}, 503);
  const data = evidence.data;
  if (data?.state === "not_enrolled") return reply({error: "CHECKOUT_NOT_ENROLLED"}, 404);
  if (data?.state !== "confirmed")
    return reply({state: "payment_unconfirmed"}, 409);
  if (data.checkoutId !== checkoutId || data.bookingDraftId !== draftId ||
      data.bookingCustomerId !== draft.data.customer_id || !isId(data.receiptId) ||
      !Number.isSafeInteger(data.amount) || data.amount <= 0 ||
      typeof data.completedAt !== "string" || !Number.isFinite(Date.parse(data.completedAt)))
    return reply({error: "EVIDENCE_MISMATCH"}, 409);

  // Recovery has no payment side effects. If this call fails, the same receipt
  // can be observed again and the held awards remain unavailable elsewhere.
  const result = await finance.rpc("course_bag_recover_verified_checkout", {
    p_checkout: checkoutId, p_draft: draftId, p_booking_customer: data.bookingCustomerId,
    p_receipt: data.receiptId, p_amount: data.amount, p_settled_at: data.completedAt,
  });
  if (result.error || result.data !== data.receiptId)
    return reply({state: "redemption_pending"}, 503);
  return reply({state: "redeemed", receiptId: result.data}, 200);
}

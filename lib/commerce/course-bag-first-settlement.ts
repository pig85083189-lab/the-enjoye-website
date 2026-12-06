import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { readCourseBagCheckoutQuote } from "./course-bag-checkout-quote";
import { getServerStaffAuthUser } from "@/lib/staff-auth/server";
import { idPattern } from "@/lib/special-activities/qualification";

const isId = (x: unknown): x is string => typeof x==="string" && idPattern.test(x);
type Scope = Parameters<NonNullable<Parameters<typeof readCourseBagCheckoutQuote>[1]>>[0];
type Award = { purchaseId:string; position:number; price:number };
type Quote = { originalTotal:number; available:boolean; settlementEnabled:boolean; courses:{id:string;courseId:string;regular:number;awards:Award[]}[] };

export async function settleFirstCourseBagCheckout(
  draftId:string, revision:string, checkoutId:unknown, selections:unknown,
) {
  if (!isId(checkoutId))
    return { status:400 } as const;
  const admin = createServiceRoleClient();
  const finance = createBeautyOsFinanceClient();
  if (!admin || !finance) return { status:503 } as const;

  const booking = await createClient();
  const actor = await getServerStaffAuthUser();
  if (!actor) return {status:403} as const;
  const existing = await admin.from("course_bag_booking_settlement_plans")
    .select("draft_id,actor,expected_total,finance_hold").eq("checkout_id",checkoutId).maybeSingle();
  if (existing.error) return {status:503} as const;
  if (existing.data) {
    const current = await booking.from("checkout_drafts").select("id").eq("app_id",draftId).maybeSingle();
    if (current.error || current.data?.id!==existing.data.draft_id || existing.data.actor!==actor.id)
      return {status:403} as const;
    return settlePreparedCourseBag(booking,admin,finance,checkoutId,existing.data);
  }

  if (!Array.isArray(selections) || selections.length<1 || selections.length>30) return {status:400} as const;
  const scopes: Scope[] = [];
  const response = await readCourseBagCheckoutQuote(draftId, scope => scopes.push(scope));
  if (!response.ok) return {status:response.status};
  const quote = await response.json() as Quote;
  const scope = scopes[0];
  if (!scope || !quote.available || !quote.settlementEnabled || scope.revision!==revision || scope.actor!==actor.id)
    return {status:409} as const;

  const lines = [];
  const prices: Record<string,number> = {};
  const used = new Set<string>();
  let expectedTotal = quote.originalTotal;
  for (const selection of selections) {
    if (!selection || !isId(selection.lineId) || !isId(selection.purchaseId) ||
        !Number.isSafeInteger(selection.position) || Object.hasOwn(prices,selection.lineId))
      return {status:400} as const;
    const course = quote.courses.find(line=>line.id===selection.lineId);
    const award = course?.awards.find(value=>value.purchaseId===selection.purchaseId && value.position===selection.position);
    const awardKey = `${selection.purchaseId}:${selection.position}`;
    if (!course || !award || used.has(awardKey)) return {status:409} as const;
    used.add(awardKey);
    prices[course.id]=award.price;
    expectedTotal += award.price-course.regular;
    lines.push({line_id:course.id,course_id:course.courseId,purchase_id:award.purchaseId,
      award_position:award.position,original_price:course.regular});
  }
  const tenders = await booking.from("checkout_payments").select("method")
    .eq("checkout_draft_id",scope.draft).limit(2);
  if (tenders.error || tenders.data?.length!==1 ||
      !["CASH","CARD","TRANSFER","OTHER"].includes(tenders.data[0].method))
    return {status:409} as const;

  const financeHold = {
    p_checkout:checkoutId,p_draft:scope.draft,p_finance_customer:scope.financeCustomer,
    p_booking_customer:scope.bookingCustomer,p_staff:scope.staff,p_original_total:quote.originalTotal,p_lines:lines,
  };
  const prepared = await admin.from("course_bag_booking_settlement_plans").insert({
    checkout_id:checkoutId,draft_id:scope.draft,customer_id:scope.bookingCustomer,
    actor:scope.actor,draft_version:scope.revision,expected_total:expectedTotal,prices,finance_hold:financeHold,
  });
  if (prepared.error) return {status:503} as const;
  return settlePreparedCourseBag(booking,admin,finance,checkoutId,{
    draft_id:scope.draft,expected_total:expectedTotal,finance_hold:financeHold,
  });
}

async function settlePreparedCourseBag(
  booking: Awaited<ReturnType<typeof createClient>>,
  admin: NonNullable<ReturnType<typeof createServiceRoleClient>>,
  finance: NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>,
  checkoutId:string,
  plan:{ draft_id:string; expected_total:number; finance_hold:Record<string, unknown> },
) {
  const hold = await finance.rpc("course_bag_request_checkout_hold",plan.finance_hold);
  if (hold.error) return {status:503} as const;
  if (hold.data?.state==="rejected") {
    const released = await admin.rpc("course_bag_release_rejected_checkout",{p_checkout:checkoutId});
    return {status:!released.error && released.data===true ? 409 : 503} as const;
  }
  if (hold.data?.state!=="held" || Number(hold.data.total)!==Number(plan.expected_total))
    return {status:503} as const;
  const confirmed = await admin.from("course_bag_booking_settlement_plans")
    .update({hold_confirmed:true}).eq("checkout_id",checkoutId);
  if (confirmed.error) return {status:503} as const;
  const settled = await booking.rpc("course_bag_settle_prepared_checkout",{p_checkout:checkoutId});
  if (settled.error || settled.data?.state!=="confirmed") return {status:503} as const;
  return {status:200, checkoutId, draftId:plan.draft_id} as const;
}

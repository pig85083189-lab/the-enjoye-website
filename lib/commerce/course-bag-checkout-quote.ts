import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { idPattern } from "@/lib/special-activities/qualification";

const bookingOrg = "f59c48df-68d1-4718-822c-f03e21aa5d9d";
const financeOrg = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function readCourseBagCheckoutScope(draftId: unknown, acceptVerifiedSource = false) {
  if (typeof draftId !== "string" || !draftId || draftId.length > 160)
    return reply({ available: false }, 400);

  const actor = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (actor.status !== "ok" || !canCheckout(actor.membership))
    return reply({ available: false }, 403);
  const booking = await createClient();
  const admin = createServiceRoleClient();
  const finance = createBeautyOsFinanceClient();
  if (!admin || !finance) return reply({ available: false }, 503);
  const draft = await booking.from("checkout_drafts")
    .select("id,customer_id,location_id,updated_at,status,currency,package_redemption,discount_total_minor")
    .eq("organization_id",bookingOrg).eq("app_id",draftId).maybeSingle();
  if (draft.error) return reply({ available: false }, 503);
  const row = draft.data;
  if (!row || !["OPEN","READY"].includes(row.status) || row.currency !== "TWD"
      || row.package_redemption || row.discount_total_minor !== 0)
    return reply({ available: false });
  const [location, pair, source, items] = await Promise.all([
    admin.from("locations").select("app_id").eq("organization_id",bookingOrg)
      .eq("id",row.location_id).maybeSingle(),
    finance.from("member_booking_finance_identity_links").select("finance_customer_id")
      .eq("organization_id",financeOrg).eq("booking_organization_id",bookingOrg)
      .eq("booking_customer_id",row.customer_id).is("revoked_at",null).maybeSingle(),
    admin.from("member_line_customer_links").select("line_subject_hash,verified_at")
      .eq("organization_id",bookingOrg).eq("customer_id",row.customer_id).maybeSingle(),
    booking.from("checkout_items").select("id,type,reference_id,quantity,unit_price_minor,line_total_minor,discount_amount_minor")
      .eq("organization_id",bookingOrg).eq("checkout_draft_id",row.id).limit(101),
  ]);
  if (location.error || pair.error || source.error || items.error)
    return reply({ available: false },503);
  if (!location.data || !actor.membership.locationIds.includes(location.data.app_id))
    return reply({ available: false },403);
  if (!source.data?.verified_at || !/^[a-f0-9]{64}$/i.test(source.data.line_subject_hash) || !items.data?.length || items.data.length>100)
    return reply({ available: false });

  let customer = pair.data?.finance_customer_id;
  if (!customer && acceptVerifiedSource) {
    const [sourceLink, previouslyPaired] = await Promise.all([
      finance.from("booking_source_customer_links").select("finance_booking_customer_id")
        .eq("organization_id",financeOrg).eq("source_customer_key",row.customer_id)
        .eq("status","ACTIVE").eq("evidence_kind","LINE_VERIFIED_SESSION").is("revoked_at",null).maybeSingle(),
      finance.from("member_booking_finance_identity_links").select("id")
        .eq("organization_id",financeOrg).eq("booking_organization_id",bookingOrg).eq("booking_customer_id",row.customer_id).limit(1),
    ]);
    if (sourceLink.error || previouslyPaired.error) return reply({ available: false },503);
    if (!previouslyPaired.data?.length) customer = sourceLink.data?.finance_booking_customer_id;
  }
  if (!customer) return reply({ available: false });
  const [destination, current, bookingOwners, legacy, bookingCustomer] = await Promise.all([
    finance.from("member_line_customer_links").select("line_subject_hash,verified_at")
      .eq("organization_id",financeOrg).eq("customer_id",customer).maybeSingle(),
    finance.rpc("customer_line_membership_is_current",{p_organization_id:financeOrg,p_customer_id:customer}),
    admin.from("member_line_customer_links").select("customer_id").eq("organization_id",bookingOrg)
      .eq("line_subject_hash",source.data.line_subject_hash).limit(2),
    admin.from("line_customer_bindings").select("id").eq("organization_id","org-the-enjoye")
      .eq("line_user_id_hash",source.data.line_subject_hash).limit(1),
    admin.from("customers").select("status").eq("organization_id",bookingOrg)
      .eq("id",row.customer_id).maybeSingle(),
  ]);
  if (destination.error || current.error || bookingOwners.error || legacy.error || bookingCustomer.error)
    return reply({ available: false },503);
  if (!destination.data?.verified_at || current.data!==true || bookingCustomer.data?.status!=="ACTIVE" ||
      bookingOwners.data?.length!==1 || bookingOwners.data[0].customer_id!==row.customer_id || legacy.data?.length!==0 ||
      destination.data.line_subject_hash!==source.data.line_subject_hash)
    return reply({ available: false });

  return { actor, booking, finance, row, customer, locationAppId: location.data.app_id, items: items.data };
}

export async function readCourseBagCheckoutQuote(draftId: unknown, bind?: (scope: {
  draft: string; bookingCustomer: string; financeCustomer: string; actor: string; staff: string; revision: string;
}) => void) {
  if (process.env.COURSE_BAG_FORMAL_QUOTE_ENABLED !== "true")
    return reply({ available: false }, 404);
  const scope = await readCourseBagCheckoutScope(draftId);
  if (scope instanceof Response) return scope;
  const { actor, booking, finance, row, customer } = scope;
  const lines = scope.items;
  const services = lines.filter(line=>line.type==="SERVICE");
  if (!services.length || services.some(line=>line.quantity!==1 || !line.reference_id) ||
      lines.some(line=>line.discount_amount_minor!==0 || !Number.isSafeInteger(line.line_total_minor) ||
        line.line_total_minor<0 || line.quantity<=0 || line.unit_price_minor*line.quantity!==line.line_total_minor ||
        (line.type!=="SERVICE" && !(line.type==="CUSTOM" && line.reference_id?.startsWith("booking-addon:")))))
    return reply({ available: false });

  const [awards, courses] = await Promise.all([
    finance.rpc("course_bag_available_checkout_awards",{p_customer:customer}),
    Promise.all(services.map(async line=>{
      const query=booking.from("services").select("id").eq("organization_id",bookingOrg);
      const result=await query.eq(idPattern.test(line.reference_id)?"id":"app_id",line.reference_id).maybeSingle();
      return result.error||!result.data?null:{id:line.id,courseId:result.data.id,regular:line.line_total_minor};
    })),
  ]);
  if (awards.error || !Array.isArray(awards.data) || courses.some(course=>!course))
    return reply({ available: false },503);

  const availableAwards = awards.data as {
    purchase_id: string;
    award_position: number;
    course_price: number;
    courses: unknown;
  }[];
  const quotedCourses = courses.flatMap(course=>course?[{
    ...course,
    awards:availableAwards.filter(award=>award.course_price<=course.regular &&
      Array.isArray(award.courses) && award.courses.some((entry: { id: string })=>entry.id===course.courseId))
      .map(award=>({purchaseId:award.purchase_id,position:award.award_position,price:award.course_price})),
  }]:[]);
  if (actor.membership.authUserId) bind?.({draft:row.id,bookingCustomer:row.customer_id,financeCustomer:customer,
    actor:actor.membership.authUserId,staff:actor.membership.userId,revision:row.updated_at});
  return reply({ available: quotedCourses.some(course=>course.awards.length>0),
    settlementEnabled: process.env.COURSE_BAG_FORMAL_SETTLEMENT_ENABLED==="true" &&
      process.env.COURSE_BAG_FORMAL_RECOVERY_ENABLED==="true" && ["OWNER","MANAGER"].includes(actor.membership.role),
    originalTotal: lines.reduce((total,line)=>total+line.line_total_minor,0), courses:quotedCourses });
}

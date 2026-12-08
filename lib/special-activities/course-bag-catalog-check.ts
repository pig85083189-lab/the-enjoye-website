import { COURSE_BOOKING_ORG, courseBookingCatalog } from "@/lib/course-cms/access";
import type { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

type Finance = NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;
type Service = { id:string; app_id:string|null; price_minor:number; is_active:boolean; currency:string };

// Booking and eight historical package receipts give this identity different
// meanings today. Keep it out of new bag sales until a replacement is confirmed.
const unresolvedLegacyCourse = "07bce7ab-10fb-4295-88f2-435fc06a99d2";
const unresolvedLegacyAppId = "svc-muw54el4-7omtyn";

export function hasUnresolvedPackageCourseIdentity(course: { id: string; app_id: string | null }) {
  return course.id === unresolvedLegacyCourse || course.app_id === unresolvedLegacyAppId;
}

export async function checkPaidCourseBagCatalog(db:Finance,org:string,activity:string) {
  const booking=courseBookingCatalog();
  if (!booking) return "unavailable";
  const rule=await db.rpc("special_activity_qualification_read",{p_org:org,p_activity:activity});
  if (rule.error) return "unavailable";
  const config=rule.data?.configuration;
  const selection=config?.conditions?.[0];
  if (!config?.courseBag || selection?.kind!=="service" || config.conditions.length!==1) return "mismatch";

  const ids:string[]=[selection.value,...(selection.alternatives??[]).map((item:{value:string})=>item.value)];
  const fields="id,app_id,price_minor,is_active,currency";
  const courses=await booking.from("services").select(fields).eq("organization_id",COURSE_BOOKING_ORG).in("id",ids);
  if (courses.error || !courses.data) return "unavailable";
  if (courses.data.length!==ids.length || courses.data.some(row=>!row.app_id || !row.is_active ||
      hasUnresolvedPackageCourseIdentity(row) ||
      row.currency!=="TWD" || !Number.isSafeInteger(row.price_minor) || row.price_minor<=0)) return "mismatch";

  const [finance,plans]=await Promise.all([
    db.from("services").select(fields).eq("organization_id",org).in("app_id",courses.data.map(row=>row.app_id!)),
    db.from("package_definitions").select("included_services,session_count,price_minor")
      .eq("organization_id",org).eq("currency","TWD").eq("is_active",true).limit(501),
  ]);
  if (finance.error || plans.error || !finance.data || !plans.data || plans.data.length>=501) return "unavailable";

  function isCompatible(course:Service) {
    const matches=finance.data!.filter(row=>row.app_id===course.app_id);
    if (matches.length!==1) return false;
    const canonical=matches[0];
    // Booking supplies the live course label. Finance receipts keep their
    // snapshots, and a rename must not change the identity used to redeem.
    if (canonical.id!==course.id || !canonical.is_active || canonical.currency!=="TWD" ||
        canonical.price_minor!==course.price_minor) return false;
    return plans.data!.some(plan=>{
      const included=plan.included_services;
      return plan.session_count>0 && plan.price_minor>0 && Array.isArray(included) && included.length===1 &&
        included[0].sessionsPerRedemption===1 &&
        [canonical.id,canonical.app_id].includes(included[0].serviceId);
    });
  }
  return courses.data.every(isCompatible) ? "verified" : "mismatch";
}

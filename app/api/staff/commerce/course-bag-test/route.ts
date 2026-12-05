import { createHash } from "node:crypto";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { idPattern } from "@/lib/special-activities/qualification";

const bookingOrg = "f59c48df-68d1-4718-822c-f03e21aa5d9d";
const financeOrg = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const reply = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const isId = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);

async function loadDraft(draftId: unknown) {
  const access = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (access.status !== "ok" || !access.membership.isActive || !["OWNER","MANAGER"].includes(access.membership.role)) {
    return reply({ error: "無模擬結帳權限" }, 403);
  }
  if (typeof draftId !== "string" || !draftId || draftId.length > 160) return reply({ error: "結帳單無效" }, 400);
  const finance = createBeautyOsFinanceClient();
  const bookingAdmin = createServiceRoleClient();
  if (!finance || !bookingAdmin) return reply({ error: "測試資料暫時無法讀取" }, 503);
  const booking = await createClient();
  const draft = await booking.from("checkout_drafts")
    .select("id,customer_id,status,updated_at,package_redemption,discount_total_minor,currency")
    .eq("organization_id", bookingOrg).eq("app_id",draftId).maybeSingle();
  if (draft.error) return reply({ error: "結帳單暫時無法讀取" },503);
  if (!draft.data || !["OPEN","READY"].includes(draft.data.status) || draft.data.currency!=="TWD") return reply({available:false});
  const row=draft.data;
  if (row.package_redemption || Number(row.discount_total_minor)!==0) return reply({available:false});
  const [items,links] = await Promise.all([
    booking.from("checkout_items").select("id,type,reference_id,name_snapshot,quantity,unit_price_minor,line_total_minor,discount_amount_minor")
      .eq("organization_id",bookingOrg).eq("checkout_draft_id",row.id).order("id").limit(101),
    bookingAdmin.from("member_line_customer_links").select("line_subject_hash,verified_at")
      .eq("organization_id",bookingOrg).eq("customer_id",row.customer_id).limit(2),
  ]);
  if (items.error||links.error) return reply({error:"結帳或會員資料暫時無法核對"},503);
  if (links.data.length!==1||!links.data[0].verified_at||!/^[a-f0-9]{64}$/i.test(links.data[0].line_subject_hash)) return reply({available:false});
  const hash=links.data[0].line_subject_hash;
  const [matches,bookingLegacy,financeLegacy,bookingOwner] = await Promise.all([
    finance.from("member_line_customer_links").select("customer_id,verified_at")
      .eq("organization_id",financeOrg).eq("line_subject_hash",hash).limit(2),
    bookingAdmin.from("line_customer_bindings").select("id").eq("organization_id","org-the-enjoye")
      .or("line_user_id_hash.eq."+hash+",customer_id.eq."+row.customer_id+",customer_uuid.eq."+row.customer_id).limit(1),
    finance.from("line_customer_bindings").select("id").eq("organization_id","org-the-enjoye").eq("line_user_id_hash",hash).limit(1),
    bookingAdmin.from("member_line_customer_links").select("customer_id")
      .eq("organization_id",bookingOrg).eq("line_subject_hash",hash).limit(2),
  ]);
  if (matches.error||bookingLegacy.error||financeLegacy.error||bookingOwner.error) return reply({error:"會員身分暫時無法核對"},503);
  if (matches.data.length!==1||!matches.data[0].verified_at||bookingLegacy.data.length||financeLegacy.data.length||
      bookingOwner.data.length!==1||bookingOwner.data[0].customer_id!==row.customer_id) return reply({available:false});
  const member=matches.data[0].customer_id;
  const [financeOwner, financeLegacyOwner, activeBooking] = await Promise.all([
    finance.from("member_line_customer_links").select("line_subject_hash").eq("organization_id",financeOrg).eq("customer_id",member).limit(2),
    finance.from("line_customer_bindings").select("id").eq("organization_id","org-the-enjoye").eq("customer_uuid",member).limit(1),
    bookingAdmin.from("customers").select("id,status").eq("organization_id",bookingOrg).eq("id",row.customer_id).maybeSingle(),
  ]);
  if(financeOwner.error||financeLegacyOwner.error||activeBooking.error) return reply({error:"會員身分暫時無法核對"},503);
  if(financeOwner.data.length!==1||financeOwner.data[0].line_subject_hash!==hash||financeLegacyOwner.data.length||
    activeBooking.data?.status!=="ACTIVE") return reply({available:false});
  const lines=items.data;
  const services=lines.filter(line=>line.type==="SERVICE");
  if(lines.length>100||services.length<1||services.length>30||services.some(line=>line.quantity!==1)||
     lines.some(line=>Number(line.discount_amount_minor)!==0 ||
       (line.type!=="SERVICE"&&!(line.type==="CUSTOM"&&line.reference_id?.startsWith("booking-addon:"))) ||
       !Number.isSafeInteger(line.line_total_minor)||line.line_total_minor<0 || line.quantity<1 ||
       line.line_total_minor!==line.unit_price_minor*line.quantity)) return reply({available:false});
  const courses=await Promise.all(services.map(async main=>{
    if(!main.reference_id||!Number.isSafeInteger(main.unit_price_minor)||main.unit_price_minor<=0)return null;
    const courseBase=booking.from("services").select("id,name").eq("organization_id",bookingOrg).eq("is_active",true);
    const course=await (isId(main.reference_id)?courseBase.eq("id",main.reference_id):courseBase.eq("app_id",main.reference_id)).maybeSingle();
    return course.error||!course.data?null:{lineId:main.id,courseId:course.data.id,name:course.data.name,regular:main.unit_price_minor};
  }));
  const configured=await finance.from("course_bag_award_drafts").select("courses")
    .eq("activity_id","1f394965-143c-4c0d-a24c-74ba09ecd90b").maybeSingle();
  if(configured.error||courses.some(course=>!course))return reply({error:"適用課程暫時無法核對"},503);
  const allowed=new Set<string>(Array.isArray(configured.data?.courses)?configured.data.courses.map((course:{id:string})=>course.id):[]);
  const mainCourses=courses.flatMap(course=>course?[{...course,eligible:allowed.has(course.courseId)}]:[]);
  const addOns=lines.filter(line=>line.type!=="SERVICE").map(line=>({id:line.id,name:line.name_snapshot,amount:line.line_total_minor}));
  const extra=addOns.reduce((sum,line)=>sum+line.amount,0);
  const quote=createHash("sha256").update(JSON.stringify([row.id,row.updated_at,member,mainCourses,addOns])).digest("hex");
  return {finance,member,staff:access.membership.id,draftId:row.id,courses:mainCourses,addOns,extra,quote};
}

export async function GET(request:Request){
  const draft=await loadDraft(new URL(request.url).searchParams.get("draft"));
  if(draft instanceof Response)return draft;
  const result=await draft.finance.rpc("course_bag_test_checkout_read",{p_member:draft.member});
  if(result.error||!Array.isArray(result.data))return reply({error:"測試優惠暫時無法讀取"},503);
  if(!result.data.length)return reply({available:false});
  return reply({available:true,awards:result.data,courses:draft.courses,addOns:draft.addOns,extra:draft.extra,quote:draft.quote});
}

export async function POST(request:Request){
  if(request.headers.get("origin")!==new URL(request.url).origin)return reply({error:"來源驗證失敗"},403);
  const raw=await request.text();
  if(raw.length>6000)return reply({error:"測試請求過大"},413);
  let body;
  try{body=JSON.parse(raw);}catch{return reply({error:"測試請求無效"},400);}
  if(!body||!Array.isArray(body.selections)||body.selections.length<1||body.selections.length>30||!isId(body.requestId)||body.simulationConfirmed!==true)
    return reply({error:"請確認測試優惠及模擬付款"},400);
  const draft=await loadDraft(body.draft);
  if(draft instanceof Response)return draft;
  if(draft.quote!==body.quote)return reply({error:"結帳項目已變更，請重新讀取"},409);
  const selected=new Map<string,string>();
  const awards=new Set<string>();
  for(const line of body.selections){
    if(!line||!isId(line.lineId)||!isId(line.award)||selected.has(line.lineId)||awards.has(line.award)||
      !draft.courses.some(course=>course.lineId===line.lineId&&course.eligible)){
      return reply({error:"有重複選擇或不適用的課程"},409);
    }
    selected.set(line.lineId,line.award);
    awards.add(line.award);
  }
  const result=await draft.finance.rpc("course_bag_test_checkout_pay_batch",{
    p_request:body.requestId,p_draft:draft.draftId,p_member:draft.member,
    p_lines:draft.courses.map(course=>({lineId:course.lineId,courseId:course.courseId,name:course.name,
      regular:course.regular,award:selected.get(course.lineId)??null})),
    p_extra:draft.extra,p_actor:draft.staff,
  });
  if(result.error){
    const conflicts:Record<string,string>={course_bag_test_award_used:"測試優惠已使用",course_bag_test_award_unavailable:"測試優惠不屬於本會員或已失效",course_bag_test_checkout_invalid:"測試優惠金額無效",course_bag_test_checkout_conflict:"同一請求不能更改內容"};
    const message=conflicts[result.error.message];
    return reply({error:message??"測試結果待確認，請重送同一筆請求"},message?409:503);
  }
  return reply({simulated:true,receipt:result.data});
}

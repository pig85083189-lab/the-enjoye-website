import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { decideVerifiedLineSubject, type VerifiedLineBinding } from "@/lib/commerce/line-verified-booking-source";
export const dynamic="force-dynamic";
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1",appOrg="org-the-enjoye";
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
async function verify(id:string|null){
 const auth=await getAuthenticatedStaffMembership({organizationId:appOrg});
 if(auth.status!=="ok"||!auth.membership.isActive||!["OWNER","MANAGER"].includes(auth.membership.role))return reply({error:"無操作權限"},403);

 if(!id||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return reply({error:"請選擇正式顧客"},400);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const [customer,canonical,legacy]=await Promise.all([
 db.from("customers").select("id,status").eq("organization_id",org).eq("id",id).maybeSingle(),
 db.from("member_line_customer_links").select("line_subject_hash,verified_at").eq("organization_id",org).eq("customer_id",id).limit(101),
 db.from("line_customer_bindings").select("line_user_id_hash,status,verified,confirmed_at,bound_at,unbound_at,blocked_at").eq("organization_id",appOrg).eq("customer_uuid",id).limit(101)
 ]);
 if(customer.error||canonical.error||legacy.error)return reply({error:"身分查詢失敗"},503);
 if(!customer.data)return reply({eligible:false},404);
 if((canonical.data?.length??0)>100||(legacy.data?.length??0)>100)return reply({eligible:false,reason:"REVIEW_REQUIRED"});
 const bindings:VerifiedLineBinding[]=[
 ...(canonical.data??[]).map(r=>({source:"member_link" as const,hash:r.line_subject_hash,verified:Boolean(r.verified_at),status:r.verified_at?"active":"pending",confirmedAt:r.verified_at,boundAt:r.verified_at,unboundAt:null,blockedAt:null})),
 ...(legacy.data??[]).map(r=>({source:"binding" as const,hash:r.line_user_id_hash,verified:r.verified===true,status:String(r.status??""),confirmedAt:r.confirmed_at,boundAt:r.bound_at,unboundAt:r.unbound_at,blockedAt:r.blocked_at}))
 ];
 const decision=decideVerifiedLineSubject({organizationAppId:appOrg,customerOrganizationAppId:appOrg,customerStatus:customer.data.status,bindings});
 if(decision.outcome!=="hash")return reply({eligible:false,reason:decision.reason});
 const [owners,oldOwners]=await Promise.all([
 db.from("member_line_customer_links").select("customer_id").eq("organization_id",org).eq("line_subject_hash",decision.hash).limit(101),
 db.from("line_customer_bindings").select("customer_uuid").eq("organization_id",appOrg).eq("line_user_id_hash",decision.hash).limit(101)
 ]);
 if(owners.error||oldOwners.error)return reply({error:"身分查詢失敗"},503);
 const unique=new Set([...(owners.data??[]).map(r=>r.customer_id),...(oldOwners.data??[]).map(r=>r.customer_uuid)]);
 return reply({eligible:unique.size===1&&unique.has(id)&&(owners.data?.length??0)<=100&&(oldOwners.data?.length??0)<=100});
}

const knownPaidBags = [
 "1f394965-143c-4c0d-a24c-74ba09ecd90b", "5dae009b-e979-4822-9d38-b282531e6e2b", "d2d3351d-116b-4e9c-983e-6d6a9b1684be",
];

function manualRule(configuration: unknown) {
 if (!configuration || typeof configuration !== "object") return null;
 const rule = configuration as Record<string, unknown>;
 if (["topUpTiers", "oilBag", "courseBag"].some(kind => Object.hasOwn(rule, kind)) ||
   (rule.mode !== "manual" && rule.mode !== "mixed") || typeof rule.activityCap !== "number" ||
   typeof rule.perGrant !== "number") return null;
 return { activityCap: rule.activityCap, perGrant: rule.perGrant };
}

export async function GET(req:Request) {
 const params = new URL(req.url).searchParams;
 if (params.get("manualActivities") !== "1") return verify(params.get("customerId"));
 const staff = await getAuthenticatedStaffMembership({organizationId:appOrg});
 if(staff.status!=="ok"||!staff.membership.isActive||!["OWNER","MANAGER"].includes(staff.membership.role))return reply({error:"無操作權限"},403);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const { data, error } = await db.from("special_activity_designs").select("id,title").eq("organization_id",org)
   .eq("status","published").not("qualification_activated_at","is",null).not("id","in","("+knownPaidBags.join(",")+")").order("title").limit(101);
 if (error || !data || data.length > 100) return reply({error:"活動清單暫時無法讀取"},503);
 const matches = await Promise.all(data.map(async activity => {
   const result = await db.rpc("special_activity_qualification_read",{p_org:org,p_activity:activity.id});
   return { activity, rule:manualRule(result.data?.configuration), error:result.error };
 }));
 if(matches.some(item=>item.error))return reply({error:"活動資格規則暫時無法讀取"},503);
 return reply({activities:matches.flatMap(item=>item.rule?[{...item.activity,...item.rule}]:[])});
}

export async function POST(req:Request){
 if(req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"來源驗證失敗"},403);
 try{
 const raw=await req.text();if(raw.length>4096)return reply({error:"格式錯誤"},400);
 const x=JSON.parse(raw),uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(!x||typeof x.customerId!=="string"||typeof x.activityId!=="string"||typeof x.grantKey!=="string"||!uuid.test(x.customerId)||!uuid.test(x.activityId)||!uuid.test(x.grantKey)||!Number.isInteger(x.count)||x.count<1||x.count>100)return reply({error:"格式錯誤"},400);
 if(typeof x.reason!=="string"||x.reason.trim().length<1||x.reason.trim().length>500)return reply({error:"請填寫核發原因"},400);
 if(x.test===true)return reply({error:"測試資格只能在隔離環境執行"},403);
 if(knownPaidBags.includes(x.activityId))return reply({error:"付費福袋須依原付款交易核發資格"},403);

 const checked=await verify(x.customerId);
 if(!checked.ok)return checked;
 if(!(await checked.json()).eligible)return reply({error:"會員身分未通過驗證"},403);
 const staff=await getAuthenticatedStaffMembership({organizationId:appOrg});
 if(staff.status!=="ok"||!staff.membership.isActive||!["OWNER","MANAGER"].includes(staff.membership.role))return reply({error:"無操作權限"},403);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const [design, rule] = await Promise.all([
   db.from("special_activity_designs").select("qualification_activated_at,status").eq("organization_id",org).eq("id",x.activityId).maybeSingle(),
   db.rpc("special_activity_qualification_read",{p_org:org,p_activity:x.activityId}),
 ]);
 if(design.error||rule.error)return reply({error:"暫時無法讀取活動"},503);
 const allowed = manualRule(rule.data?.configuration);
 if(design.data?.status!=="published" || !design.data.qualification_activated_at || !allowed)
   return reply({error:"此活動不允許手動贈送抽獎資格"},403);
 if(x.count>allowed.perGrant)return reply({error:"核發次數超過活動每次上限"},400);
 const r=await db.rpc("special_activity_staff_grant",{p_org:org,p_activity:x.activityId,p_member:x.customerId,p_request:x.grantKey,p_quantity:x.count,p_actor:staff.membership.id,p_reason:x.reason.trim()});
 if(r.error)return reply({error:"核發未完成，請確認活動及資格設定"},409);
 return reply({granted:r.data.granted,used:r.data.used});
 }catch{return reply({error:"核發暫時無法完成"},503);}
}

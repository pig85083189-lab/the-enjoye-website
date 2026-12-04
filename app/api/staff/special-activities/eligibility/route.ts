import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { decideVerifiedLineSubject, type VerifiedLineBinding } from "@/lib/commerce/line-verified-booking-source";
export const dynamic="force-dynamic";
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1",appOrg="org-the-enjoye";
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function GET(req:Request){
 const auth=await getAuthenticatedStaffMembership({organizationId:appOrg});
 if(auth.status!=="ok"||!auth.membership.isActive||!["OWNER","MANAGER"].includes(auth.membership.role))return reply({error:"無操作權限"},403);
 const id=new URL(req.url).searchParams.get("customerId");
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

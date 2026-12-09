import {verifiedTreatmentCheckoutDraft} from "./special-activity-treatment-checkout";
import {commerceBundleFromRemoteJson} from "@/lib/persistence/commerce-mapping";
import {idPattern} from "@/lib/special-activities/qualification";
import {createBeautyOsFinanceClient} from "@/lib/supabase/beauty-os-finance";
import {createServiceRoleClient} from "@/lib/supabase/admin";
import {createClient} from "@/lib/supabase/server";
import {getAuthenticatedStaffMembership} from "@/lib/staff-auth/server";
import {canCheckout} from "@/lib/staff-auth/operational-capabilities";
import {readBookingCheckoutSource} from "./booking-source-checkout-server";
import {linkVerifiedLineBookingSource} from "./line-verified-booking-source-server";

const bookingOrg="f59c48df-68d1-4718-822c-f03e21aa5d9d";
const financeOrg="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const purpose="activity-course-wallet";
const reply=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const pending=()=>reply({state:"pending",message:"活動儲值扣款待核對。請用原結帳單重試。"},503);
const isId=(id:unknown): id is string=>typeof id==="string"&&idPattern.test(id);
type Lot={id:string; remaining:number; rate:number; tier:string; receipt:string};

async function readTenderCount(scope: Exclude<Awaited<ReturnType<typeof verifiedTreatmentCheckoutDraft>>, Response>) {
 const tenders=await scope.booking.from("checkout_payments").select("method")
   .eq("organization_id",bookingOrg).eq("checkout_draft_id",scope.row.id).limit(2);
 return tenders.error||!tenders.data?null:tenders.data.length;
}

export async function quoteActivityCourseWallet(draft:unknown) {
 const scope=await verifiedTreatmentCheckoutDraft(draft, true);
 if(scope instanceof Response)return scope;
 const summary=await scope.finance.rpc("activity_course_wallet_summary",{p_org:financeOrg,p_customer:scope.customer});
 if(summary.error)return reply({available:false},503);
 const lots=((summary.data?.lots??[]) as Lot[]).filter(lot=>lot.remaining>0);
 const courses=scope.lines.filter(line=>line.kind==="SERVICE");
 if(!lots.length||!courses.length)return reply({available:false});
 const tenderCount=await readTenderCount(scope);
 if(tenderCount===null)return reply({available:false},503);
 const blocked=tenderCount>1||scope.lines.some(line=>line.kind!=="SERVICE");
 const regular=courses.reduce((total,line)=>total+line.regular,0);
 return reply({available:true,blocked,regular,lots:lots.map(lot=>({...lot,
   payable:courses.reduce((total,line)=>total+Math.round(line.regular*lot.rate/100),0)
 }))});
}

export async function settleActivityCourseWallet(draftId:string,revision:string,input:unknown,sameOrigin:boolean):Promise<Response|null> {
 const actor=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(actor.status!=="ok"||!canCheckout(actor.membership)||!actor.membership.authUserId)
   return input===undefined?null:reply({message:"沒有結帳權限"},403);
 const admin=createServiceRoleClient(),finance=createBeautyOsFinanceClient(),booking=await createClient();
 if(!admin||!finance)return input===undefined?null:pending();
 const draft=await booking.from("checkout_drafts").select("id").eq("organization_id",bookingOrg).eq("app_id",draftId).maybeSingle();
 if(draft.error||!draft.data)return input===undefined?null:pending();
 const lookup=()=>admin.from("special_activity_treatment_booking").select("id,actor,state,request")
   .eq("draft_id",draft.data!.id).neq("state","rejected").maybeSingle();
 let plan=await lookup();
 if(plan.error)return pending();
 if(plan.data&&plan.data.request?.purpose!==purpose)
   return input===undefined?null:reply({message:"結帳單已有其他優惠，請用原交易。"},409);
 if(!plan.data&&input===undefined)return null;
 if(!sameOrigin)return reply({message:"來源驗證失敗"},403);
 if(!plan.data){
   if(!input||typeof input!=="object")return reply({message:"活動批次資料無效"},400);
   const {checkoutId,lotId,total}=input as Record<string,unknown>;
   if(!isId(checkoutId)||!isId(lotId)||typeof total!=="number"||!Number.isSafeInteger(total)||total<1||total>100000000)
     return reply({message:"請確認活動批次及應扣金額"},400);
   const scope=await verifiedTreatmentCheckoutDraft(draftId, true);
   if(scope instanceof Response)return reply({message:"此結帳單無法核對課程或已包含其他優惠。"},409);
   const tenderCount=await readTenderCount(scope);
   if(tenderCount===null)return pending();
   if(scope.row.updated_at!==revision||tenderCount>1||scope.lines.some(line=>line.kind!=="SERVICE"))
     return reply({message:"請重開結帳。活動批次目前僅支援純主課程的單批全額扣款。"},409);
   const summary=await scope.finance.rpc("activity_course_wallet_summary",{p_org:financeOrg,p_customer:scope.customer});
   if(summary.error)return pending();
   if(!Array.isArray(summary.data?.lots)||!summary.data.lots.some((lot:Lot)=>lot.id===lotId))
     return reply({message:"找不到該會員的活動批次。"},409);
   const source=await readBookingCheckoutSource(draftId);
   if(!source)return pending();
   const linked=await linkVerifiedLineBookingSource({organizationAppId:source.organizationAppId,
     sourceCustomerKey:source.sourceCustomerKey,authUserId:actor.membership.authUserId});
   if(!["linked","already_linked"].includes(linked.outcome))return reply({message:"請由主管確認會員的儲值金身分連結。"},409);
   const request={purpose,p_tenders:[{id:checkoutId+":0",method:"STORED_VALUE",amount:total}],
     p_total:total,debit:{p_org:financeOrg,p_checkout:checkoutId,p_lot:lotId,p_customer:scope.customer,
       p_draft:scope.row.id,p_booking_customer:scope.row.customer_id,p_lines:scope.lines,p_total:total,
       p_app:source.checkoutAppId,p_source:source.sourceCustomerKey,p_location:source.locationAppId}};
   const prepared=await admin.rpc("special_activity_prepare_treatment_checkout",{p_checkout:checkoutId,p_draft:scope.row.id,
     p_actor:actor.membership.authUserId,p_customer:scope.row.customer_id,p_revision:revision,p_request:request});
   if(prepared.error)return pending();
   plan=await lookup();
   if(plan.error||!plan.data||plan.data.request?.purpose!==purpose)return pending();
 }
 const current=plan.data;
 if(current.actor!==actor.membership.authUserId)return reply({message:"請由原結帳員工重試"},403);
 if(input!==undefined){
   if(!input||typeof input!=="object")return pending();
   const sent=input as Record<string,unknown>;
   if(current.id!==sent.checkoutId||current.request.debit.p_lot!==sent.lotId||current.request.p_total!==sent.total)
     return reply({state:"pending",message:"請沿用原批次和原結帳識別碼。"},409);
 }
 const read=()=>admin.rpc("special_activity_read_treatment_evidence",{p_checkout:current.id});
 const initial=await read();
 if(initial.error)return pending();
 if(initial.data?.state==="voided"){
   const reversed=await finance.rpc("activity_course_wallet_finish",{p_checkout:current.id,p_evidence:initial.data});
   return reversed.error||reversed.data!=="reversed"?pending():reply({state:"reversed",message:"已作廢，金額已退回原活動批次。"},409);
 }
 if(initial.data?.state!=="completed"){
   if(current.state==="completed")return pending();
   const debit=await finance.rpc("activity_course_wallet_debit",{...current.request.debit,p_staff:actor.membership.userId});
   if(debit.error)return pending();
   if(debit.data?.state==="rejected"){
     const released=await admin.rpc("special_activity_reject_treatment_checkout",{p_checkout:current.id});
     return released.error||released.data!==true?pending():reply({state:"rejected",message:"此批次餘額不足或金額已變更，未扣款。"},409);
   }
   if(debit.data?.state!=="debited")return pending();
   const armed=await admin.rpc("special_activity_arm_treatment_checkout",{p_checkout:current.id,
     p_priced:debit.data.lines,p_wallet:{effect:debit.data.effect,amount:debit.data.amount}});
   if(armed.error||armed.data!==true)return pending();
 }
 const settled=await booking.rpc("special_activity_post_treatment_checkout",{p_checkout:current.id});
 if(settled.error||!settled.data)return pending();
 const evidence=await read();
 if(evidence.error||evidence.data?.state!=="completed")return pending();
 const complete=await finance.rpc("activity_course_wallet_finish",{p_checkout:current.id,p_evidence:evidence.data});
 if(complete.error||complete.data!=="completed")return pending();
 return reply({bundle:commerceBundleFromRemoteJson(settled.data)});
}

export async function reconcileActivityCourseWallet() {
 const finance=createBeautyOsFinanceClient(),booking=createServiceRoleClient();
 if(!finance||!booking)return false;
 const queue=await finance.rpc("activity_course_wallet_recovery_queue");
 if(queue.error||!Array.isArray(queue.data))return false;
 const results=await Promise.all(queue.data.map(async ({checkout_id})=>{
   const read=await booking.rpc("special_activity_read_treatment_evidence",{p_checkout:checkout_id});
   if(read.error)return false;
   const done=await finance.rpc("activity_course_wallet_finish",{p_checkout:checkout_id,p_evidence:read.data});
   return !done.error;
 }));
 return results.every(Boolean);
}

import { verifiedTreatmentCheckoutDraft } from "./special-activity-treatment-checkout";
import { commerceBundleFromRemoteJson } from "@/lib/persistence/commerce-mapping";
import { idPattern } from "@/lib/special-activities/qualification";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { readBookingCheckoutSource } from "./booking-source-checkout-server";
import { linkVerifiedLineBookingSource } from "./line-verified-booking-source-server";
import { validatePackageSaleTenders } from "./package-sale-tender-validation";

const bookingOrg="f59c48df-68d1-4718-822c-f03e21aa5d9d";
const financeOrg="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const purpose="package-components";
const isId=(id:unknown): id is string=>typeof id==="string"&&idPattern.test(id);
const reply=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const pending=()=>reply({state:"pending",message:"套票交易待確認，請沿用原結帳單，勿再次收款。"},503);
export const packageComponentsEnabled=()=>process.env.BEAUTY_OS_PACKAGE_COMPONENTS_ENABLED==="1";

export async function quotePackageComponents(draftId:unknown){
  if(!packageComponentsEnabled())return reply({available:false},404);
  const scope=await verifiedTreatmentCheckoutDraft(draftId);
  if(scope instanceof Response)return scope;
  const result=await scope.finance.rpc("package_component_options",{p_org:financeOrg,p_customer:scope.customer,p_lines:scope.lines});
  if(result.error||!Array.isArray(result.data))return reply({available:false},503);
  const lines=scope.lines.map(line=>({...line,rights:result.data.filter((row:{line_id:string})=>row.line_id===line.id)}));
  return reply({available:lines.some(line=>line.rights.length>0),lines});
}

function parsePlan(input:unknown){
  if(!input||typeof input!=="object"||Array.isArray(input))return null;
  const {checkoutId,selections,total,payments,confirmed}=input as Record<string,unknown>;
  if(!isId(checkoutId)||confirmed!==true||!Array.isArray(selections)||selections.length<1||selections.length>60||
    selections.some(s=>!s||!isId(s.lineId)||!isId(s.entitlementId))||
    typeof total!=="number"||!Number.isSafeInteger(total)||total<0||total>100000000||
    !Array.isArray(payments)||payments.length>4||payments.some(t=>!t||typeof t!=="object"))return null;
  const wallet=payments.filter(t=>t.method==="STORED_VALUE");
  const amount=wallet[0]?.amount??0;
  if(wallet.length>1||(wallet.length===1&&(!Number.isSafeInteger(amount)||amount<=0||amount>total||
    Object.keys(wallet[0]).some(k=>k!=="method"&&k!=="amount"))))return null;
  const external=payments.filter(t=>t.method!=="STORED_VALUE");
  try{
    const rest=total===amount&&external.length===0?[]:validatePackageSaleTenders(external,total-amount);
    const tenders=[...rest,...wallet].map((t,i)=>({id:checkoutId+":"+i,method:t.method,amount:t.amount}));
    return {checkoutId,total,tenders,selections:selections.map(s=>({line_id:s.lineId,entitlement_id:s.entitlementId}))};
  }catch{return null;}
}

export async function settlePackageComponents(draftId:string,revision:string,input:unknown):Promise<Response|null>{
  if(!packageComponentsEnabled())return input===undefined?null:reply({message:"套票加購尚未開放"},409);
  const actor=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
  if(actor.status!=="ok"||!canCheckout(actor.membership)||!actor.membership.authUserId)return reply({message:"沒有結帳權限"},403);
  const admin=createServiceRoleClient(),finance=createBeautyOsFinanceClient(),booking=await createClient();
  if(!admin||!finance)return pending();
  const draft=await booking.from("checkout_drafts").select("id").eq("organization_id",bookingOrg).eq("app_id",draftId).maybeSingle();
  if(draft.error||!draft.data)return pending();
  const lookup=()=>admin.from("special_activity_treatment_booking").select("id,actor,state,request")
    .eq("draft_id",draft.data!.id).neq("state","rejected").maybeSingle();
  let found=await lookup();
  if(found.error)return pending();
  if(found.data&&found.data.request?.purpose!==purpose)return input===undefined?null:reply({message:"此交易已登記其他優惠"},409);
  if(!found.data){
    if(input===undefined)return null;
    const choice=parsePlan(input);
    if(!choice)return reply({message:"請核對套票選項及收款明細"},400);
    const scope=await verifiedTreatmentCheckoutDraft(draftId);
    if(scope instanceof Response)return scope.ok?reply({message:"無法核對結帳項目"},409):scope;
    if(scope.row.updated_at!==revision)return reply({message:"結帳內容已更新，請重新試算"},409);
    const request={
      purpose,p_org:financeOrg,p_checkout:choice.checkoutId,p_customer:scope.customer,p_draft:scope.row.id,
      p_booking_customer:scope.row.customer_id,p_lines:scope.lines,p_selections:choice.selections,
      p_total:choice.total,p_tenders:choice.tenders,
    };
    const saved=await admin.rpc("package_component_prepare_booking",{
      p_checkout:choice.checkoutId,p_draft:scope.row.id,p_actor:actor.membership.authUserId,
      p_customer:scope.row.customer_id,p_revision:revision,p_request:request,
    });
    if(saved.error)return pending();
    found=await lookup();
    if(found.error||!found.data||found.data.request?.purpose!==purpose)return pending();
  }
  const plan=found.data;
  if(plan.actor!==actor.membership.authUserId)return reply({message:"請由原收款人核對"},403);
  if(input!==undefined){
    const choice=parsePlan(input);
    if(!choice||choice.checkoutId!==plan.id)return reply({message:"請使用原交易識別碼重試"},409);
    const selectionKey=(rows:{line_id:string;entitlement_id:string}[])=>rows.map(row=>row.line_id+":"+row.entitlement_id).sort().join(",");
    const tenderKey=(rows:{id:string;method:string;amount:number}[])=>rows.map(row=>row.id+":"+row.method+":"+row.amount).sort().join(",");
    if(choice.total!==plan.request.p_total||selectionKey(choice.selections)!==selectionKey(plan.request.p_selections)||
      tenderKey(choice.tenders)!==tenderKey(plan.request.p_tenders))
      return reply({message:"交易內容已變更，請沿用原收款明細核對。"},409);
  }
  const evidence=()=>admin.rpc("special_activity_read_treatment_evidence",{p_checkout:plan.id});
  const initial=await evidence();
  if(initial.error)return pending();
  if(initial.data?.state==="voided"){
    const review=await finance.rpc("package_component_finalize",{p_checkout:plan.id,p_evidence:initial.data});
    return review.error?pending():reply({state:"review",message:"交易已作廢，套票須人工審查。"},409);
  }
  if(initial.data?.state!=="completed"){
    if(plan.state==="completed")return pending();
    const {purpose:_,...request}=plan.request;
    const held=await finance.rpc("package_component_hold",request);
    if(held.error)return pending();
    if(held.data?.state==="rejected"){
      const discard=await admin.rpc("special_activity_reject_treatment_checkout",{p_checkout:plan.id});
      return discard.error||discard.data!==true?pending():reply({state:"rejected",message:"額度或應付額已變更，請重新試算。"},409);
    }
    if(held.data?.state!=="held")return pending();
    let wallet=null;
    if(plan.request.p_tenders.some((t:{method:string})=>t.method==="STORED_VALUE")){
      const source=await readBookingCheckoutSource(draftId);
      if(!source)return pending();
      const link=await linkVerifiedLineBookingSource({
        organizationAppId:source.organizationAppId,sourceCustomerKey:source.sourceCustomerKey,authUserId:actor.membership.authUserId,
      });
      if(!["linked","already_linked"].includes(link.outcome))return pending();
      const debit=await finance.rpc("package_component_wallet",{
        p_checkout:plan.id,p_app:source.checkoutAppId,p_source:source.sourceCustomerKey,
        p_location:source.locationAppId,p_staff:actor.membership.userId,
      });
      if(!debit.error&&debit.data?.state==="rejected"){
        const released=await admin.rpc("special_activity_reject_treatment_checkout",{p_checkout:plan.id});
        return released.error||released.data!==true?pending():reply({state:"rejected",message:"儲值金餘額不足，尚未扣款或扣除套票。"},409);
      }
      if(debit.error||debit.data?.effect!=="booking-checkout:"+source.checkoutAppId)return pending();
      wallet=debit.data;
    }
    const armed=await admin.rpc("special_activity_arm_treatment_checkout",{p_checkout:plan.id,p_priced:held.data.lines,p_wallet:wallet});
    if(armed.error||armed.data!==true)return pending();
  }
  const settled=await booking.rpc("special_activity_post_treatment_checkout",{p_checkout:plan.id});
  if(settled.error||!settled.data)return pending();
  const posted=await evidence();
  if(posted.error||posted.data?.state!=="completed")return pending();
  const closed=await finance.rpc("package_component_finalize",{p_checkout:plan.id,p_evidence:posted.data});
  if(closed.error||closed.data!=="completed")return pending();
  return reply({bundle:commerceBundleFromRemoteJson(settled.data)});
}

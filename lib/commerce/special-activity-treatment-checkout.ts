import { readCourseBagCheckoutScope } from "./course-bag-checkout-quote";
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

const bookingOrg = "f59c48df-68d1-4718-822c-f03e21aa5d9d";
const financeOrg = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const isId = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);
const reply = (data: object, status = 200) => Response.json(data, { status, headers: {"Cache-Control":"private, no-store"} });
const pending = () => reply({ state:"pending", message:"交易待確認。請用原結帳單重試，勿再次收款。" },503);

export async function verifiedTreatmentCheckoutDraft(draftId: unknown, acceptVerifiedSource = false) {
  const scope = await readCourseBagCheckoutScope(draftId, acceptVerifiedSource);
  if (scope instanceof Response) return scope;
  const presentation=await scope.booking.from("checkout_items").select("id,app_id,name_snapshot")
    .eq("organization_id",bookingOrg).eq("checkout_draft_id",scope.row.id).limit(101);
  if(presentation.error||!presentation.data||presentation.data.length!==scope.items.length)
    return reply({available:false},503);
  const names=new Map(presentation.data.map(row=>[row.id,row]));
  const lines = await Promise.all(scope.items.map(async line => {
    const display=names.get(line.id);
    if (!isId(line.id) || !display?.app_id || !line.reference_id || !display.name_snapshot || line.quantity !== 1 ||
      !Number.isSafeInteger(line.unit_price_minor) || line.unit_price_minor < 0 ||
      line.unit_price_minor !== line.line_total_minor || line.discount_amount_minor !== 0) return null;
    let catalogId: string;
    if (line.type === "SERVICE") {
      const course = await scope.booking.from("services").select("id").eq("organization_id",bookingOrg)
        .eq(isId(line.reference_id) ? "id" : "app_id",line.reference_id).maybeSingle();
      if (course.error || !course.data) return null;
      catalogId = course.data.id;
    } else if (line.type === "CUSTOM" && line.reference_id.startsWith("booking-addon:") &&
      isId(line.reference_id.slice("booking-addon:".length))) {
      catalogId = line.reference_id.slice("booking-addon:".length);
    } else return null;
    return { id:line.id, app:display.app_id, scope:catalogId, kind:line.type, reference:line.reference_id,
      name:display.name_snapshot, quantity:line.quantity, unit:line.unit_price_minor, regular:line.line_total_minor };
  }));
  if (lines.some(line=>line === null) || !lines.some(line=>line?.kind==="SERVICE")) return reply({available:false},409);
  return {...scope,lines:lines.filter(line=>line!==null)};
}

export async function readTreatmentAwardQuote(draftId: unknown) {
  const scope = await verifiedTreatmentCheckoutDraft(draftId);
  if (scope instanceof Response) return scope;
  const quote = await scope.finance.rpc("special_activity_treatment_award_options",{
    p_org:financeOrg,p_member:scope.customer,p_lines:scope.lines,
  });
  if (quote.error || !Array.isArray(quote.data)) return reply({available:false},503);
  const choices = quote.data as {line_id:string;award_id:string;name:string;saving:number;stackable:boolean}[];
  const lines = scope.lines.map(line=>({...line,awards:choices.filter(row=>row.line_id===line.id)
    .map(row=>({id:row.award_id,name:row.name,saving:Number(row.saving),stackable:row.stackable===true}))}));
  return reply({available:lines.some(line=>line.awards.length),lines});
}

export async function runTreatmentAwardCheckout(draftId: string, revision: string, input?: unknown): Promise<Response | null> {
  const actor=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
  if(actor.status!=="ok"||!canCheckout(actor.membership)||!actor.membership.authUserId)
    return reply({message:"沒有結帳權限"},403);
  const admin=createServiceRoleClient();
  const booking=await createClient();
  const finance=createBeautyOsFinanceClient();
  if(!admin||!finance)return pending();
  const draft=await booking.from("checkout_drafts").select("id").eq("organization_id",bookingOrg).eq("app_id",draftId).maybeSingle();
  if(draft.error||!draft.data)return input!==undefined?pending():reply({message:"無法確認結帳單"},409);
  const bookingDraftId=draft.data.id;
  const lookup=()=>admin.from("special_activity_treatment_booking").select("id,actor,state,request")
    .eq("draft_id",bookingDraftId).neq("state","rejected").maybeSingle();
  let existing=await lookup();
  if(existing.error)return pending();
  if(!existing.data){
    if(input===undefined)return null;
    if(!input||typeof input!=="object")return reply({message:"權益結帳資料無效"},400);
    const { checkoutId,selections,total,payments,confirmed } = input as Record<string,unknown>;
    if(!isId(checkoutId)||confirmed!==true||!Array.isArray(selections)||!selections.length||selections.length>30||
      selections.some(selection=>!selection||!isId(selection.lineId)||!isId(selection.awardId))||
      typeof total!=="number"||!Number.isSafeInteger(total)||total<0||total>100000000)
      return reply({message:"請核對權益及已收款項"},400);
    let tenders;
    try {
      if(!Array.isArray(payments)||payments.length>4)throw Error();
      const walletPayments=payments.filter(payment=>payment?.method==="STORED_VALUE");
      const walletAmount=walletPayments[0]?.amount??0;
      if(walletPayments.length>1||(walletPayments.length&&(!Number.isSafeInteger(walletAmount)||walletAmount<=0||
        Object.keys(walletPayments[0]).some(key=>key!=="method"&&key!=="amount")))||walletAmount>total)throw Error();
      const external=payments.filter(payment=>payment?.method!=="STORED_VALUE");
      const validated=total===walletAmount&&external.length===0 ? []:validatePackageSaleTenders(external,total-walletAmount);
      const allocated = walletPayments.length ? [...validated,{method:"STORED_VALUE",amount:walletAmount}] : validated;
      tenders=allocated.map((payment,index)=>({id:checkoutId+":"+index,method:payment.method,amount:payment.amount}));
    } catch { return reply({message:"請確認付款方式及應收金額"},400); }
    const scope=await verifiedTreatmentCheckoutDraft(draftId);
    if(scope instanceof Response)return scope;
    if(scope.row.updated_at!==revision)return reply({message:"結帳已變更，請重新試算"},409);
    const current=await booking.from("checkout_payments").select("method").eq("checkout_draft_id",scope.row.id);
    if(current.error)return pending();
    if(current.data.some(row=>row.method==="PACKAGE"))
      return reply({message:"此結帳單包含儲值或套票，請先核對付款方式"},409);
    const request={p_org:financeOrg,p_checkout:checkoutId,p_member:scope.customer,
      p_draft:scope.row.id,p_booking_customer:scope.row.customer_id,p_lines:scope.lines,
      p_selections:selections.map(selection=>({line_id:selection.lineId,award_id:selection.awardId})),
      p_total:total,p_tenders:tenders};
    const prepared=await admin.rpc("special_activity_prepare_treatment_checkout",{
      p_checkout:checkoutId,p_draft:scope.row.id,p_actor:actor.membership.authUserId,
      p_customer:scope.row.customer_id,p_revision:scope.row.updated_at,p_request:request,
    });
    if(prepared.error)return pending();
    existing=await lookup();
    if(existing.error||!existing.data)return pending();
  }
  if(existing.data.request?.purpose==="package-components")
    return reply({state:"pending",message:"此結帳單已登記為套票加購，請沿用原交易。"},409);
  if(existing.data.actor!==actor.membership.authUserId)return reply({message:"請由原收款人核對交易"},403);
  const checkoutId=existing.data.id;
  const initialEvidence=await admin.rpc("special_activity_read_treatment_evidence",{p_checkout:checkoutId});
  if(initialEvidence.error)return pending();
  if(initialEvidence.data?.state==="voided"){
    const review=await finance.rpc("special_activity_finalize_treatment_awards",{p_checkout:checkoutId,p_evidence:initialEvidence.data});
    return review.error?pending():reply({state:"review",message:"交易已作廢，已轉權益審查。"},409);
  }
  if(initialEvidence.data?.state!=="completed"){
    if(existing.data.state==="completed")return pending();
    const hold=await finance.rpc("special_activity_hold_treatment_awards",existing.data.request);
    if(hold.error)return pending();
    if(hold.data?.state==="rejected"){
      const released=await admin.rpc("special_activity_reject_treatment_checkout",{p_checkout:checkoutId});
      return released.error||released.data!==true?pending():reply({state:"rejected",message:"權益或價格已變更，請核對原收款紀錄。"},409);
    }
    if(hold.data?.state!=="held")return pending();
    let wallet: {effect:string;amount:number}|null=null;
    if(existing.data.request.p_tenders.some((tender:{method:string})=>tender.method==="STORED_VALUE")){
      const source=await readBookingCheckoutSource(draftId);
      if(!source)return pending();
      const identity=await linkVerifiedLineBookingSource({
        organizationAppId:source.organizationAppId,sourceCustomerKey:source.sourceCustomerKey,authUserId:actor.membership.authUserId,
      });
      if(identity.outcome!=="linked"&&identity.outcome!=="already_linked")return pending();
      const debit=await finance.rpc("special_activity_debit_treatment_wallet",{
        p_checkout:checkoutId,p_app:source.checkoutAppId,p_source:source.sourceCustomerKey,
        p_location:source.locationAppId,p_staff:actor.membership.userId,
      });
      if(debit.error||debit.data?.effect!=="booking-checkout:"+source.checkoutAppId)return pending();
      wallet=debit.data;
    }
    const armed=await admin.rpc("special_activity_arm_treatment_checkout",{p_checkout:checkoutId,p_priced:hold.data.lines,p_wallet:wallet});
    if(armed.error||armed.data!==true)return pending();
  }
  const posted=await booking.rpc("special_activity_post_treatment_checkout",{p_checkout:checkoutId});
  if(posted.error||!posted.data)return pending();
  const evidence=await admin.rpc("special_activity_read_treatment_evidence",{p_checkout:checkoutId});
  if(evidence.error||!["completed","voided"].includes(evidence.data?.state))return pending();
  const done=await finance.rpc("special_activity_finalize_treatment_awards",{p_checkout:checkoutId,p_evidence:evidence.data});
  if(done.error)return pending();
  if(done.data==="review")return reply({state:"review",message:"交易已轉權益審查。"},409);
  if(done.data!=="completed")return pending();
  return reply({bundle:commerceBundleFromRemoteJson(posted.data)});
}

export async function reconcileTreatmentAwardReceipts() {
  const admin=createServiceRoleClient();
  const finance=createBeautyOsFinanceClient();
  if(!admin||!finance)return false;
  const targets=await finance.rpc("special_activity_treatment_recovery_queue",{p_limit:40});
  if(targets.error||!Array.isArray(targets.data))return false;
  const results=await Promise.all(targets.data.map(async row=>{
    const evidence=await admin.rpc("special_activity_read_treatment_evidence",{p_checkout:row.checkout_id});
    if(evidence.error)return false;
    if(!["completed","voided"].includes(evidence.data?.state))return true;
    const reconciled=await finance.rpc("special_activity_finalize_treatment_awards",{
      p_checkout:row.checkout_id,p_evidence:evidence.data,
    });
    return !reconciled.error;
  }));
  return results.every(Boolean);
}

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendConsultationLine } from "./line-transport";

type Recipient = Parameters<typeof sendConsultationLine>[0];
export async function processConsultationLine(db: SupabaseClient, messageId: string, resolveRecipient: (messageId: string) => Promise<Omit<Recipient,"retryKey"> | null>) {
 if(process.env.VERCEL_ENV!=="production" || process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN!=="true" || process.env.BEAUTY_OS_CONSULTATION_LINE_ORG!=="org-the-enjoye")return "disabled";
 const decision=await db.rpc("live_consultation_line_decision",{p_message_id:messageId});
 if(decision.error||decision.data!=="eligible")return "not_eligible";
 const recipient=await resolveRecipient(messageId);
 if(!recipient)return "recipient_unavailable";
 const claim=await db.rpc("live_consultation_claim_line",{p_message_id:messageId});
 if(claim.error||typeof claim.data!=="string")return "not_claimed";
 const token=claim.data;
 const finish=async(status:"sent"|"failed"|"skipped",reference:string|null)=>{
  const r=await db.rpc("live_consultation_finish_line",{p_message_id:messageId,p_claim_token:token,p_status:status,p_reference:reference});
  return !r.error&&r.data===true?status:"confirmation_required";
 };
 const latest=await db.rpc("live_consultation_line_decision",{p_message_id:messageId});
 if(latest.error)return "confirmation_required";
 if(latest.data!=="eligible")return finish("skipped",null);
 const verifiedRecipient=await resolveRecipient(messageId);
 if(!verifiedRecipient||verifiedRecipient.customerId!==recipient.customerId||verifiedRecipient.subjectHash!==recipient.subjectHash||verifiedRecipient.organizationId!==recipient.organizationId)return finish("skipped",null);
 const finalDecision=await db.rpc("live_consultation_line_decision",{p_message_id:messageId});
 if(finalDecision.error)return "confirmation_required";
 if(finalDecision.data!=="eligible")return finish("skipped",null);
 const result=await sendConsultationLine({...verifiedRecipient,retryKey:token});
 if(result.status==="uncertain")return "confirmation_required";
 return finish(result.status,result.reference);
}

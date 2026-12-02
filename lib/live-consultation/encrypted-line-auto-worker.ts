import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveEncryptedConsultationRecipient } from "./encrypted-line-recipient";
import { sendEncryptedConsultationAuto } from "./encrypted-line-auto-transport";

export async function processEncryptedConsultationAuto(db:SupabaseClient,messageId:string,tokenCipher:string){
 if(process.env.VERCEL_ENV!=="production"||process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN!=="true"||process.env.BEAUTY_OS_CONSULTATION_LINE_ORG!=="org-the-enjoye"||process.env.CONSULTATION_LINE_SINGLE_TEST_ENABLED==="true"||!/^[0-9a-f-]{36}$/i.test(messageId))return "disabled";
 const eligible=async()=>{
 const r=await db.rpc("live_consultation_line_decision",{p_message_id:messageId});
 return !r.error&&r.data==="eligible";
 };
 if(!await eligible())return "not_eligible";
 const first=await resolveEncryptedConsultationRecipient(db,messageId);
 if(!first)return "recipient_unavailable";
 const claim=await db.rpc("live_consultation_claim_line",{p_message_id:messageId});
 if(claim.error||typeof claim.data!=="string")return "not_claimed";
 const retryKey=claim.data;
 const finish=async(status:"sent"|"failed"|"skipped",reference:string|null)=>{
 const r=await db.rpc("live_consultation_finish_line",{p_message_id:messageId,p_claim_token:retryKey,p_status:status,p_reference:reference});
 return !r.error&&r.data===true?status:"confirmation_required";
 };
 try{
 const current=await resolveEncryptedConsultationRecipient(db,messageId);
 if(!current||current.customerId!==first.customerId||current.subjectHash!==first.subjectHash||current.recipientCipher!==first.recipientCipher)return await finish("skipped",null);
 if(!await eligible())return await finish("skipped",null);
 const result=await sendEncryptedConsultationAuto({...current,messageId,tokenCipher,retryKey,recheck:async()=>{const latest=await resolveEncryptedConsultationRecipient(db,messageId);return !!latest&&latest.customerId===current.customerId&&latest.subjectHash===current.subjectHash&&latest.recipientCipher===current.recipientCipher&&await eligible();}});
 if(result.status==="uncertain")return "confirmation_required";
 return await finish(result.status,result.reference);
 }catch{return "confirmation_required"}
}

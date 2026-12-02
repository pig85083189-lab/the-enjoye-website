import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveEncryptedConsultationRecipient } from "./encrypted-line-recipient";
import { sendEncryptedConsultationTest } from "./encrypted-line-test-transport";

export async function processEncryptedConsultationTest(db:SupabaseClient,messageId:string,tokenCipher:string){
 if(process.env.VERCEL_ENV!=="production"||process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN==="true"||
 process.env.CONSULTATION_LINE_SINGLE_TEST_ENABLED!=="true"||
 !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(messageId)||
 messageId!==process.env.CONSULTATION_LINE_SINGLE_TEST_MESSAGE_ID)return "disabled";
 const eligible=async()=>{
 const r=await db.rpc("live_consultation_line_decision",{p_message_id:messageId});
 return !r.error&&r.data==="eligible";
 };
 if(!await eligible())return "not_eligible";
 const first=await resolveEncryptedConsultationRecipient(db,messageId);
 if(!first||first.subjectHash!==process.env.CONSULTATION_LINE_SINGLE_TEST_SUBJECT_HASH)return "recipient_unavailable";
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
 const result=await sendEncryptedConsultationTest({...current,messageId,tokenCipher,retryKey});
 if(result.status==="uncertain")return "confirmation_required";
 return await finish(result.status,result.reference);
 }catch{return "confirmation_required"}
}

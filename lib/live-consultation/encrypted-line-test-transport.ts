import "server-only";
import { decryptConsultationRecipient } from "./recipient-crypto";
import { decryptLineCredential } from "@/lib/line/line-crypto";
import { probeConsultationLineProfile } from "./recipient-provider-probe";
import type { ConsultationLineResult } from "./line-transport";
import { CONSULTATION_ORG } from "./server";

export async function sendEncryptedConsultationTest(input:{
 messageId:string; customerId:string; subjectHash:string; recipientCipher:string;
 tokenCipher:string; retryKey:string;
}):Promise<ConsultationLineResult>{
 const result=(status:ConsultationLineResult["status"],reference:string|null=null):ConsultationLineResult=>({status,reference});
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(process.env.VERCEL_ENV!=="production"||
 process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN==="true"||
 process.env.CONSULTATION_LINE_SINGLE_TEST_ENABLED!=="true"||
 !uuid.test(input.messageId)||!uuid.test(input.customerId)||
 input.messageId!==process.env.CONSULTATION_LINE_SINGLE_TEST_MESSAGE_ID||
 input.subjectHash!==process.env.CONSULTATION_LINE_SINGLE_TEST_SUBJECT_HASH)return result("skipped");
 if(!uuid.test(input.retryKey))return result("failed");
 const subject=decryptConsultationRecipient(input.recipientCipher,CONSULTATION_ORG,input.subjectHash);
 const token=decryptLineCredential(input.tokenCipher);
 if(!subject||!token.ok||!token.plaintext.trim())return result("failed");
 if(await probeConsultationLineProfile(subject,token.plaintext)!=="line_profile_identity_verified")return result("skipped");
 try{
 const response=await fetch("https://api.line.me/v2/bot/message/push",{
 method:"POST",headers:{Authorization:"Bearer "+token.plaintext,"Content-Type":"application/json","X-Line-Retry-Key":input.retryKey},
 body:JSON.stringify({to:subject,messages:[{type:"text",text:"您的美容諮詢有新回覆囉！請返回會員中心查看最新訊息。\nhttps://the-enjoye-member.vercel.app/member"}]}),
 signal:AbortSignal.timeout(8000),cache:"no-store",redirect:"error"});
 const accepted=response.headers.get("x-line-accepted-request-id"),requestId=response.headers.get("x-line-request-id");
 if(response.ok)return result("sent",requestId?.slice(0,128)||null);
 if(response.status===409&&accepted)return result("sent",accepted.slice(0,128));
 if(response.status>=500||response.status===429||response.status===409)return result("uncertain");
 return result("failed",requestId?.slice(0,128)||null);
 }catch{return result("uncertain")}
}

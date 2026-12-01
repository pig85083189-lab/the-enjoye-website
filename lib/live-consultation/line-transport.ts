import "server-only";
import { createHash } from "node:crypto";
import { decryptLineCredential } from "@/lib/line/line-crypto";
import { evaluateLineDeliveryRecipient, type LineDeliveryRecipientSnapshot } from "@/lib/line/delivery/delivery-recipient";

export type ConsultationLineResult = { status: "sent" | "failed" | "skipped" | "uncertain"; reference: string | null };
export async function sendConsultationLine(input: {
 organizationId: string; customerId: string; subjectHash: string;
 recipientCipher: string; tokenCipher: string; recipient: LineDeliveryRecipientSnapshot;
 retryKey: string;
}): Promise<ConsultationLineResult> {
 const result = (status: ConsultationLineResult["status"], reference: string | null = null): ConsultationLineResult => ({status,reference});
 if(process.env.VERCEL_ENV !== "production" || process.env.BEAUTY_OS_CONSULTATION_LINE_OPEN !== "true" ||
    process.env.BEAUTY_OS_CONSULTATION_LINE_ORG !== input.organizationId ||
    input.organizationId !== "org-the-enjoye") return result("skipped");
 if(!evaluateLineDeliveryRecipient({organizationId:input.organizationId,recipientId:input.customerId,snapshot:input.recipient}).ok) return result("skipped");
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.retryKey)) return result("failed");
 const recipient=decryptLineCredential(input.recipientCipher), token=decryptLineCredential(input.tokenCipher);
 if(!recipient.ok||!token.ok||!token.plaintext.trim()||!/^U[0-9a-f]{32}$/i.test(recipient.plaintext))return result("failed");
 if(createHash("sha256").update(recipient.plaintext).digest("hex")!==input.subjectHash)return result("skipped");
 try{
  const response=await fetch("https://api.line.me/v2/bot/message/push",{
   method:"POST",headers:{"Authorization":"Bearer "+token.plaintext,"Content-Type":"application/json","X-Line-Retry-Key":input.retryKey},
   body:JSON.stringify({to:recipient.plaintext,messages:[{type:"text",text:"您的美容諮詢有新回覆囉！請返回會員中心查看最新訊息。\nhttps://the-enjoye-member.vercel.app/member"}]}),
   signal:AbortSignal.timeout(8000),cache:"no-store",redirect:"error"
  });
  const accepted=response.headers.get("x-line-accepted-request-id");
  const requestId=response.headers.get("x-line-request-id");
  if(response.ok)return result("sent",requestId?.slice(0,128)||null);
  if(response.status===409&&accepted)return result("sent",accepted.slice(0,128));
  if(response.status>=500||response.status===429||response.status===409)return result("uncertain");
  return result("failed",requestId?.slice(0,128)||null);
 }catch{return result("uncertain")}
}

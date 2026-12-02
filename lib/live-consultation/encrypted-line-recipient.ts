import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptConsultationRecipient } from "./recipient-crypto";
import { CONSULTATION_ORG, CONSULTATION_STAFF_ORG } from "./server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { tryGetSupabaseEnv } from "@/lib/supabase/env";

export async function resolveEncryptedConsultationRecipient(db:SupabaseClient,id:string,retryOnUnavailable=false):Promise<{customerId:string;subjectHash:string;recipientCipher:string}|null>{
 const unavailable=()=>{
  if(retryOnUnavailable)throw new Error("Consultation recipient verification temporarily unavailable");
  return null;
 };
 const m=await db.from("live_consultation_messages").select("conversation_id").eq("id",id).eq("organization_id",CONSULTATION_ORG).eq("sender_kind","staff").maybeSingle();
 if(m.error)return unavailable();
 if(!m.data)return null;
 const c=await db.from("live_consultation_conversations").select("line_subject_hash").eq("id",m.data.conversation_id).eq("organization_id",CONSULTATION_ORG).maybeSingle();
 if(c.error)return unavailable();
 if(!c.data)return null;
 const hash=c.data.line_subject_hash;
 const [registration,links,bindings]=await Promise.all([
 db.from("live_consultation_line_recipients").select("recipient_cipher,revoked_at,key_version").eq("organization_id",CONSULTATION_ORG).eq("line_subject_hash",hash).maybeSingle(),
 db.from("member_line_customer_links").select("customer_id,verified_at").eq("organization_id",CONSULTATION_ORG).eq("line_subject_hash",hash).limit(2),
 db.from("line_customer_bindings").select("unbound_at,blocked_at,status,customer_uuid").eq("organization_id",CONSULTATION_STAFF_ORG).eq("line_user_id_hash",hash).limit(2)
 ]);
 if(registration.error||links.error||bindings.error)return unavailable();
 if(!registration.data||!links.data?.length)return unavailable();
 if(registration.data.revoked_at||registration.data.key_version!==1||links.data?.length!==1||!links.data[0].verified_at)return null;
 const customerId=links.data[0].customer_id;
 if(!bindings.data||bindings.data.length>1||bindings.data.some(b=>b.unbound_at||b.blocked_at||b.status!=="active"||b.customer_uuid!==customerId))return null;
 const customer=await db.from("customers").select("status").eq("organization_id",CONSULTATION_ORG).eq("id",customerId).maybeSingle();
 if(customer.error)return unavailable();
 if(customer.data?.status!=="ACTIVE")return null;
 const env=tryGetSupabaseEnv();
 if(!env||env.url.replace(/\/$/,"")!=="https://knccefcxncglgpmvgqlp.supabase.co")return null;
 const formal=createServiceRoleClient();if(!formal)return null;
 const legacy=await formal.from("line_customer_bindings").select("status,unbound_at,customer_uuid").eq("organization_id",CONSULTATION_STAFF_ORG).eq("line_user_id_hash",hash).limit(2);
 if(legacy.error||!legacy.data)return unavailable();
 if(legacy.data.length>1||legacy.data.some(b=>b.unbound_at||b.status!=="active"||b.customer_uuid!==customerId))return null;
 const subject=decryptConsultationRecipient(registration.data.recipient_cipher,CONSULTATION_ORG,hash);
 if(!subject)return null;
 return {customerId,subjectHash:hash,recipientCipher:registration.data.recipient_cipher};
}

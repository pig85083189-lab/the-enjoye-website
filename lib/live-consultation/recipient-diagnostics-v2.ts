import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptConsultationRecipient } from "./recipient-crypto";
import { CONSULTATION_ORG, CONSULTATION_STAFF_ORG } from "./server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { OWNER_READ_LINE_TOKEN_CIPHER_RPC } from "@/lib/line/line-command";
import { decryptLineCredential } from "@/lib/line/line-crypto";
import { probeConsultationLineProfile } from "./recipient-provider-probe";
import { tryGetSupabaseEnv } from "@/lib/supabase/env";

export async function diagnoseConsultationRecipient(db:SupabaseClient,id:string):Promise<string>{
 const m=await db.from("live_consultation_messages").select("conversation_id").eq("id",id).eq("organization_id",CONSULTATION_ORG).eq("sender_kind","staff").maybeSingle();
 if(m.error||!m.data)return "recipient_not_eligible";
 const c=await db.from("live_consultation_conversations").select("line_subject_hash").eq("id",m.data.conversation_id).eq("organization_id",CONSULTATION_ORG).maybeSingle();
 if(c.error||!c.data)return "recipient_not_eligible";
 const hash=c.data.line_subject_hash;
 const [registration,links,bindings]=await Promise.all([
 db.from("live_consultation_line_recipients").select("recipient_cipher,revoked_at,key_version").eq("organization_id",CONSULTATION_ORG).eq("line_subject_hash",hash).maybeSingle(),
 db.from("member_line_customer_links").select("customer_id,verified_at").eq("organization_id",CONSULTATION_ORG).eq("line_subject_hash",hash).limit(2),
 db.from("line_customer_bindings").select("unbound_at,blocked_at,status,customer_uuid").eq("organization_id",CONSULTATION_STAFF_ORG).eq("line_user_id_hash",hash).limit(2)
 ]);
 if(registration.error||links.error||bindings.error)return "verification_unavailable";
 if(!registration.data)return "registration_required";
 if(registration.data.revoked_at||registration.data.key_version!==1||links.data?.length!==1||!links.data[0].verified_at)return "recipient_not_eligible";
 const customerId=links.data[0].customer_id;
 if(!bindings.data||bindings.data.length>1||bindings.data.some(b=>b.unbound_at||b.blocked_at||b.status!=="active"||b.customer_uuid!==customerId))return "recipient_not_eligible";
 const customer=await db.from("customers").select("status").eq("organization_id",CONSULTATION_ORG).eq("id",customerId).maybeSingle();
 if(customer.error||customer.data?.status!=="ACTIVE")return "recipient_not_eligible";
 const env=tryGetSupabaseEnv();
 if(!env||env.url.replace(/\/$/,"")!=="https://knccefcxncglgpmvgqlp.supabase.co")return "verification_unavailable";
 const formal=createServiceRoleClient();if(!formal)return "verification_unavailable";
 const legacy=await formal.from("line_customer_bindings").select("status,unbound_at").eq("organization_id",CONSULTATION_STAFF_ORG).eq("line_user_id_hash",hash).limit(2);
 if(legacy.error||!legacy.data)return "verification_unavailable";
 if(legacy.data.length>1||legacy.data.some(b=>b.unbound_at||b.status!=="active"))return "recipient_not_eligible";
 const subject=decryptConsultationRecipient(registration.data.recipient_cipher,CONSULTATION_ORG,hash);
 if(!subject)return "credential_invalid";
 const ownerDb=await createClient();
 const secret=await ownerDb.rpc(OWNER_READ_LINE_TOKEN_CIPHER_RPC,{p_organization_id:CONSULTATION_STAFF_ORG});
 const cipher=secret.data&&typeof secret.data==="object"&&"channel_access_token_cipher" in secret.data?String(secret.data.channel_access_token_cipher??""):"";
 if(secret.error||!cipher.startsWith("v1."))return "line_credential_unavailable";
 const token=decryptLineCredential(cipher);
 if(!token.ok||!token.plaintext.trim())return "line_credential_unavailable";
 return probeConsultationLineProfile(subject,token.plaintext);
}

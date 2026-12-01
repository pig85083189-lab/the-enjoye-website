import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { tryGetSupabaseEnv } from "@/lib/supabase/env";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CONSULTATION_ORG, CONSULTATION_STAFF_ORG } from "./server";
import { evaluateLineDeliveryRecipient } from "@/lib/line/delivery/delivery-recipient";

export async function resolveConsultationLineRecipient(db: SupabaseClient,messageId:string){
 const org=CONSULTATION_STAFF_ORG;
 const env=tryGetSupabaseEnv();
 if(process.env.VERCEL_ENV!=="production"||!env||env.url.replace(/\/$/,"")!=="https://knccefcxncglgpmvgqlp.supabase.co")return null;
 const formalDb=createServiceRoleClient();
 if(!formalDb)return null;
 const m=await db.from("live_consultation_messages").select("conversation_id").eq("id",messageId).eq("organization_id",CONSULTATION_ORG).eq("sender_kind","staff").maybeSingle();
 if(m.error||!m.data)return null;
 const c=await db.from("live_consultation_conversations").select("line_subject_hash").eq("id",m.data.conversation_id).eq("organization_id",CONSULTATION_ORG).maybeSingle();
 if(c.error||!c.data)return null;
 const hash=c.data.line_subject_hash;
 const links=await db.from("member_line_customer_links").select("customer_id").eq("organization_id",CONSULTATION_ORG).eq("line_subject_hash",hash).not("verified_at","is",null).limit(2);
 if(links.error||links.data?.length!==1)return null;
 const customerId=links.data[0].customer_id;
 const bindings=await db.from("line_customer_bindings").select("id,customer_uuid,verified,status,confirmed_at,captured_at,bind_method,unbound_at,blocked_at").eq("organization_id",org).eq("line_user_id_hash",hash).limit(51);
 if(bindings.error||!bindings.data||bindings.data.length!==1)return null;
 const b=bindings.data[0];
 if(b.customer_uuid!==customerId||b.unbound_at||b.blocked_at)return null;
 const [customer,secret,account,token]=await Promise.all([
 db.from("customers").select("id,status").eq("organization_id",CONSULTATION_ORG).eq("id",customerId).maybeSingle(),
 db.from("line_customer_binding_secrets").select("line_user_id_cipher").eq("organization_id",org).eq("binding_id",b.id).maybeSingle(),
 formalDb.from("line_official_accounts").select("token_configured").eq("organization_id",org).maybeSingle(),
 formalDb.from("line_official_account_secrets").select("channel_access_token_cipher").eq("organization_id",org).maybeSingle()
 ]);
 if(customer.error||!customer.data||customer.data.status!=="ACTIVE"||secret.error||!secret.data?.line_user_id_cipher||account.error||account.data?.token_configured!==true||token.error||!token.data?.channel_access_token_cipher)return null;
 const formalBinding=await formalDb.from("line_customer_bindings").select("id,customer_uuid,verified,status,confirmed_at,captured_at,bind_method,unbound_at").eq("organization_id",org).eq("line_user_id_hash",hash).limit(2);
 if(formalBinding.error||formalBinding.data?.length!==1)return null;
 const fb=formalBinding.data[0];
 const bookingOrg="f59c48df-68d1-4718-822c-f03e21aa5d9d";
 const pairs=await db.from("member_booking_finance_identity_links").select("booking_customer_id,finance_confirmation_id,revoked_at").eq("organization_id",CONSULTATION_ORG).eq("booking_organization_id",bookingOrg).eq("finance_customer_id",customerId).limit(2);
 if(pairs.error||pairs.data?.length!==1||pairs.data[0].revoked_at||pairs.data[0].booking_customer_id!==fb.customer_uuid)return null;
 const confirmation=await db.from("member_finance_binding_challenges").select("id").eq("id",pairs.data[0].finance_confirmation_id).eq("organization_id",CONSULTATION_ORG).eq("confirmed_customer_id",customerId).eq("status","CONFIRMED").not("confirmed_at","is",null).maybeSingle();
 if(confirmation.error||!confirmation.data)return null;
 const bookingCustomer=await formalDb.from("customers").select("id,status").eq("organization_id",bookingOrg).eq("id",fb.customer_uuid).maybeSingle();
 if(bookingCustomer.error||bookingCustomer.data?.status!=="ACTIVE")return null;
 if(fb.unbound_at||fb.verified!==true||fb.status!=="active"||!fb.confirmed_at||!fb.captured_at||fb.bind_method!=="webhook_code")return null;
 const formalSecret=await formalDb.from("line_customer_binding_secrets").select("line_user_id_cipher").eq("organization_id",org).eq("binding_id",fb.id).maybeSingle();
 if(formalSecret.error||!formalSecret.data?.line_user_id_cipher)return null;
 const recipient={organizationId:org,customerId,verified:b.verified===true,status:b.status,confirmedAt:b.confirmed_at,capturedAt:b.captured_at,bindMethod:b.bind_method,hasSecret:true,customerStatus:customer.data.status};
 if(!evaluateLineDeliveryRecipient({organizationId:org,recipientId:customerId,snapshot:recipient}).ok)return null;
 return {organizationId:org,customerId,subjectHash:hash,recipientCipher:formalSecret.data.line_user_id_cipher,tokenCipher:token.data.channel_access_token_cipher,recipient};
}

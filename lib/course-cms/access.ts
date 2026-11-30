import "server-only";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createClient } from "@supabase/supabase-js";

export async function courseCmsAccess() {
 const auth=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(auth.status!=="ok"||!["OWNER","MANAGER"].includes(auth.membership.role))return null;
 // Staff-app operational tenant key is not a Supabase UUID. Resolve against
 // canonical organizations using a server-side allowlist, not a client parameter.
 if(auth.membership.organizationId!=="org-the-enjoye")return null;
 const configuredUrl=process.env.BEAUTY_OS_SUPABASE_URL;
 const key=process.env.BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY;
 if(configuredUrl!=="https://bfzquejrtgqzzarhkiya.supabase.co"||!key)return null;
 const db=createClient(configuredUrl,key,{auth:{persistSession:false,autoRefreshToken:false}});
 return {db,organizationId:"62bd49b6-a4c3-4da1-b53e-4746923685f1",userId:auth.membership.authUserId};
}
export function courseBookingCatalog(){
 const url=process.env.COURSE_CMS_BOOKING_SUPABASE_URL;
 const key=process.env.COURSE_CMS_BOOKING_SUPABASE_SERVICE_ROLE_KEY;
 if(url!=="https://knccefcxncglgpmvgqlp.supabase.co"||!key)return null;
 return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
}
export const COURSE_BOOKING_ORG="f59c48df-68d1-4718-822c-f03e21aa5d9d";
export const COURSE_FIELDS="id,organization_id,service_id,slug,title,category,html,cover_url,seo_title,seo_description,faq,keywords,og_image,canonical_url,noindex,display_mode,updated_at";
export const PUBLISHED_FIELDS="draft_id,organization_id,service_id,slug,title,category,sanitized_html,cover_url,seo_title,seo_description,faq,keywords,og_image,canonical_url,noindex,display_mode,published_at";
export function validSlug(value:unknown){return typeof value==="string"&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)&&value.length<=120;}
export function validString(value:unknown,max=500){return typeof value==="string"&&value.length<=max?value:null;}
export function faqList(value:unknown){
 if(!Array.isArray(value)||value.length>30)return null;
 const rows=[] as {question:string;answer:string}[];
 for(const item of value){if(!item||typeof item.question!=="string"||typeof item.answer!=="string"||!item.question.trim()||item.question.length>300||item.answer.length>3000)return null;rows.push({question:item.question.trim(),answer:item.answer.trim()});}
 return rows;
}

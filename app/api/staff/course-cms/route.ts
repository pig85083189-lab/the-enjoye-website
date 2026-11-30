import {NextRequest,NextResponse} from "next/server";
import {courseBookingCatalog,COURSE_BOOKING_ORG,courseCmsAccess,COURSE_FIELDS,validSlug,validString,faqList} from "@/lib/course-cms/access";
import {sanitizeCourseHtml} from "@/lib/course-cms/sanitize";

export const dynamic="force-dynamic";
const fail=(message:string,status=400)=>NextResponse.json({error:message},{status});
export async function GET(){
 const access=await courseCmsAccess();if(!access)return fail("沒有課程介紹管理權限",403);
 const {db,organizationId}=access;
 const booking=courseBookingCatalog();if(!booking)return fail("正式預約課程連線尚未設定",503);
 const [{data:services,error:serviceError},{data:drafts,error:draftError},{data:published,error:publishError}]=await Promise.all([
  booking.from("services").select("id,app_id,name,category,duration_minutes,price_minor,is_active").eq("organization_id",COURSE_BOOKING_ORG).neq("id","bd4c1822-5375-48b6-a4f4-dd231da10ef2").order("name").limit(300),
  db.from("course_cms_drafts").select(COURSE_FIELDS).eq("organization_id",organizationId).order("updated_at",{ascending:false}).limit(300),
  db.from("course_cms_publications").select("service_id,published_at,slug").eq("organization_id",organizationId).limit(300)
 ]);
 if(serviceError||draftError||publishError)return fail("課程資料讀取失敗",500);
 return NextResponse.json({services,drafts,published});
}
export async function POST(request:NextRequest){
 const access=await courseCmsAccess();if(!access)return fail("沒有課程介紹管理權限",403);
 const {db,organizationId,userId}=access;
 const booking=courseBookingCatalog();if(!booking)return fail("正式預約課程連線尚未設定",503);
 const origin=request.headers.get("origin");if(origin&&origin!==request.nextUrl.origin)return fail("跨站操作不允許",403);
 let body:Record<string,unknown>;try{body=await request.json()}catch{return fail("資料格式不正確")}
 const action=body.action;
 const serviceId=typeof body.serviceId==="string"?body.serviceId:"";
 if(serviceId==="bd4c1822-5375-48b6-a4f4-dd231da10ef2")return fail("測試課程不可編輯",404);
 if(!/^[0-9a-f-]{36}$/.test(serviceId))return fail("服務 ID 格式不正確");
 const {data:service,error:se}=await booking.from("services").select("id,name,category,is_active").eq("id",serviceId).eq("organization_id",COURSE_BOOKING_ORG).maybeSingle();
 if(se||!service)return fail("找不到服務項目",404);
 const {data:prior}=await db.from("course_cms_drafts").select(COURSE_FIELDS).eq("organization_id",organizationId).eq("service_id",serviceId).maybeSingle();
 if(action==="save"){
  const slug=body.slug,title=body.title,html=body.html;
  const faq=faqList(body.faq);
  if(!validSlug(slug)||!validString(title,200)||!(title as string).trim()||!validString(html,500000)||!faq)return fail("標題、網址、HTML 或 FAQ 不符合規格");
  const fields=["category","coverUrl","seoTitle","seoDescription","keywords","ogImage","canonicalUrl"] as const;
  const values:Record<string,string|null>={};
  for(const field of fields){const val=body[field];if(val!==null&&val!==undefined&&!validString(val,field==="keywords"?1500:500))return fail("欄位超出長度限制");values[field]=(val as string|null|undefined)??null;}
  const canonical=values.canonicalUrl;
  const safelyParsed=(url:string)=>{try{return new URL(url)}catch{return null}};
  if(canonical&&(!/^https:\/\//.test(canonical)||safelyParsed(canonical)?.origin!=="https://the-enjoye-member.vercel.app"))return fail("Canonical 必須使用會員正式網域");
  for(const field of ["coverUrl","ogImage"] as const){const url=values[field];if(url&&(!/^https:\/\//.test(url)||safelyParsed(url)?.origin!=="https://bfzquejrtgqzzarhkiya.supabase.co"||!safelyParsed(url)?.pathname.startsWith("/storage/v1/object/public/course-cms-media/")))return fail("圖片必須先上傳至課程媒體庫");}
  // Draft HTML remains editable; publication always sanitizes independently.
  if(body.display_mode!==undefined&&!["default","full_bleed"].includes(String(body.display_mode)))return fail("版型設定不正確");
  const draft={display_mode:body.display_mode??prior?.display_mode??"default",organization_id:organizationId,service_id:serviceId,slug,title:(title as string).trim(),category:values.category??service.category??"",html,cover_url:values.coverUrl,seo_title:values.seoTitle,seo_description:values.seoDescription,keywords:values.keywords??"",og_image:values.ogImage,canonical_url:canonical,noindex:body.noindex===true,faq,updated_at:new Date().toISOString()};
  const {data,error}=await db.from("course_cms_drafts").upsert(draft,{onConflict:"organization_id,service_id"}).select(COURSE_FIELDS).single();
  if(error||!data)return fail("草稿儲存失敗，網址可能已被使用",409);
  const {error:versionError}=await db.from("course_cms_versions").insert({draft_id:data.id,organization_id:organizationId,editor_auth_user_id:userId??null,snapshot:data});
  if(versionError)return fail("草稿已儲存，但版本紀錄失敗",500);
  return NextResponse.json({draft:data});
 }
 if(!prior)return fail("請先儲存草稿",400);
 if(action==="unpublish"){
  const {error}=await db.from("course_cms_publications").delete().eq("draft_id",prior.id).eq("organization_id",organizationId);
  if(error)return fail("取消發布失敗",500);
  return NextResponse.json({published:false});
 }
 if(action==="publish"){
  if(!service.is_active)return fail("停售課程不可發布",409);
  const clean=sanitizeCourseHtml(prior.html);
  if(!clean.trim())return fail("請先編輯課程介紹內容");
  const {data:existing}=await db.from("course_cms_publications").select("slug").eq("draft_id",prior.id).eq("organization_id",organizationId).maybeSingle();
  // Reserved historic slugs must not be reused for a different course.
  const {data:oldRedirect}=await db.from("course_cms_redirects").select("new_slug").eq("organization_id",organizationId).eq("old_slug",prior.slug).maybeSingle();
  if(oldRedirect&&oldRedirect.new_slug!==prior.slug)return fail("此網址曾經轉址，請使用其他網址",409);
  const publication={display_mode:prior.display_mode,draft_id:prior.id,organization_id:organizationId,service_id:serviceId,slug:prior.slug,title:prior.title,category:prior.category,sanitized_html:clean,cover_url:prior.cover_url,seo_title:prior.seo_title,seo_description:prior.seo_description,faq:prior.faq,keywords:prior.keywords,og_image:prior.og_image,canonical_url:prior.canonical_url,noindex:prior.noindex,published_at:new Date().toISOString()};
  const {error}=await db.from("course_cms_publications").upsert(publication,{onConflict:"draft_id"});
  if(error)return fail("發布失敗，請檢查網址是否重複",409);
  if(existing&&existing.slug!==prior.slug){
   await db.from("course_cms_redirects").upsert({organization_id:organizationId,old_slug:existing.slug,new_slug:prior.slug},{onConflict:"organization_id,old_slug"});
  }
  return NextResponse.json({published:true});
 }
 return fail("不支援的動作");
}

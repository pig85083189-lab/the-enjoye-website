import {NextRequest,NextResponse} from "next/server";
import {courseCmsAccess,courseBookingCatalog,COURSE_BOOKING_ORG,validSlug,validString,faqList} from "@/lib/course-cms/access";
import {sanitizeCourseHtml} from "@/lib/course-cms/sanitize";
export const dynamic="force-dynamic";
const fail=(error:string,status=400)=>NextResponse.json({error},{status});
export async function GET(){
 const access=await courseCmsAccess();if(!access)return fail("沒有內容管理權限",403);
 const {db,organizationId}=access;
 const [drafts,published]=await Promise.all([db.from("care_article_drafts").select("*").eq("organization_id",organizationId).order("sort_order").order("updated_at",{ascending:false}),db.from("care_article_publications").select("article_id,slug,published_at").eq("organization_id",organizationId)]);
 if(drafts.error||published.error)return fail("文章讀取失敗",500);
 return NextResponse.json({drafts:drafts.data,published:published.data});
}
export async function POST(req:NextRequest){
 const access=await courseCmsAccess();if(!access)return fail("沒有內容管理權限",403);
 if(req.headers.get("origin")&&req.headers.get("origin")!==req.nextUrl.origin)return fail("跨站操作不允許",403);
 const {db,organizationId}=access;
 let b:Record<string,unknown>;try{b=await req.json();if(!b||typeof b!=="object")throw Error()}catch{return fail("資料格式不正確")}
 const id=b.id;
 if(id!=null&&(typeof id!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))return fail("文章 ID 不正確");
 let prior=null;
 if(id){const r=await db.from("care_article_drafts").select("*").eq("organization_id",organizationId).eq("id",id).maybeSingle();if(r.error||!r.data)return fail("找不到文章",404);prior=r.data}
 if(b.action==="save"){
 const faq=faqList(b.faq);
 if(!validSlug(b.slug)||typeof b.title!=="string"||!b.title.trim()||b.title.length>200||typeof b.html!=="string"||b.html.length>500000||!faq)return fail("標題、網址、HTML 或 FAQ 不符合規格");
 const fields=["category","cover_url","seo_title","seo_description","keywords","og_image","canonical_url"] as const;
 const values:Record<string,string|null>={};
 for(const field of fields){const v=b[field];if(v!=null&&validString(v,field==="keywords"?1500:500)===null)return fail("欄位超出長度限制");values[field]=typeof v==="string"?v:null}
 for(const field of ["cover_url","og_image"]){const v=values[field];if(v&&!v.startsWith("https://bfzquejrtgqzzarhkiya.supabase.co/storage/v1/object/public/course-cms-media/"))return fail("圖片必須來自媒體庫")}
 if(values.canonical_url){try{if(new URL(values.canonical_url).origin!=="https://the-enjoye-member.vercel.app")throw Error()}catch{return fail("Canonical 網址不正確")}}
 const related=b.related_service_id||null;
 if(related){if(typeof related!=="string"||related==="bd4c1822-5375-48b6-a4f4-dd231da10ef2")return fail("關聯課程不正確");const booking=courseBookingCatalog();if(!booking)return fail("課程連線未設定",503);const r=await booking.from("services").select("id").eq("organization_id",COURSE_BOOKING_ORG).eq("id",related).eq("is_active",true).maybeSingle();if(r.error||!r.data)return fail("關聯課程不存在或停售")}
 const sort=typeof b.sort_order==="number"&&Number.isInteger(b.sort_order)&&Math.abs(b.sort_order)<=100000?b.sort_order:0;
 if(b.display_mode!==undefined&&!["default","full_bleed"].includes(String(b.display_mode)))return fail("版型設定不正確");
 const row={display_mode:b.display_mode??prior?.display_mode??"default",...values,category:values.category||"",keywords:values.keywords||"",organization_id:organizationId,slug:b.slug,title:b.title.trim(),html:b.html,faq,noindex:b.noindex===true,related_service_id:related,sort_order:sort,updated_at:new Date().toISOString()};
 const q=prior?db.from("care_article_drafts").update(row).eq("id",id).eq("organization_id",organizationId):db.from("care_article_drafts").insert(row);
 const r=await q.select("*").single();if(r.error)return fail("儲存失敗，請檢查網址是否重複",409);return NextResponse.json({draft:r.data});
 }
 if(!prior)return fail("請先儲存文章");
 if(b.action==="unpublish"){const r=await db.from("care_article_publications").delete().eq("article_id",prior.id).eq("organization_id",organizationId);return r.error?fail("取消發布失敗",500):NextResponse.json({published:false})}
 if(b.action==="publish"){
 const clean=sanitizeCourseHtml(prior.html);if(!clean.trim())return fail("請先填寫文章內容");
 const {id:article_id,html,updated_at,...fields}=prior;
 const r=await db.from("care_article_publications").upsert({...fields,article_id,sanitized_html:clean,published_at:new Date().toISOString()},{onConflict:"article_id"});
 return r.error?fail("發布失敗，請檢查網址",409):NextResponse.json({published:true});
 }
 return fail("不支援的操作");
}

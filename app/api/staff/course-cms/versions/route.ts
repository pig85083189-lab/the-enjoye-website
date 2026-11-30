import {NextRequest,NextResponse} from "next/server";
import {courseBookingCatalog,COURSE_BOOKING_ORG,courseCmsAccess,COURSE_FIELDS} from "@/lib/course-cms/access";
export const dynamic="force-dynamic";
const deny=(message:string,status=400)=>NextResponse.json({error:message},{status});
async function scoped(req:NextRequest){
 const access=await courseCmsAccess();if(!access)return null;
 const serviceId=req.nextUrl.searchParams.get("serviceId");
 if(!serviceId||!/^[0-9a-f-]{36}$/.test(serviceId))return null;
 const booking=courseBookingCatalog();if(!booking)return null;
 const {data:service,error}=await booking.from("services").select("id").eq("id",serviceId).eq("organization_id",COURSE_BOOKING_ORG).maybeSingle();
 if(error||!service)return null;
 return {...access,serviceId};
}
export async function GET(req:NextRequest){
 const scope=await scoped(req);if(!scope)return deny("無權查看版本或服務不存在",403);
 const {data:draft}=await scope.db.from("course_cms_drafts").select("id").eq("organization_id",scope.organizationId).eq("service_id",scope.serviceId).maybeSingle();
 if(!draft)return NextResponse.json({versions:[]});
 const {data,error}=await scope.db.from("course_cms_versions").select("id,saved_at,editor_auth_user_id").eq("organization_id",scope.organizationId).eq("draft_id",draft.id).order("saved_at",{ascending:false}).limit(30);
 if(error)return deny("版本讀取失敗",500);
 return NextResponse.json({versions:data});
}
export async function POST(req:NextRequest){
 const scope=await scoped(req);if(!scope)return deny("無權還原版本或服務不存在",403);
 const origin=req.headers.get("origin");if(origin&&origin!==req.nextUrl.origin)return deny("跨站操作不允許",403);
 let data:{versionId?:unknown};try{data=await req.json()}catch{return deny("資料格式不正確")}
 const id=Number(data.versionId);if(!Number.isSafeInteger(id)||id<1)return deny("版本 ID 不正確");
 const {data:draft}=await scope.db.from("course_cms_drafts").select("id").eq("organization_id",scope.organizationId).eq("service_id",scope.serviceId).maybeSingle();
 if(!draft)return deny("找不到草稿",404);
 const {data:version,error}=await scope.db.from("course_cms_versions").select("snapshot").eq("organization_id",scope.organizationId).eq("draft_id",draft.id).eq("id",id).maybeSingle();
 if(error||!version)return deny("找不到版本",404);
 const source=version.snapshot as Record<string,unknown>;
 const fields=["slug","title","category","html","cover_url","seo_title","seo_description","faq","keywords","og_image","canonical_url","noindex"];
 const patch:Object=Object.fromEntries(fields.map(key=>[key,source[key]]));
 const {data:restored,error:saveError}=await scope.db.from("course_cms_drafts").update({...patch,updated_at:new Date().toISOString()}).eq("id",draft.id).eq("organization_id",scope.organizationId).select(COURSE_FIELDS).single();
 if(saveError||!restored)return deny("還原失敗",409);
 await scope.db.from("course_cms_versions").insert({draft_id:draft.id,organization_id:scope.organizationId,editor_auth_user_id:scope.userId??null,snapshot:restored});
 return NextResponse.json({draft:restored});
}
import {NextRequest,NextResponse} from "next/server";
import {courseCmsAccess,courseBookingCatalog,COURSE_BOOKING_ORG} from "@/lib/course-cms/access";
const bad=(error:string,status=400)=>NextResponse.json({error},{status});
async function resolve(id:string){
 const access=await courseCmsAccess();const db=courseBookingCatalog();
 if(!access||!db)return null;
 if(!/^[a-zA-Z0-9_-]{1,120}$/.test(id))return null;
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
 const {data,error}=await db.from("services").select("id,booking_cover_url").eq("organization_id",COURSE_BOOKING_ORG).eq(uuid?"id":"app_id",id).maybeSingle();
 if(error||!data)return null;
 return {access,db,service:data};
}
export async function GET(req:NextRequest){
 const ctx=await resolve(req.nextUrl.searchParams.get("id")||"");
 if(!ctx)return bad("找不到正式預約課程或沒有管理權限",404);
 return NextResponse.json({url:ctx.service.booking_cover_url});
}
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!==req.nextUrl.origin)return bad("跨站操作不允許",403);
 const body=await req.json().catch(()=>null);
 if(!body||typeof body.id!=="string")return bad("缺少課程");
 const ctx=await resolve(body.id);if(!ctx)return bad("找不到正式預約課程或沒有管理權限",404);
 const url=body.url;
 if(url!==null){
 if(typeof url!=="string"||!url.startsWith("https://bfzquejrtgqzzarhkiya.supabase.co/storage/v1/object/public/course-cms-media/"+ctx.access.organizationId+"/"))return bad("請選擇媒體庫圖片");
 const path=url.split("/course-cms-media/")[1];
 const {data,error}=await ctx.access.db.from("course_cms_media").select("content_type").eq("organization_id",ctx.access.organizationId).eq("bucket_path",path).maybeSingle();
 if(error||!data||!data.content_type.startsWith("image/"))return bad("圖片不存在");
 }
 const {error}=await ctx.db.from("services").update({booking_cover_url:url}).eq("organization_id",COURSE_BOOKING_ORG).eq("id",ctx.service.id);
 if(error)return bad("封面儲存失敗",500);
 return NextResponse.json({url});
}

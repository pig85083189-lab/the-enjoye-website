import {NextRequest,NextResponse} from "next/server";
import {randomUUID} from "node:crypto";
import {courseCmsAccess} from "@/lib/course-cms/access";
export const runtime="nodejs";
const bad=(message:string,status=400)=>NextResponse.json({error:message},{status});
export async function GET(){
 const access=await courseCmsAccess();if(!access)return bad("沒有媒體管理權限",403);
 const {data,error}=await access.db.from("course_cms_media").select("id,bucket_path,content_type,alt_text,created_at").eq("organization_id",access.organizationId).order("created_at",{ascending:false}).limit(120);
 if(error)return bad("媒體資料讀取失敗",500);
 return NextResponse.json({media:(data||[]).map(item=>({...item,url:access.db.storage.from("course-cms-media").getPublicUrl(item.bucket_path).data.publicUrl}))});
}
export async function POST(req:NextRequest){
 const access=await courseCmsAccess();if(!access)return bad("沒有媒體管理權限",403);
 const origin=req.headers.get("origin");if(origin&&origin!==req.nextUrl.origin)return bad("跨站操作不允許",403);
 const type=req.headers.get("content-type")??"";
 if(!type.startsWith("multipart/form-data"))return bad("請上傳圖片或 MP4");
 let form:FormData;try{form=await req.formData()}catch{return bad("檔案無法讀取")}
 const file=form.get("file"),alt=form.get("alt");
 if(!(file instanceof File))return bad("缺少檔案");
 const mime=file.type.toLowerCase(),extensions:Record<string,string>={"image/jpeg":"jpg","image/png":"png","image/webp":"webp","image/gif":"gif","video/mp4":"mp4"};
 if(!(mime in extensions))return bad("只接受 JPEG、PNG、WebP、GIF 或 MP4");
 if(file.size<1||file.size>50*1024*1024)return bad("檔案必須小於 50MB");
 const bytes=new Uint8Array(await file.arrayBuffer());
 const check=(...parts:number[])=>parts.every((n,i)=>bytes[i]===n);
 const verified=mime==="image/jpeg"?check(255,216,255):mime==="image/png"?check(137,80,78,71,13,10,26,10):mime==="image/gif"?check(71,73,70,56):mime==="image/webp"?check(82,73,70,70)&&String.fromCharCode(...bytes.slice(8,12))==="WEBP":bytes.length>=12&&String.fromCharCode(...bytes.slice(4,8))==="ftyp";
 if(!verified)return bad("檔案內容與類型不符");
 const path=access.organizationId+"/"+randomUUID()+"."+extensions[mime];
 const {error}=await access.db.storage.from("course-cms-media").upload(path,bytes,{contentType:mime,upsert:false,cacheControl:"3600"});
 if(error)return bad("媒體上傳失敗",500);
 const {data}=access.db.storage.from("course-cms-media").getPublicUrl(path);
 const meta=await access.db.from("course_cms_media").insert({organization_id:access.organizationId,bucket_path:path,content_type:mime,alt_text:typeof alt==="string"?alt.slice(0,300):""});
 if(meta.error){await access.db.storage.from("course-cms-media").remove([path]);return bad("媒體紀錄儲存失敗",500)}
 return NextResponse.json({url:data.publicUrl,mime,alt:typeof alt==="string"?alt.slice(0,300):""});
}

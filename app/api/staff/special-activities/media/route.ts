import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
export const dynamic="force-dynamic";
const bucket="special-activity-media";
const prefix="62bd49b6-a4c3-4da1-b53e-4746923685f1/";
const types:Record<string,string>={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif","video/mp4":"mp4","audio/mpeg":"mp3","audio/wav":"wav","audio/mp4":"m4a"};
async function authorized(){const a=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});return a.status==="ok"&&a.membership.isActive&&["OWNER","MANAGER"].includes(a.membership.role);}
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(req:Request){
if(!await authorized()||req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"無操作權限"},403);
const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
let f;try{f=await req.formData()}catch{return reply({error:"素材格式錯誤"},400)}
const file=f.get("file");if(!(file instanceof File)||!types[file.type]||file.size<1||file.size>3*1024*1024)return reply({error:"素材格式不支援或超過 3 MB"},400);
const path=prefix+crypto.randomUUID()+"."+types[file.type];
const r=await db.storage.from(bucket).upload(path,file,{contentType:file.type,upsert:false});if(r.error)return reply({error:"上傳失敗"},503);
return reply({path});
}
export async function GET(req:Request){
if(!await authorized())return reply({error:"無操作權限"},403);
const path=new URL(req.url).searchParams.get("path")||"";
if(!path.startsWith(prefix)||! /^[0-9a-f-]{36}\.(png|jpg|webp|gif|mp4|mp3|wav|m4a)$/.test(path.slice(prefix.length)))return reply({error:"素材路徑錯誤"},400);
const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
const r=await db.storage.from(bucket).createSignedUrl(path,3600);if(r.error)return reply({error:"素材讀取失敗"},404);
return NextResponse.redirect(r.data.signedUrl,302);
}

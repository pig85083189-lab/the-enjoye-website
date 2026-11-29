import {NextResponse} from "next/server";
import {getAuthenticatedStaffMembership} from "@/lib/staff-auth/server";
import {createServiceRoleClient} from "@/lib/supabase/admin";
import {randomUUID} from "node:crypto";
export const runtime="nodejs";
export async function POST(request:Request){
 const fail=(status:number)=>NextResponse.json({ok:false},{status});
 const auth=await getAuthenticatedStaffMembership();if(auth.status!=="ok")return fail(401);
 if(!["OWNER","MANAGER","ADMIN"].includes(auth.membership.role)||request.headers.get("origin")!==new URL(request.url).origin)return fail(403);
 if(Number(request.headers.get("content-length"))>3700000)return fail(413);
 const db=createServiceRoleClient();if(!db)return fail(503);
 const org=await db.from("organizations").select("id").eq("app_id",auth.membership.organizationId).maybeSingle();if(org.error||!org.data)return fail(503);
 try{
 const form=await request.formData(),file=form.get("image");if(!(file instanceof File)||file.size<12||file.size>3500000)return fail(400);
 const bytes=new Uint8Array(await file.arrayBuffer());
 const jpg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
 const png=[137,80,78,71,13,10,26,10].every((x,i)=>bytes[i]===x);
 const webp=String.fromCharCode(...bytes.slice(0,4))==="RIFF"&&String.fromCharCode(...bytes.slice(8,12))==="WEBP";
 const ext=jpg&&file.type==="image/jpeg"?"jpg":png&&file.type==="image/png"?"png":webp&&file.type==="image/webp"?"webp":null;if(!ext)return fail(400);
 const path=org.data.id+"/"+randomUUID()+"."+ext;
 const result=await db.storage.from("booking-addon-images").upload(path,bytes,{contentType:file.type,upsert:false});if(result.error)return fail(503);
 return NextResponse.json({url:db.storage.from("booking-addon-images").getPublicUrl(path).data.publicUrl});
 }catch{return fail(400)}
}

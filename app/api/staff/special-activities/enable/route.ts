import {NextResponse} from "next/server";
import {getAuthenticatedStaffMembership} from "@/lib/staff-auth/server";
import {createBeautyOsFinanceClient} from "@/lib/supabase/beauty-os-finance";
export const dynamic="force-dynamic";
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(req:Request){
 if(req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"來源驗證失敗"},403);
 const a=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(a.status!=="ok"||!a.membership.isActive||!["OWNER","MANAGER"].includes(a.membership.role))return reply({error:"無操作權限"},403);
 try{
 const raw=await req.text();if(raw.length>1024)return reply({error:"格式錯誤"},400);
 const x=JSON.parse(raw);
 if(!x||typeof x.id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x.id)||typeof x.updated_at!=="string"||!Number.isFinite(Date.parse(x.updated_at)))return reply({error:"活動版本格式錯誤"},400);
 if(x.id==="1f394965-143c-4c0d-a24c-74ba09ecd90b")return reply({error:"課程自由福袋使用原有發布流程"},403);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const r=await db.rpc("special_activity_enable_qualification",{p_org:"62bd49b6-a4c3-4da1-b53e-4746923685f1",p_activity:x.id,p_version:x.updated_at});
 if(r.error)return reply({error:"啟用失敗，請確認活動版本、獎池及參加資格"},409);
 return reply({initialized:r.data});
 }catch{return reply({error:"啟用暫時無法完成"},503);}
}

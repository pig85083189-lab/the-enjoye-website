import {NextResponse} from "next/server";
import {getAuthenticatedStaffMembership} from "@/lib/staff-auth/server";
import {createBeautyOsFinanceClient} from "@/lib/supabase/beauty-os-finance";
export const dynamic="force-dynamic";
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function GET(req:Request){
 const a=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(a.status!=="ok"||!a.membership.isActive||!["OWNER","MANAGER"].includes(a.membership.role))return reply({error:"無操作權限"},403);
 const q=(new URL(req.url).searchParams.get("q")??"").trim();
 if(q.length<2||q.length>60||! /^[\p{L}\p{N} +\-]+$/u.test(q))return reply({error:"請輸入至少兩個姓名或電話字元"},400);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const base=db.from("customers").select("id,full_name,phone").eq("organization_id","62bd49b6-a4c3-4da1-b53e-4746923685f1").eq("status","ACTIVE");
 const r=await (/^[0-9+ -]+$/.test(q)?base.ilike("phone","%"+q+"%"):base.ilike("full_name","%"+q+"%")).order("full_name").limit(20);
 if(r.error)return reply({error:"搜尋失敗"},503);
 return reply({customers:(r.data??[]).map(c=>({id:c.id,name:c.full_name,phoneHint:c.phone?String(c.phone).slice(-4):""}))});
}

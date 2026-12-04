import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
export const dynamic="force-dynamic";
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function GET(){
 const auth=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
 if(auth.status!=="ok"||!auth.membership.isActive||!["OWNER","MANAGER"].includes(auth.membership.role))return reply({error:"無操作權限"},403);
 const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
 const events=await db.from("member_care_events").select("kind,campaign_id,created_at").eq("organization_id",org).order("created_at",{ascending:false}).limit(100);
 if(events.error)return reply({error:"紀錄讀取失敗"},503);
 if(!events.data.length)return reply({history:[]});
 const campaigns=await db.from("member_broadcast_campaigns").select("id,title,status").eq("organization_id",org).in("id",events.data.map(e=>e.campaign_id));
 if(campaigns.error)return reply({error:"紀錄讀取失敗"},503);
 const byId=new Map(campaigns.data.map(c=>[c.id,c]));
 return reply({history:events.data.map(e=>({kind:e.kind,id:e.campaign_id,created_at:e.created_at,title:byId.get(e.campaign_id)?.title??"",status:byId.get(e.campaign_id)?.status??"unknown"}))});
}

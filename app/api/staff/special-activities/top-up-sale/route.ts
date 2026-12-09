import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { idPattern } from "@/lib/special-activities/qualification";

const org="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const messages:Record<string,string>={
  display:"請先發布最新版本的展示與條款。",
  approval:"最新雲端版本尚未核准，或與核准內容不同。",
  period:"活動尚未開始、已結束，或日期格式無效。",
  payment:"請確認福袋商品、售價、抽獎期限與付款設定。",
  inventory:"所有級距的福袋名額已用完。",
  changed:"販售狀態已變更，請重新確認。",
};
async function manager() {
  const a=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
  return a.status==="ok"&&a.membership.isActive&&["OWNER","MANAGER"].includes(a.membership.role)?a.membership:null;
}

export async function GET(request:Request) {
  if(!await manager())return reply({error:"僅主管可以管理販售"},403);
  const activity=new URL(request.url).searchParams.get("activity");
  if(!activity||!idPattern.test(activity))return reply({error:"活動格式錯誤"},400);
  const db=createBeautyOsFinanceClient();
  if(!db)return reply({error:"財務資料庫無法使用"},503);
  const result=await db.rpc("special_activity_top_up_sale_status",{p_org:org,p_activity:activity});
  if(result.error)return reply({error:"販售狀態暫時無法讀取"},503);
  if(!result.data)return reply({error:"查無儲值福袋活動"},404);
  return reply({...result.data,reason:messages[result.data.blocker]??null});
}

export async function POST(request:Request) {
  const staff=await manager();
  if(!staff||request.headers.get("origin")!==new URL(request.url).origin)return reply({error:"僅主管可以管理販售"},403);
  let body;
  try {
    const raw=await request.text();
    if(raw.length>1024)return reply({error:"格式錯誤"},400);
    body=JSON.parse(raw);
  }catch{return reply({error:"格式錯誤"},400);}
  if(!body||typeof body.activity!=="string"||!idPattern.test(body.activity)||
    typeof body.revision!=="string"||!idPattern.test(body.revision)||typeof body.open!=="boolean")
    return reply({error:"請重新確認活動販售狀態"},400);
  const db=createBeautyOsFinanceClient();
  if(!db)return reply({error:"財務資料庫無法使用"},503);
  const result=await db.rpc("special_activity_top_up_set_sale",{
    p_org:org,p_activity:body.activity,p_revision:body.revision,p_open:body.open,p_actor:staff.userId,
  });
  if(result.error) return reply({error:messages[result.error.message.replace(/^top_up_sale_/,"")]??"條件已變更，請重新檢查販售狀態。"},409);
  return reply({...result.data,reason:messages[result.data?.blocker]??null});
}

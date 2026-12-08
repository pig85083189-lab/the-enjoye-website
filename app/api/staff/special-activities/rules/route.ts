import { NextResponse } from "next/server";
import { readAwardAddons, readQualificationCatalog, readTopUpPoolDrafts } from "@/lib/special-activities/qualification-catalog";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { evaluateRule, idPattern, parseRule, type Catalog } from "@/lib/special-activities/qualification";

import { parseTopUpTiers } from "@/lib/special-activities/top-up-amount";

export const dynamic = "force-dynamic";
const courseBagId = "1f394965-143c-4c0d-a24c-74ba09ecd90b";
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const reply = (body: object, status = 200) => NextResponse.json(body, {status,headers:{"Cache-Control":"private, no-store"}});
async function manager(){
  const auth = await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});
  return auth.status==="ok" && auth.membership.isActive && ["OWNER","MANAGER"].includes(auth.membership.role) ? auth.membership : null;
}
export async function GET(request: Request) {
  if(!await manager()) return reply({error:"無操作權限"},403);
  const id=new URL(request.url).searchParams.get("activity");
  if(!id||!idPattern.test(id))return reply({error:"請選擇活動"},400);
  const db=createBeautyOsFinanceClient();
  if(!db)return reply({error:"資料庫無法使用"},503);
  try {
    if(new URL(request.url).searchParams.get("topUpPools")==="1") {
      if(id===courseBagId) return reply({error:"此活動沿用既有福袋設定。"},403);
      return reply({pools:await readTopUpPoolDrafts(db,id)});
    }
    const [current,options]=await Promise.all([db.rpc("special_activity_qualification_read",{p_org:org,p_activity:id}),readQualificationCatalog(db)]);
    if(current.error)throw current.error;
    if(!current.data)return reply({error:"找不到活動"},404);
    const configuration = current.data.configuration;
    if (configuration?.conditions) configuration.conditions = configuration.conditions.map((condition: {kind: keyof Catalog; value: string}) => ({
      ...condition,value: options[condition.kind]?.find(item => item.id === condition.value || item.reference === condition.value)?.id ?? condition.value,
    }));
    const addons=new URL(request.url).searchParams.get("awardAddons")==="1"?await readAwardAddons():undefined;
    return reply({...current.data,options:{...options,...(addons&&{addon:addons})}});
  }catch{return reply({error:"規則或正式清單暫時無法讀取"},503);}
}
export async function POST(request: Request) {
  if(request.headers.get("origin")!==new URL(request.url).origin)return reply({error:"來源驗證失敗"},403);
  const staff=await manager();
  if(!staff)return reply({error:"無操作權限"},403);
  const raw=await request.text();
  if(raw.length>20000)return reply({error:"資料過多"},413);
  let payload: Record<string,unknown> | null;
  try{payload=JSON.parse(raw);}catch{return reply({error:"格式錯誤"},400);}
  if(!payload||typeof payload.id!=="string"||!idPattern.test(payload.id)||
     typeof payload.version!=="number"||!Number.isInteger(payload.version)||payload.version<0)
    return reply({error:"活動或版本無效"},400);
  const db=createBeautyOsFinanceClient();
  if(!db)return reply({error:"資料庫無法使用"},503);
  try {
    const catalog=await readQualificationCatalog(db);
    const rule=parseRule(payload.configuration,catalog,payload.id!==courseBagId);
    if(!rule)return reply({error:"請確認規則、限額及正式選項"},400);
    if(payload.action==="preview") {
      const matches=payload.matches;
      if(!Array.isArray(matches)||matches.length!==rule.conditions.length||!matches.every(v=>v===true||v===false||v===null))
        return reply({error:"請填寫模擬條件"},400);
      return reply({matched:evaluateRule(rule,matches)});
    }
    if (payload.action==="checkout") {
      const id=payload.transactionId;
      if(typeof id!=="string"||!idPattern.test(id))return reply({error:"請填寫正式交易 UUID"},400);
      if (rule.runtimeVersion===2 && (rule.mode==="automatic" || rule.mode==="mixed")) {
        const checked=await db.rpc("special_activity_checkout_diagnostic",{p_org:org,p_transaction:id,p_rule:rule});
        if(checked.error)throw checked.error;
        return reply(checked.data);
      }
      const tx=await db.from("transactions").select("id,customer_id,total_minor,currency,status,completed_at,voided_at")
        .eq("organization_id",org).eq("id",id).maybeSingle();
      if(tx.error)throw tx.error;
      if(!tx.data)return reply({error:"找不到正式交易"},404);
      if(tx.data.status!=="COMPLETED"||!tx.data.completed_at||tx.data.voided_at||tx.data.currency!=="TWD")
        return reply({matched:false,eligibleTransaction:false});
      const items=await db.from("transaction_items").select("type,reference_id").eq("organization_id",org).eq("transaction_id",id).limit(501);
      if(items.error||!items.data||items.data.length>500)throw Error("Incomplete transaction");
      const transaction=tx.data;
      const facts=rule.conditions.map(condition=>{
        switch(condition.kind){
          case "product": return items.data.some(item=>item.type==="PRODUCT"&&[condition.value,condition.reference].includes(item.reference_id));
          case "package": return items.data.some(item=>item.type==="PACKAGE_PURCHASE"&&[condition.value,condition.reference].includes(item.reference_id));
          case "single_spend": return items.data.some(item=>item.type==="STORED_VALUE_TOP_UP")?null:
            Number(transaction.total_minor)>=Math.round(Number(condition.value)*(rule.runtimeVersion===2?1:100));
          case "member": return transaction.customer_id===condition.value;
          case "manual": return false;
          default: return null;
        }
      });
      return reply({matched:evaluateRule(rule,facts),eligibleTransaction:true});
    }
    if(payload.action!=="save")return reply({error:"操作無效"},400);
    const input=payload.configuration as Record<string,unknown>;
    if (Object.hasOwn(input,"topUpTiers")) {
      if (payload.id===courseBagId || (rule.mode!=="automatic" && rule.mode!=="mixed"))
        return reply({error:"儲值福袋級距僅可設定於新的自動或混合發放活動。"},400);
      const checked=parseTopUpTiers(input.topUpTiers,{products:catalog.product??[],pools:await readTopUpPoolDrafts(db,payload.id)});
      if("error" in checked)return reply({error:checked.error},400);
      rule.topUpTiers=checked.tiers;
      rule.checkoutActive=false;
    }
    const result=await db.rpc("special_activity_qualification_save",{
      p_org:org,p_activity:payload.id,p_expected:payload.version,p_actor:staff.id,p_config:rule,
    });
    if(result.error)throw result.error;
    return typeof result.data==="number"?reply({version:result.data}):reply({error:"活動已封存或版本已更新，請重新讀取"},409);
  }catch{return reply({error:"暫時無法處理活動規則"},503);}
}

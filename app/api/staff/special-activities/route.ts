import { NextResponse } from "next/server";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { parseAwardPolicy, type PrizeDraft } from "@/lib/special-activities/award-policy";
import { readAwardAddons, readQualificationCatalog } from "@/lib/special-activities/qualification-catalog";
export const dynamic="force-dynamic";
const org="62bd49b6-a4c3-4da1-b53e-4746923685f1";
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const activityFields="id,title,draft,status,updated_at,published_design,qualification_activated_at";
function editorActivity<T extends { published_design?: unknown }>(row: T) {
 const {published_design: design, ...activity}=row;
 const publishedBasic=design&&typeof design==="object"&&"title" in design&&typeof design.title==="string"
   ? {title:design.title,subtitle:"subtitle" in design&&typeof design.subtitle==="string"?design.subtitle:""}
   : null;
 return {...activity,publishedBasic};
}
async function authorized(){const a=await getAuthenticatedStaffMembership({organizationId:"org-the-enjoye"});return a.status==="ok"&&a.membership.isActive&&["OWNER","MANAGER"].includes(a.membership.role);}
export async function GET(){
 if(!await authorized())return reply({error:"無操作權限"},403);
 const db=createBeautyOsFinanceClient();
 if(!db)return reply({error:"資料庫無法使用"},503);
 const r=await db.from("special_activity_designs").select(activityFields).eq("organization_id",org).order("updated_at",{ascending:false}).limit(100);
 if(r.error)return reply({error:"讀取失敗"},503);
 const summaries=await db.rpc("special_activity_top_up_admin_summary",{p_org:org,p_activities:r.data.map(a=>a.id)});
 if(summaries.error)return reply({error:"無法讀取活動級距"},503);
 return reply({activities:r.data.map(a=>({...editorActivity(a),topUp:summaries.data?.[a.id]??null}))});
}
export async function POST(req:Request){
if(!await authorized()||req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"無操作權限"},403);
const raw=await req.text();if(raw.length>50000)return reply({error:"資料過大"},400);
let x;try{x=JSON.parse(raw)}catch{return reply({error:"格式錯誤"},400)}
if(!x||typeof x!=="object"||!x.draft||typeof x.draft!=="object")return reply({error:"格式錯誤"},400);
const d=x.draft;const limits={title:120,subtitle:300,button:80,rules:4000,prizes:2000};
for(const [k,n] of Object.entries(limits))if(typeof d[k]!=="string"||d[k].length>n)return reply({error:"文字格式錯誤"},400);
if(!d.title.trim()||!/^#[0-9a-f]{6}$/i.test(d.color)||![6,9,12].includes(d.count)||![3,4].includes(d.columns))return reply({error:"版型格式錯誤"},400);
const draft={title:d.title.trim(),subtitle:d.subtitle,button:d.button,rules:d.rules,prizes:d.prizes,color:d.color,count:d.count,columns:d.columns};
const media:Record<string,string>={};
for(const k of ["cover","background","bag","character","animation","audio"]){
const v=d[k]??"";if(typeof v!=="string"||(v!==""&&!/^62bd49b6-a4c3-4da1-b53e-4746923685f1\/[0-9a-f-]{36}\.(png|jpg|webp|gif|mp4|mp3|wav|m4a)$/.test(v)))return reply({error:"素材路徑無效"},400);media[k]=v;
}
const coverSlides=d.coverSlides??[],coverSeconds=d.coverSeconds??5;
if(!Array.isArray(coverSlides)||coverSlides.length>10||new Set(coverSlides).size!==coverSlides.length||
coverSlides.some(path=>typeof path!=="string"||!/^62bd49b6-a4c3-4da1-b53e-4746923685f1\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/.test(path)))return reply({error:"輪播限 10 張不同的圖片，且須使用活動素材庫。"},400);
if(!Number.isInteger(coverSeconds)||coverSeconds<1||coverSeconds>60)return reply({error:"輪播秒數須為 1 到 60 的整數。"},400);
const startsAt=d.startsAt??"",endsAt=d.endsAt??"",sortOrder=d.sortOrder??0;
const validDate=(v:unknown)=>typeof v==="string"&&(v===""||(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"+08:00"))));
if(!validDate(startsAt)||!validDate(endsAt)||(startsAt&&endsAt&&startsAt>=endsAt)||!Number.isInteger(sortOrder)||sortOrder<0||sortOrder>9999)return reply({error:"活動時間或排序格式錯誤"},400);
const eligibility=d.eligibility??"manual",maxEntries=d.maxEntries??1;
const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
let topUp=false;
let cloudPrizePool: unknown;
if(x.id!=null){
 if(typeof x.id!=="string"||!/^[0-9a-f-]{36}$/i.test(x.id)||typeof x.updated_at!=="string")return reply({error:"版本格式錯誤"},400);
 const config=await db.rpc("special_activity_qualification_read",{p_org:org,p_activity:x.id});
 if(config.error)return reply({error:"無法確認雲端資格設定"},503);
 topUp=Array.isArray(config.data?.configuration?.topUpTiers);
 if(topUp){
  const saved=await db.from("special_activity_designs").select("draft").eq("organization_id",org).eq("id",x.id).eq("updated_at",x.updated_at).maybeSingle();
  if(saved.error)return reply({error:"雲端草稿讀取失敗"},503);
  if(!saved.data)return reply({error:"版本已變更，請重新讀取"},409);
  cloudPrizePool=saved.data.draft.prizePool??[];
 }
}
const prizePool=topUp?[]:d.prizePool??[];
if(!["manual","all_members","purchase_verified"].includes(eligibility)||!Number.isInteger(maxEntries)||maxEntries<1||maxEntries>100||!Array.isArray(prizePool)||prizePool.length>50)return reply({error:"參加資格或獎池格式錯誤"},400);
const hasPolicies=prizePool.some(prize=>prize && Object.hasOwn(prize,"policy"));
const courseBagId="1f394965-143c-4c0d-a24c-74ba09ecd90b";
if(hasPolicies&&x.id===courseBagId)return reply({error:"課程自由福袋使用原有優惠設定"},400);
const pool: PrizeDraft[]=[];
try {
 const catalog=hasPolicies?await readQualificationCatalog(db):{};
 const addon=prizePool.some(prize=>prize?.policy?.addons===true)?await readAwardAddons():undefined;
 for(const p of prizePool){
  if(!p||typeof p.name!=="string"||!p.name.trim()||p.name.length>120||!Number.isInteger(p.weight)||p.weight<1||p.weight>100000||!Number.isInteger(p.stock)||p.stock<0||p.stock>100000)
   return reply({error:"獎項名稱、權重或庫存格式錯誤"},400);
  const prize: PrizeDraft={name:p.name.trim(),weight:p.weight,stock:p.stock};
  if(p.policy!==undefined){
   const policy=parseAwardPolicy(p.policy,{...catalog,addon},endsAt);
   if(!policy)return reply({error:"請確認獎項權益設定及正式項目"},400);
   if(policy.image){
    const image=await db.storage.from("special-activity-media").createSignedUrl(policy.image,60);
    if(image.error||!image.data?.signedUrl)return reply({error:"找不到獎項圖片，請重新上傳"},400);
   }
   prize.policy=policy;
  }
  pool.push(prize);
 }
} catch { return reply({error:"正式項目或素材暫時無法確認"},503); }
Object.assign(draft,media,{coverSlides,coverSeconds,startsAt,endsAt,sortOrder,eligibility,maxEntries,prizePool:topUp?cloudPrizePool:pool});
const values={title:draft.title,draft,updated_at:new Date().toISOString()};
if(x.id==null){const r=await db.from("special_activity_designs").insert({...values,organization_id:org}).select(activityFields).single();return r.error?reply({error:"儲存失敗"},503):reply({activity:editorActivity(r.data)});}
const r=await db.from("special_activity_designs").update(values).eq("organization_id",org).eq("id",x.id).eq("updated_at",x.updated_at).neq("status","archived").select(activityFields).maybeSingle();
return r.error?reply({error:"儲存失敗"},503):!r.data?reply({error:"版本已變更，請重新讀取"},409):reply({activity:editorActivity(r.data)});
}

export async function PATCH(req:Request){
if(!await authorized()||req.headers.get("origin")!==new URL(req.url).origin)return reply({error:"無操作權限"},403);
let x;try{const raw=await req.text();if(raw.length>2000)return reply({error:"格式錯誤"},400);x=JSON.parse(raw)}catch{return reply({error:"格式錯誤"},400)}
if(!x||typeof x.id!=="string"||!/^[0-9a-f-]{36}$/i.test(x.id)||typeof x.updated_at!=="string"||!["published","paused","archived"].includes(x.status))return reply({error:"狀態格式錯誤"},400);
const db=createBeautyOsFinanceClient();if(!db)return reply({error:"資料庫無法使用"},503);
if(x.status==="published"){
 const result=await db.rpc("special_activity_publish_top_up_display",{p_org:org,p_activity:x.id,p_updated_at:x.updated_at});
 if(result.error){
  const messages: Record<string,string>={
   top_up_display_stale:"活動版本已變更，請重新載入後發布。",
   top_up_display_invalid:"儲值福袋須使用已儲存的自動發放級距。",
   top_up_display_legacy_inventory:"此活動已有舊版正式庫存，無法改用儲值級距發布。",
   top_up_approval_missing_terms:"請先填寫活動名稱與條款。",
   top_up_approval_invalid_tiers:"請確認雲端已儲存的儲值級距與商品價格。",
   top_up_approval_invalid_product:"福袋商品必須在售、不追蹤庫存，且與級距售價一致。",
   top_up_approval_invalid_pool:"請確認各級獎項的折數、庫存及權重。",
   top_up_pool_changed:"此獎池已有有效交易，請保留原獎項設定。",
   top_up_release_snapshot_locked:"活動正在販售，發布會改變已核准內容。",
  };
  const message=messages[result.error.message];
  if(!message)console.error("[special-activity-publication]",result.error.code);
  return reply({error:message??"無法發布活動展示與條款"},message?409:503);
 }
 if(result.data)return reply({activity:editorActivity(result.data)});
}
const current=await db.from("special_activity_designs").select("draft,status,published_design").eq("organization_id",org).eq("id",x.id).eq("updated_at",x.updated_at).maybeSingle();
if(current.error)return reply({error:"讀取失敗"},503);
if(!current.data||current.data.status==="archived")return reply({error:"活動版本已變更或封存"},409);
if(x.status==="paused"&&current.data.status!=="published")return reply({error:"只有已發布活動可暫停"},400);
let published=current.data.draft;
if(x.status==="published"&&current.data.published_design){
 const pool=await db.from("special_activity_prize_inventory").select("id").eq("activity_id",x.id).limit(1);
 if(pool.error)return reply({error:"無法確認活動獎池"},503);
 if(pool.data.length){
  const keys=["title","subtitle","button","color","cover","coverSlides","coverSeconds","background","bag","character","animation","audio","count","columns","sortOrder"];
  published={...current.data.published_design};
  for(const key of keys){
   if(Object.hasOwn(current.data.draft,key))published[key]=current.data.draft[key];
  }
 }
}
const values={status:x.status,updated_at:new Date().toISOString(),...(x.status==="published"?{published_design:published}:{})};
const r=await db.from("special_activity_designs").update(values).eq("organization_id",org).eq("id",x.id).eq("updated_at",x.updated_at).select(activityFields).maybeSingle();
return r.error?reply({error:"狀態更新失敗"},503):!r.data?reply({error:"版本已變更"},409):reply({activity:editorActivity(r.data)});
}

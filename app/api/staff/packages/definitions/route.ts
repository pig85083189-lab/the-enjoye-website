import {createServiceRoleClient} from "@/lib/supabase/admin";
import {packageComponentsEnabled} from "@/lib/commerce/package-component-checkout";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { randomUUID } from "node:crypto";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { hasUnresolvedPackageCourseIdentity } from "@/lib/special-activities/course-bag-catalog-check";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

async function bookingCatalog(organizationId: string) {
  const client = await createClient();
  const org = await client.from("organizations").select("id").eq("app_id", organizationId).limit(2);
  if (org.error || org.data?.length !== 1) throw new Error("booking organization unavailable");
  const result = await client.from("services").select("id,app_id,name,is_active,service_type,duration_minutes,price,price_minor,category,currency").eq("organization_id",org.data[0]!.id).order("name").limit(500);
  if (result.error || !result.data) throw new Error("booking services unavailable");
  return { services:result.data, org:org.data[0]!.id };
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Units={id:string;units:number};
function selections(value:unknown):Units[]|null{
 if(!Array.isArray(value)||value.length<1||value.length>30||value.some(row=>!row||typeof row.id!=="string"||
   !UUID.test(row.id)||!Number.isInteger(row.units)||row.units<1||row.units>10000)||new Set(value.map(row=>row.id)).size!==value.length)return null;
 return value.map(({id,units})=>({id,units}));
}
async function activeAddons(organization:string){
 const booking=createServiceRoleClient();
 if(!booking)throw Error("Booking unavailable");
 const [rows,links]=await Promise.all([
   booking.from("booking_addons").select("id,name,all_services").eq("organization_id",organization).eq("is_active",true).order("sort_order").limit(501),
   booking.from("booking_addon_services").select("addon_id,service_id").eq("organization_id",organization).limit(1001),
 ]);
 if(rows.error||links.error||!rows.data||!links.data||rows.data.length>500||links.data.length>1000)throw Error("Booking add-ons unavailable");
 return rows.data.map(row=>({...row,serviceIds:links.data.filter(x=>x.addon_id===row.id).map(x=>x.service_id)}));
}
const fail = (status: number, error: string) =>
  NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/** Only owner/manager may create package products. Selling is a separate staff checkout permission. */
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const expectedOrigin = forwardedHost ? `${requestUrl.protocol}//${forwardedHost}` : requestUrl.origin;
  if (!origin || origin !== expectedOrigin) return fail(403, "無效請求來源");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "請使用 JSON");
  let body: Record<string, unknown>;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail(400, "資料格式錯誤");
    body = raw as Record<string, unknown>;
  } catch { return fail(400, "資料格式錯誤"); }
  const organizationId = body.organizationId;
  const name = body.name;
  const description = body.description;
  const serviceIds = body.serviceIds;
  const componentMode=body.mainComponents!==undefined||body.addonComponents!==undefined;
  if(componentMode&&!packageComponentsEnabled())return fail(409,"套票加購尚未開放");
  const main=componentMode?selections(body.mainComponents):null;
  const addons=componentMode?selections(body.addonComponents):null;
  if(componentMode&&(!main||!addons||!Array.isArray(serviceIds)||main.length!==serviceIds.length||
    main.some(item=>!serviceIds.includes(item.id))))return fail(400,"請核對主課程與各項加購的次數");
  const definitionId=body.definitionId;
  if(definitionId!==undefined&&(!componentMode||typeof definitionId!=="string"||!UUID.test(definitionId)||
    typeof body.revision!=="string"||!Number.isFinite(Date.parse(body.revision))))return fail(400,"套票版本無效");
  const sessionCount=main?.reduce((sum,row)=>sum+row.units,0)??body.sessionCount;
  const priceMinor = body.priceMinor;
  const validityDays = body.validityDays;
  if (typeof organizationId !== "string" || organizationId.length > 120 ||
      typeof name !== "string" || !name.trim() || name.trim().length > 120 ||
      (description != null && (typeof description !== "string" || description.length > 1000)) ||
      !Array.isArray(serviceIds) || serviceIds.length < 1 || serviceIds.length > 30 ||
      !serviceIds.every((id: unknown) => typeof id === "string" && UUID.test(id)) ||
      new Set(serviceIds).size !== serviceIds.length ||
      !Number.isSafeInteger(sessionCount) || (sessionCount as number) < 1 || (sessionCount as number) > 10000 ||
      !Number.isSafeInteger(priceMinor) || (priceMinor as number) < 0 || (priceMinor as number) > 100000000 ||
      (validityDays != null && (!Number.isSafeInteger(validityDays) || (validityDays as number) < 1 || (validityDays as number) > 36500))) {
    return fail(400, "請填寫正確的指定療程、堂數、價格及有效期限");
  }
  const identity = await getAuthenticatedStaffMembership({ organizationId });
  if (identity.status === "unauthenticated") return fail(401, "請先登入");
  if (identity.status !== "ok" || !identity.membership.isActive ||
      !["OWNER", "MANAGER"].includes(identity.membership.role)) return fail(403, "只有主管或店長可管理套票方案");
  const db = createBeautyOsFinanceClient();
  if (!db) return fail(503, "正式資料庫未設定");
  const { data: org, error: orgError } = await db.from("organizations").select("id")
    .eq("app_id", organizationId).limit(2);
  if (orgError || org?.length !== 1) return fail(409, "無法確認店家");
  let catalog;
  try { catalog = await bookingCatalog(organizationId); } catch { return fail(503,"無法讀取正式服務項目"); }
  const chosen = catalog.services.filter(row => row.is_active && row.app_id && (serviceIds as string[]).includes(row.id));
  if (chosen.length !== serviceIds.length) return fail(409,"指定療程不存在或未啟用");
  if (chosen.some(row => hasUnresolvedPackageCourseIdentity(row))) {
    return fail(409, "選取的療程有歷史課程識別衝突，請選擇其他正式療程");
  }
  let components;
  if(main&&addons){
    let available;
    try{available=await activeAddons(catalog.org);}catch{return fail(503,"無法讀取加購品項");}
    const selected=addons.map(item=>{
      const addon=available.find(row=>row.id===item.id);
      if(!addon||(!addon.all_services&&!addon.serviceIds.some(id=>main.some(m=>m.id===id))))return null;
      return {kind:"CUSTOM",id:addon.id,name:addon.name,reference:"booking-addon:"+addon.id,units:item.units};
    });
    if(selected.some(row=>row===null))return fail(409,"加購停用或不適用於選定課程");
    components=[...chosen.map(row=>({kind:"SERVICE",id:row.id,name:row.name,reference:row.app_id,units:main.find(m=>m.id===row.id)!.units})),...selected];
  }
  const financeIds: string[] = [];
  for (const row of chosen) {
    const existing = await db.from("services").select("id,is_active,currency,price_minor").eq("organization_id",org[0]!.id).eq("app_id",row.app_id).limit(2);
    if (existing.error || (existing.data?.length ?? 0)>1) return fail(409,"療程對應異常");
    if (existing.data?.length === 1) {
      const mirrored = existing.data[0]!;
      if (mirrored.id !== row.id || mirrored.currency !== row.currency || mirrored.price_minor !== row.price_minor) {
        return fail(409, "預約與財務療程的識別碼或價格不一致");
      }
      if (!mirrored.is_active) return fail(409,"財務療程未啟用");
      financeIds.push(existing.data[0]!.id);
    } else {
      const inserted = await db.from("services").insert({id:row.id,organization_id:org[0]!.id,app_id:row.app_id,name:row.name,is_active:true,service_type:row.service_type,duration_minutes:row.duration_minutes,price:row.price,price_minor:row.price_minor,category:row.category,currency:row.currency}).select("id").single();
      if (inserted.error || !inserted.data) return fail(409,"療程同步失敗，請重新讀取");
      financeIds.push(inserted.data.id);
    }
  }
  const row={
    organization_id: org[0]!.id,
    name: name.trim(),
    description: typeof description === "string" ? description.trim() : null,
    included_services: financeIds.map(serviceId => ({ serviceId, sessionsPerRedemption: 1 })),
    session_count: sessionCount,
    price_minor: priceMinor,
    currency: "TWD",
    validity_days: validityDays ?? null,
    ...(components?{component_plan:components}:{}),
  };
  const plans=db.from("package_definitions");
  const {data,error}=definitionId
    ?await plans.update(row).eq("organization_id",org[0]!.id).eq("id",definitionId)
      .eq("is_active",true).not("component_plan","is",null).eq("updated_at",body.revision).select("id").single()
    :await plans.insert({...row,app_id:`pkgdef-${randomUUID()}`,is_active:true}).select("id").single();
  if (error || !data?.id) return fail(409, "套票方案未建立，請檢查資料");
  return NextResponse.json({ id: data.id }, { status: 201, headers: { "Cache-Control": "no-store" } });
}

/** Toggle whether a package plan is on sale. Does not touch price, sessions or checkout. */
export async function PATCH(request: Request) {
  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const expectedOrigin = forwardedHost ? `${requestUrl.protocol}//${forwardedHost}` : requestUrl.origin;
  if (!origin || origin !== expectedOrigin) return fail(403, "無效請求來源");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "請使用 JSON");
  let body: Record<string, unknown>;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail(400, "資料格式錯誤");
    body = raw as Record<string, unknown>;
  } catch { return fail(400, "資料格式錯誤"); }
  const { organizationId, definitionId, isActive, revision } = body;
  if (typeof organizationId !== "string" || !organizationId || organizationId.length > 120 ||
      typeof definitionId !== "string" || !UUID.test(definitionId) ||
      typeof isActive !== "boolean" ||
      typeof revision !== "string" || !Number.isFinite(Date.parse(revision))) {
    return fail(400, "套票版本無效，請重新讀取後再試");
  }
  const identity = await getAuthenticatedStaffMembership({ organizationId });
  if (identity.status === "unauthenticated") return fail(401, "請先登入");
  if (identity.status !== "ok" || !identity.membership.isActive ||
      !["OWNER", "MANAGER"].includes(identity.membership.role)) return fail(403, "只有主管或店長可管理套票方案");
  const db = createBeautyOsFinanceClient();
  if (!db) return fail(503, "正式資料庫未設定");
  const { data: org, error: orgError } = await db.from("organizations").select("id")
    .eq("app_id", organizationId).limit(2);
  if (orgError || org?.length !== 1) return fail(409, "無法確認店家");
  const { data, error } = await db.from("package_definitions")
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq("organization_id", org[0]!.id).eq("id", definitionId)
    .eq("is_active", !isActive).eq("updated_at", revision)
    .select("id,is_active,updated_at").single();
  if (error || !data?.id) return fail(409, "狀態未變更，方案可能已被修改，請重新讀取後再試");
  return NextResponse.json({ id: data.id, isActive: data.is_active, updatedAt: data.updated_at },
    { headers: { "Cache-Control": "no-store" } });
}

/** Administrative catalogue only; independent of customer purchase and ledger reads. */
export async function GET(request: Request) {
  const organizationId = new URL(request.url).searchParams.get("organizationId")?.trim() ?? "";
  if (!organizationId || organizationId.length > 120) return fail(400, "無效的店家");
  const identity = await getAuthenticatedStaffMembership({ organizationId });
  if (identity.status === "unauthenticated") return fail(401, "請先登入");
  if (identity.status !== "ok" || !identity.membership.isActive ||
      !["OWNER", "MANAGER"].includes(identity.membership.role)) return fail(403, "只有主管或店長可管理套票方案");
  const db = createBeautyOsFinanceClient();
  if (!db) return fail(503, "正式資料庫未設定");
  const { data: org, error: orgError } = await db.from("organizations").select("id").eq("app_id", organizationId).limit(2);
  if (orgError || org?.length !== 1) return fail(409, "無法確認店家");
  const orgId = org[0]!.id;
  const advanced=packageComponentsEnabled();
  const [definitions, services] = await Promise.all([
    (advanced
      ?db.from("package_definitions").select("id,name,session_count,price_minor,is_active,included_services,updated_at,validity_days,component_plan")
      :db.from("package_definitions").select("id,name,session_count,price_minor,is_active,included_services,updated_at,validity_days")).eq("organization_id", orgId).order("created_at", {ascending:false}).limit(500),
    db.from("services").select("id,app_id,name,is_active").eq("organization_id", orgId).order("name").limit(500),
  ]);
  if (definitions.error) return fail(503, "無法讀取正式套票方案");
  if (services.error) return fail(503, "無法讀取指定療程");
  let catalog;
  try { catalog = await bookingCatalog(organizationId); } catch { return fail(503,"無法讀取正式服務項目"); }
  const historical = (services.data ?? []).map(row => ({...row,is_active:false}));
  const current = catalog.services.map(row => ({id:row.id,name:row.name,is_active:row.is_active && Boolean(row.app_id) && !hasUnresolvedPackageCourseIdentity(row)}));
  const displayDefinitions = (definitions.data ?? []).map(def => ({...def,included_services:(Array.isArray(def.included_services)?def.included_services:[]).map((item:{serviceId:string}) => {
    const finance = (services.data ?? []).find(row=>row.id===item.serviceId);
    const booking = catalog.services.find(row=>row.app_id && row.app_id===finance?.app_id);
    return {...item,serviceId:booking?.id ?? item.serviceId};
  })}));
  let addons;
  if(advanced){try{addons=await activeAddons(catalog.org);}catch{return fail(503,"無法讀取加購清單");}}
  return NextResponse.json({definitions:displayDefinitions,advanced,addons,services:[...current,...historical.filter(row=>!current.some(item=>item.id===row.id))]},{headers:{"Cache-Control":"private, no-store"}});
}

import { courseBookingCatalog, COURSE_BOOKING_ORG } from "@/lib/course-cms/access";
import type { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import type { Catalog } from "./qualification";

const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
type Db = NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;
export async function readQualificationCatalog(db: Db): Promise<Catalog> {
  const booking = courseBookingCatalog();
  if (!booking) throw Error("Official booking catalog unavailable");
  const [products,services,packages,members] = await Promise.all([
    db.from("products").select("id,name,app_id,is_active,price_minor,currency,tracks_inventory,category").eq("organization_id",org).order("name").limit(1001),
    booking.from("services").select("id,name,app_id,is_active").eq("organization_id",COURSE_BOOKING_ORG).order("name").limit(1001),
    db.from("package_definitions").select("id,name,app_id,is_active").eq("organization_id",org).order("name").limit(1001),
    db.from("customers").select("id,full_name").eq("organization_id",org).eq("status","ACTIVE").order("full_name").limit(1001),
  ]);
  if (products.error || services.error || packages.error || members.error ||
    [products.data,services.data,packages.data,members.data].some(rows=>rows.length>=1000)) throw Error("Catalog unavailable");
  const options = (rows: {id:string;name:string;app_id?:string|null;is_active:boolean}[]) =>
    rows.map(row=>({id:row.id,name:row.name,reference:row.app_id??undefined,active:row.is_active}));
  const productOptions = options(products.data).map((item,index) => ({
    ...item, category: products.data[index].category ?? undefined, tracksInventory: products.data[index].tracks_inventory, price: products.data[index].currency==="TWD" ? Number(products.data[index].price_minor) : undefined,
  }));
  return {product:productOptions,service:options(services.data),package:options(packages.data),
    member:members.data.map(m=>({id:m.id,name:m.full_name}))};
}


export async function readAwardAddons() {
  const booking=courseBookingCatalog();
  if(!booking)throw Error("Official add-on catalog unavailable");
  const result=await booking.from("booking_addons").select("id,name,is_active")
    .eq("organization_id",COURSE_BOOKING_ORG).order("name").limit(1001);
  if(result.error||!result.data||result.data.length>=1000)throw Error("Official add-on catalog unavailable");
  return result.data.map(row=>({id:row.id,name:row.name,active:row.is_active}));
}


export async function readTopUpPoolDrafts(db: Db, activity: string) {
  const rows = await db.from("special_activity_designs").select("id,title,draft")
    .eq("organization_id",org).eq("status","draft").limit(501);
  if (rows.error || !rows.data || rows.data.length>500) throw Error("Pool drafts unavailable");
  return rows.data.filter(row=>row.id!==activity && Array.isArray(row.draft?.prizePool) && row.draft.prizePool.length>0
    && row.draft.prizePool.every((prize: { stock?: number; weight?: number; policy?: {topUpOnly?: boolean; type?: string; amount?: number} })=>
      Number.isInteger(prize?.stock) && (prize.stock??0)>0 && Number.isInteger(prize.weight) && (prize.weight??0)>0
      && prize.policy?.topUpOnly===true && prize.policy.type==="percent_coupon"
      && Number.isInteger(prize.policy.amount) && (prize.policy.amount??0)>0 && (prize.policy.amount??0)<100))
    .map(row=>({id:row.id,name:row.title}));
}

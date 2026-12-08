import { idPattern, type Catalog } from "./qualification";

export const awardTypes = {
  fixed_price: "指定優惠價格", cash_coupon: "現金折抵券", percent_coupon: "百分比折扣優惠券",
  free_service: "免費療程", free_product: "免費商品", points: "會員點數",
  package_price: "套票購買優惠", pickup: "自訂獎品及現場領取",
} as const;
export type AwardType = keyof typeof awardTypes;
export type AwardItem = { kind: "product" | "service" | "package" | "addon"; id: string; name: string };
export type AwardCatalog = Catalog & {addon?: {id:string;name:string;active?:boolean}[]};
export type AwardPolicy = {
  type: AwardType; amount: number; image: string; items: AwardItem[]; notes: string;
  expiry: "never" | "days" | "activity_end" | "date"; expiryDays: number; expiryDate: string;
  topUpOnly?: true; oilPurchaseLimit?: number | null;
  uses: number; minimum: number; stackable: boolean; addons: boolean; transferable: boolean;
};
export type PrizeDraft = { name: string; weight: number; stock: number; policy?: AwardPolicy };

export const newPolicy: AwardPolicy = {
  type: "pickup", amount: 0, image: "", items: [], notes: "", expiry: "never",
  expiryDays: 30, expiryDate: "", uses: 1, minimum: 0, stackable: false, addons: false, transferable: false,
};
export const typesWithAmount: AwardType[] = ["fixed_price", "cash_coupon", "percent_coupon", "points", "package_price"];
export function itemKinds(type: AwardType, addons=false): AwardItem["kind"][] {
  if (type === "free_service") return addons?["service","addon"]:["service"];
  if (type === "free_product") return ["product"];
  if (type === "package_price") return ["package"];
  if (type === "pickup" || type === "points") return [];
  return addons?["product","service","package","addon"]:["product","service","package"];
}
export function parseAwardPolicy(value: unknown, catalog: AwardCatalog, endsAt: string): AwardPolicy | null {
  if (!value || typeof value !== "object") return null;
  const x = value as Record<string, unknown>;
  const whole = (n: unknown, min: number, max: number): n is number =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
  const { type, amount, image, items, notes, expiry, expiryDays, expiryDate, uses, minimum, stackable, addons, transferable } = x;
  if (typeof type !== "string" || !Object.hasOwn(awardTypes, type) || typeof image !== "string" ||
    (image !== "" && !/^62bd49b6-a4c3-4da1-b53e-4746923685f1\/[0-9a-f-]{36}\.(png|jpg|webp|gif)$/.test(image)) ||
    typeof notes !== "string" || notes.length > 1500 || !whole(uses, 1, 100) || !whole(minimum, 0, 1000000) ||
    typeof stackable !== "boolean" || typeof addons !== "boolean" || transferable !== false) return null;
  if (expiry !== "never" && expiry !== "days" && expiry !== "activity_end" && expiry !== "date") return null;
  if (!whole(expiryDays, 1, 3650) || typeof expiryDate !== "string" ||
    (expiry === "activity_end" && !endsAt) ||
    (expiry === "date" && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(expiryDate) ||
      !Number.isFinite(Date.parse(expiryDate + "+08:00"))))) return null;

  const awardType = type as AwardType;
  const topUpOnly=x.topUpOnly===true;
  const hasOilLimit=Object.hasOwn(x,"oilPurchaseLimit");
  if (Object.hasOwn(x,"topUpOnly") && (!topUpOnly || awardType!=="percent_coupon" || amount===100 ||
      uses!==1 || minimum!==0 || stackable || addons || expiry!=="never" || hasOilLimit)) return null;
  if (hasOilLimit && (awardType!=="percent_coupon" || amount===100 || addons ||
      !(x.oilPurchaseLimit===null || whole(x.oilPurchaseLimit,1,999999)))) return null;
  const eligibleKinds = topUpOnly ? [] : hasOilLimit ? ["product"] : itemKinds(awardType,addons);
  const spending = eligibleKinds.length > 0;
  if (!whole(amount, typesWithAmount.includes(awardType) ? 1 : 0, awardType === "percent_coupon" ? 100 : 100000) ||
    (!typesWithAmount.includes(awardType) && amount !== 0) ||
    (!spending && (minimum !== 0 || stackable || addons)) ||
    (awardType === "points" && (uses !== 1 || expiry !== "never")) ||
    !Array.isArray(items) || items.length > 24 || (spending !== (items.length > 0))) return null;

  const validatedItems: AwardItem[] = [];
  for (const item of items) {
    if (!item || !eligibleKinds.includes(item.kind) || typeof item.id !== "string" || !idPattern.test(item.id) ||
      validatedItems.some(row => row.kind === item.kind && row.id === item.id)) return null;
    const kind = item.kind as AwardItem["kind"];
    const match = catalog[kind]?.find(row => row.id === item.id && row.active !== false);
    if (!match) return null;
    validatedItems.push({ kind, id: match.id, name: match.name });
  }
  return { type: awardType, amount, image, items: validatedItems, notes: notes.trim(), expiry, expiryDays,
    expiryDate, uses, minimum, stackable, addons, transferable,
    ...(topUpOnly&&{topUpOnly:true}),...(hasOilLimit&&{oilPurchaseLimit:x.oilPurchaseLimit as number|null}) };
}

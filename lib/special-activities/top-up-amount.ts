export type TopUpAmount = {
  amountMode: "exact" | "minimum" | "range";
  value: string;
  maximum: string | null;
};

export function parseTopUpAmount(input: { amountMode?: unknown; value?: unknown; maximum?: unknown }): TopUpAmount | null {
  const { amountMode, value, maximum } = input;
  if ((amountMode !== "exact" && amountMode !== "minimum" && amountMode !== "range")
    || typeof value !== "string" || !/^[1-9]\d{0,7}$/.test(value)) return null;
  if (amountMode !== "range" || maximum === null) return { amountMode, value, maximum: null };
  if (typeof maximum !== "string" || !/^[1-9]\d{0,7}$/.test(maximum) || Number(maximum) < Number(value)) return null;
  return { amountMode, value, maximum };
}

export function matchesTopUpAmount(rule: TopUpAmount, principal: number): boolean {
  if (!Number.isSafeInteger(principal) || principal <= 0) return false;
  const lower = Number(rule.value);
  if (rule.amountMode === "exact") return principal === lower;
  return principal >= lower && (rule.maximum === null || principal <= Number(rule.maximum));
}

export type TopUpTierPrize = {
  name: string;
  stock: number;
  weight: number;
  policy: {type: "percent_coupon"; amount: number; topUpOnly: true};
};

export type TopUpTierDraft = {
  name: string;
  minimum: string;
  maximum: string | null;
  productId: string;
  price: number;
  poolActivityId?: string;
  poolId?: string;
  prizes?: TopUpTierPrize[];
  perTransaction: number | null;
  perMember: number | null;
};

export type TierCatalog = {
  products: { id: string; price?: number; active?: boolean; tracksInventory?: boolean }[];
  pools: { id: string; name: string }[];
};

export function parseTopUpTiers(input: unknown, catalog: TierCatalog): {tiers: TopUpTierDraft[]} | {error: string} {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20)
    return {error:"請設定 1 至 20 個儲值福袋級距。"};
  const tiers: TopUpTierDraft[] = [];
  const poolIds = new Set<string>();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const inRange = (value: unknown, upper: number) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= upper;
  const cap = (n: unknown) => n === null || (typeof n === "number" && Number.isSafeInteger(n) && n >= 1 && n <= 100);
  for (const row of input) {
    if (!row || typeof row !== "object" || typeof row.name !== "string" || !row.name.trim() || row.name.trim().length > 60)
      return {error:"每個級距都需填寫名稱，最多 60 字。"};
    const name = row.name.trim();
    const amount = parseTopUpAmount({amountMode:"range",value:row.minimum,maximum:row.maximum});
    if (!amount) return {error:`「${name}」的最低或最高金額無效。`};
    const product = catalog.products.find(item=>item.id===row.productId && item.active!==false);
    if (!product || !Number.isSafeInteger(product.price) || !product.price || product.price !== row.price)
      return {error:`「${name}」請選擇有效商品，且加購價須與目前正式商品售價一致。`};
    if (!cap(row.perTransaction) || !cap(row.perMember))
      return {error:`「${name}」的份數上限須為 1 至 100 或不限。`};
    let pool: Pick<TopUpTierDraft, "poolId" | "poolActivityId" | "prizes">;
    if (row.poolId !== undefined) {
      if (typeof row.poolId !== "string" || !uuid.test(row.poolId) || row.poolActivityId !== undefined
        || !Array.isArray(row.prizes) || row.prizes.length < 1 || row.prizes.length > 50)
        return {error:`「${name}」請設定 1 至 50 個獎項。`};
      const prizes: TopUpTierPrize[] = [];
      for (const prize of row.prizes) {
        if (!prize || typeof prize.name !== "string" || !prize.name.trim() || prize.name.trim().length > 100
          || !inRange(prize.stock, 999999) || !inRange(prize.weight, 999999)
          || prize.policy?.type !== "percent_coupon" || prize.policy.topUpOnly !== true || !inRange(prize.policy.amount, 99))
          return {error:`「${name}」的獎項名稱、折扣、庫存或權重無效。`};
        prizes.push({name:prize.name.trim(), stock:prize.stock, weight:prize.weight,
          policy:{type:"percent_coupon", topUpOnly:true, amount:prize.policy.amount}});
      }
      pool = {poolId:row.poolId.toLowerCase(), prizes};
    } else {
      if (!catalog.pools.some(item=>item.id===row.poolActivityId))
        return {error:`「${name}」未找到原有獎池草稿。`};
      pool = {poolActivityId:row.poolActivityId};
    }
    const poolId = pool.poolId ?? pool.poolActivityId!;
    if (poolIds.has(poolId)) return {error:"每個級距必須有獨立的獎池。"};
    poolIds.add(poolId);
    tiers.push({
      name, minimum:amount.value, maximum:amount.maximum, productId:product.id, price:product.price,
      ...pool, perTransaction:row.perTransaction, perMember:row.perMember,
    });
  }
  const sorted = [...tiers].sort((a,b)=>Number(a.minimum)-Number(b.minimum));
  for (let index=1; index<sorted.length; index++) {
    const previous = sorted[index-1], current = sorted[index];
    if (previous.maximum===null || Number(previous.maximum)>=Number(current.minimum))
      return {error:`「${previous.name}」與「${current.name}」的金額區間重疊。`};
  }
  return {tiers};
}

export function matchingTopUpTier(tiers: TopUpTierDraft[], principal: number): TopUpTierDraft | null {
  const matches = tiers.filter(tier=>matchesTopUpAmount({amountMode:"range",value:tier.minimum,maximum:tier.maximum},principal));
  return matches.length===1 ? matches[0] : null;
}

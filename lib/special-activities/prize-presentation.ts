export const courseWalletActivity = "d2d3351d-116b-4e9c-983e-6d6a9b1684be";
export const activityOrganization = "62bd49b6-a4c3-4da1-b53e-4746923685f1";

export type PrizeTier = {
  id: string; name: string; minimum: number; maximum: number | null; price: number;
  prizes: { name: string; rate: number }[];
};
type CardSettings = { name: string; color: string; gradient: string; image: string; labels: string[] };
export type PrizeSettings = {
  title: string; subtitle: string; showAmount: boolean; showPrice: boolean; cards: Record<string, CardSettings>;
};
export const defaultPrizeSettings: PrizeSettings = {
  title: "活動獎項", subtitle: "", showAmount: true, showPrice: true, cards: {},
};
export const defaultCardSettings: CardSettings = { name: "", color: "", gradient: "", image: "", labels: ["", "", ""] };
export const colors = ["#f3e5d5", "#f7ead0", "#70243c"];
export const money = (value: number) => "NT$ " + value.toLocaleString("zh-TW");
const idPattern = /^[a-f0-9-]{36}$/i;
const colorPattern = /^#[a-f0-9]{6}$/i;
const imagePattern = /^https:\/\/bfzquejrtgqzzarhkiya\.supabase\.co\/storage\/v1\/object\/public\/course-cms-media\/62bd49b6-a4c3-4da1-b53e-4746923685f1\/[a-f0-9-]{36}\.(?:png|jpg|webp|gif)$/i;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function presentationText(value: unknown, length: number) {
  return typeof value === "string" ? value.trim().slice(0, length) : "";
}

export function validPresentationCopy(value: string) {
  return !/[\p{N}%％＄$]|[零一二兩三四五六七八九十百千萬半]\s*[點折元成]|免費|免付|免收|折抵|折本金|全館|全品項/u.test(value.normalize("NFKC"));
}

export function normalizePrizeSettings(value: unknown, tiers: PrizeTier[]): PrizeSettings {
  const raw = record(value);
  const copy = (input: unknown, length: number) => {
    const text = presentationText(input, length);
    return validPresentationCopy(text) ? text : "";
  };
  const settings = record(raw.cards);
  const cards = Object.fromEntries(tiers.map(tier => {
    const card = record(settings[tier.id]);
    return [tier.id, {
      name: copy(card.name, 40),
      color: typeof card.color === "string" && colorPattern.test(card.color) ? card.color : "",
      gradient: typeof card.gradient === "string" && colorPattern.test(card.gradient) ? card.gradient : "",
      image: typeof card.image === "string" && imagePattern.test(card.image) ? card.image : "",
      labels: Array.from({ length: 3 }, (_, i) => copy(Array.isArray(card.labels) ? card.labels[i] : "", 36)),
    }];
  }));
  return { title: copy(raw.title, 60) || defaultPrizeSettings.title, subtitle: copy(raw.subtitle, 140),
    showAmount: raw.showAmount !== false, showPrice: raw.showPrice !== false, cards };
}

export function publishedPrizeTiers(configuration: unknown, tierDisplay: unknown): PrizeTier[] {
  const configured = record(configuration).topUpTiers;
  if (!Array.isArray(configured) || !Array.isArray(tierDisplay)) return [];
  const tiers = tierDisplay.flatMap(entry => {
    const { id, name } = record(entry);
    if (typeof id !== "string" || !idPattern.test(id) || typeof name !== "string") return [];
    const tier = record(configured.find(value => record(value).poolId === id));
    const minimum = Number(tier.minimum), maximum = tier.maximum === null ? null : Number(tier.maximum), price = Number(tier.price);
    if (!Number.isSafeInteger(minimum) || minimum <= 0 || !Number.isSafeInteger(price) || price <= 0 ||
        (maximum !== null && (!Number.isSafeInteger(maximum) || maximum < minimum)) || !Array.isArray(tier.prizes)) return [];
    const prizes = tier.prizes.flatMap(value => {
      const prize = record(value), policy = record(prize.policy);
      const rate = 100 - Number(policy.amount);
      return typeof prize.name === "string" && policy.type === "percent_coupon" && policy.topUpOnly === true &&
        Number.isInteger(rate) && rate > 0 && rate < 100 ? [{ name: prize.name, rate }] : [];
    }).sort((a, b) => b.rate - a.rate);
    return prizes.length === tier.prizes.length && prizes.length ? [{ id, name, minimum, maximum, price, prizes }] : [];
  });
  return tiers.length === tierDisplay.length ? tiers : [];
}

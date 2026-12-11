/**
 * 三種福袋的範例模板（票券 + 活動）。
 *
 * 這是「可編輯範例」，不是固定規則：店家按「套用範例」後，
 * 票券與活動會以草稿建立，金額、折扣、機率、庫存都能再改，
 * 確認後才在活動遊戲設計區按開始。套用不會自動開始販售，
 * 也不會寫入任何舊福袋獎池。
 */
import type { TicketDefinition } from "./ticket-definitions";
import type { TicketGameType } from "./ticket-game";

export type TicketTemplatePrize = {
  ticketName: string;
  weight: number;
  stock: number;
};

export type TicketTemplateActivity = {
  name: string;
  gameType: TicketGameType;
  participation: string;
  bagPrice: number | null;
  topUpAmount: number | null;
  prizes: TicketTemplatePrize[];
};

export type TicketTemplateSet = {
  id: "oil" | "stored_value" | "course";
  title: string;
  description: string;
  tickets: Omit<TicketDefinition, "id" | "isExample">[];
  activities: TicketTemplateActivity[];
};

const rateLabel = (rate: number) => (rate % 10 === 0 ? `${rate / 10} 折` : `${rate} 折`);

const storedTier = (
  amount: number,
  rates: [number, number, number],
): TicketTemplateSet["tickets"] =>
  rates.map((rate, index) => ({
    kind: "stored_value" as const,
    name: `儲值 ${amount.toLocaleString()}・${rateLabel(rate)}券`,
    payRate: rate,
    sessionPrice: null,
    appliesTo: ["課程"],
    usageLimit: null,
    maxPurchaseQuantity: null,
    expiresOn: null,
    stock: [60, 30, 10][index],
  }));

const storedActivity = (
  amount: number,
  rates: [number, number, number],
): TicketTemplateActivity => ({
  name: `儲值 ${amount.toLocaleString()} + 福袋 500 抽獎（範例）`,
  gameType: "buy_bag_draw",
  participation: `儲值 ${amount.toLocaleString()} + 福袋 500，一次付款後抽獎。抽中的折扣只用在課程、無期限，儲值金額用完自動失效。`,
  bagPrice: 500,
  topUpAmount: amount,
  prizes: rates.map((rate, index) => ({
    ticketName: `儲值 ${amount.toLocaleString()}・${rateLabel(rate)}券`,
    weight: [60, 30, 10][index],
    stock: [60, 30, 10][index],
  })),
});

export const ticketTemplateSets: TicketTemplateSet[] = [
  {
    id: "oil",
    title: "精油福袋範例",
    description:
      "買福袋 500 抽獎，抽產品折扣券 8／75／7／6 折，適用精油不限品項、不限數量。數字可改。",
    tickets: [80, 75, 70, 60].map((rate, index) => ({
      kind: "product" as const,
      name: `精油 ${rateLabel(rate)}券`,
      payRate: rate,
      sessionPrice: null,
      appliesTo: ["精油全部"],
      usageLimit: null,
      maxPurchaseQuantity: null,
      expiresOn: null,
      stock: [40, 30, 20, 10][index],
    })),
    activities: [
      {
        name: "精油福袋抽獎（範例）",
        gameType: "buy_bag_draw",
        participation: "買福袋 500，一次付款後抽獎",
        bagPrice: 500,
        topUpAmount: null,
        prizes: [80, 75, 70, 60].map((rate, index) => ({
          ticketName: `精油 ${rateLabel(rate)}券`,
          weight: [40, 30, 20, 10][index],
          stock: [40, 30, 20, 10][index],
        })),
      },
    ],
  },
  {
    id: "stored_value",
    title: "儲值福袋範例",
    description:
      "儲值 6,600／10,000／20,000 各加福袋 500，一次付款後抽獎。折扣只用在課程、無期限，金額用完失效。機率與庫存 60／30／10 是範例，可改。",
    tickets: [
      ...storedTier(6600, [85, 82, 80]),
      ...storedTier(10000, [75, 72, 70]),
      ...storedTier(20000, [75, 70, 68]),
    ],
    activities: [
      storedActivity(6600, [85, 82, 80]),
      storedActivity(10000, [75, 72, 70]),
      storedActivity(20000, [75, 70, 68]),
    ],
  },
  {
    id: "course",
    title: "課程福袋範例",
    description:
      "買福袋 500 抽獎，抽課程單堂固定價 1,440／1,340／1,240／1,140。結帳時選票、選要買幾堂（最多 20 堂），付單堂價 × 堂數，買到的堂數之後一堂一堂扣，可混店家開放的課程。數字可改。",
    tickets: [1440, 1340, 1240, 1140].map((price, index) => ({
      kind: "course" as const,
      name: `課程單堂 $${price.toLocaleString()} 券`,
      payRate: null,
      sessionPrice: price,
      appliesTo: [],
      usageLimit: 1,
      maxPurchaseQuantity: 20,
      expiresOn: null,
      stock: [40, 30, 20, 10][index],
    })),
    activities: [
      {
        name: "課程福袋抽獎（範例）",
        gameType: "buy_bag_draw",
        participation: "買福袋 500，一次付款後抽獎",
        bagPrice: 500,
        topUpAmount: null,
        prizes: [1440, 1340, 1240, 1140].map((price, index) => ({
          ticketName: `課程單堂 $${price.toLocaleString()} 券`,
          weight: [40, 30, 20, 10][index],
          stock: [40, 30, 20, 10][index],
        })),
      },
    ],
  },
];

/**
 * 活動遊戲設計（唯一的活動系統）。
 *
 * 店家先在票券製作器做票，再在這裡設計活動：選玩法、填參加方式，
 * 從票券庫選獎品票並設定機率（權重）與庫存。客人付款後抽獎，
 * 抽中的票發到會員票券包，結帳時在票券結帳核銷使用。
 */
import type { ActivityAppearance } from "./ticket-appearance";

export type TicketGameType = "buy_bag_draw" | "wheel" | "scratch" | "fortune_board" | "direct";
export type TicketGameStatus = "draft" | "active" | "paused";
/** member=會員站自己抽（預設，結帳只發抽獎資格）；store=店家結帳自動抽。 */
export type TicketDrawMode = "member" | "store";

export type TicketPrize = {
  ticketId: string;
  /** 抽中機率權重（相對值，例如 60/30/10） */
  weight: number;
  /** 這個活動可發出的張數 */
  stock: number;
};

export type TicketGameActivity = {
  id: string;
  name: string;
  gameType: TicketGameType;
  status: TicketGameStatus;
  /** 參加方式說明，例：儲值 6600 + 福袋 500，一次付款後抽獎 */
  participation: string;
  bagPrice: number | null;
  topUpAmount: number | null;
  /** 購買指定商品（商品結帳買到就自動抽獎）；儲值活動不用 */
  designatedProductId: string | null;
  designatedProductName: string | null;
  /** 舊資料／範例未填時視為 member（預設）。儲值活動也依此決定會員站抽或店家自動抽；直接發送不受影響。 */
  drawMode?: TicketDrawMode;
  startsOn: string | null;
  endsOn: string | null;
  prizes: TicketPrize[];
  /** 活動頁面設計（appearance jsonb）；null／未填＝會員站用預設頁面。 */
  appearance?: ActivityAppearance | null;
};

export const ticketDrawModeLabels: Record<TicketDrawMode, string> = {
  member: "會員站自己抽",
  store: "店家結帳自動抽",
};

export const ticketGameLabels: Record<TicketGameType, string> = {
  buy_bag_draw: "買福袋抽獎",
  wheel: "轉盤",
  scratch: "刮刮樂",
  fortune_board: "好運環遊（大富翁）",
  direct: "直接發送",
};

/** 每種玩法預設的參加方式，店家可以自己改。 */
export const ticketGameParticipationDefaults: Record<TicketGameType, string> = {
  buy_bag_draw: "買福袋 500，一次付款後抽獎",
  wheel: "買福袋 500，一次付款後轉一次轉盤",
  scratch: "買福袋 500，一次付款後刮一張刮刮樂",
  fortune_board: "買福袋 500，一次付款後擲骰子走好運環遊",
  direct: "店員直接把票券發給會員，不用抽獎",
};

/** 玩法按鈕／動作的白話名稱。 */
export const ticketGameActionLabels: Record<TicketGameType, string> = {
  buy_bag_draw: "馬上抽獎",
  wheel: "開始轉盤",
  scratch: "刮開刮刮樂",
  fortune_board: "擲骰子",
  direct: "直接發送票券",
};

export function validateTicketGame(activity: TicketGameActivity): string | null {
  if (!activity.name.trim()) return "請填活動名稱";
  if (activity.name.length > 80) return "活動名稱太長（最多 80 字）";
  if (!["buy_bag_draw", "wheel", "scratch", "fortune_board", "direct"].includes(activity.gameType))
    return "請選擇玩法：買福袋抽獎、轉盤、刮刮樂、好運環遊（大富翁）或直接發送";
  if (activity.designatedProductId != null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(activity.designatedProductId))
    return "請重新選擇購買指定商品";
  if (activity.designatedProductId && activity.topUpAmount)
    return "儲值活動不用指定商品，請到儲值管理購買";
  if (activity.designatedProductId && activity.gameType === "direct")
    return "直接發送不用指定商品";
  if (activity.drawMode != null && !["member", "store"].includes(activity.drawMode))
    return "請選擇抽獎方式：會員站自己抽或店家結帳自動抽";
  if (!activity.participation.trim()) return "請填參加方式，例：買福袋 500，一次付款後轉轉盤";
  if (activity.participation.length > 200) return "參加方式太長（最多 200 字）";
  for (const [value, label] of [
    [activity.bagPrice, "福袋價格"],
    [activity.topUpAmount, "儲值金額"],
  ] as const) {
    if (value != null && (!Number.isInteger(value) || value < 0 || value > 1000000))
      return `${label}請填 0 到 1000000 的整數，或留空白`;
  }
  for (const value of [activity.startsOn, activity.endsOn]) {
    if (value != null && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "活動日期格式不正確";
  }
  if (activity.startsOn && activity.endsOn && activity.startsOn > activity.endsOn)
    return "活動結束日不能早於開始日";
  if (!Array.isArray(activity.prizes) || activity.prizes.length === 0)
    return "請至少選一張獎品票";
  if (activity.prizes.length > 24) return "獎品票最多 24 種";
  const seen = new Set<string>();
  for (const prize of activity.prizes) {
    if (!prize.ticketId || seen.has(prize.ticketId)) return "獎品票不能重複選同一張";
    seen.add(prize.ticketId);
    if (!Number.isInteger(prize.weight) || prize.weight < 1 || prize.weight > 100000)
      return "機率權重請填正整數，例：60、30、10";
    if (!Number.isInteger(prize.stock) || prize.stock < 0 || prize.stock > 100000)
      return "獎品庫存請填 0 到 100000 的整數";
  }
  if (!activity.prizes.some((prize) => prize.stock > 0))
    return "至少一種獎品票要有庫存，才能開始活動";
  return null;
}

/**
 * 依權重抽一張獎品票。issuedCounts 是這個活動已發出的張數，
 * 庫存用完的獎品不會再被抽中。random 注入方便測試（0 到 1，不含 1）。
 */
export function pickTicketPrize(
  prizes: TicketPrize[],
  issuedCounts: Record<string, number>,
  random: number,
): TicketPrize | null {
  const available = prizes.filter(
    (prize) => prize.weight > 0 && (issuedCounts[prize.ticketId] ?? 0) < prize.stock,
  );
  const total = available.reduce((sum, prize) => sum + prize.weight, 0);
  if (total <= 0) return null;
  let cursor = Math.min(Math.max(random, 0), 0.999999999) * total;
  for (const prize of available) {
    cursor -= prize.weight;
    if (cursor < 0) return prize;
  }
  return available[available.length - 1] ?? null;
}

export function prizeProbability(prize: TicketPrize, prizes: TicketPrize[]): number {
  const total = prizes.reduce((sum, item) => sum + Math.max(item.weight, 0), 0);
  return total > 0 ? Math.round((prize.weight / total) * 1000) / 10 : 0;
}

/** 活動頁面設計可切換的遊戲樣式（直接發送維持，不切換）。 */
export const switchableGameTypes: TicketGameType[] = ["buy_bag_draw", "wheel", "scratch", "fortune_board"];

/**
 * 切換遊戲樣式的安全檢查：只在買福袋抽獎／幸運轉盤／刮刮樂／好運環遊（大富翁）之間切換，
 * 直接發送維持原玩法；儲值活動（top_up_amount 有值）也可以切換，
 * 儲值購買後用選定的遊戲抽同一獎品池，儲值級距與本金不變。
 * 切換只改活動的 game_type，已發未抽資格（ticket_draw_qualifications）
 * 與獎品池（prizes）都不動，資格消耗與防重抽沿用原本原子 claim。
 * 通過回傳 null，否則回傳給員工看的短訊息。
 */
export function validateGameTypeSwitch(
  current: TicketGameType,
  next: unknown,
): string | null {
  if (typeof next !== "string" || !switchableGameTypes.includes(next as TicketGameType))
    return "遊戲樣式請選買福袋抽獎、幸運轉盤、刮刮樂或好運環遊（大富翁）";
  if (current === "direct") return "直接發送活動維持原玩法，不能切換遊戲樣式";
  return null;
}

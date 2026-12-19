import { describe, expect, it } from "vitest";
import {
  pickTicketPrize,
  prizeProbability,
  switchableGameTypes,
  ticketGameActionLabels,
  ticketGameLabels,
  ticketGameParticipationDefaults,
  validateTicketGame,
  type TicketGameActivity,
} from "./ticket-game";

const activity: TicketGameActivity = {
  id: "activity-1",
  name: "儲值自由福袋",
  gameType: "buy_bag_draw",
  status: "draft",
  participation: "儲值 6600 + 福袋 500，一次付款後抽獎",
  bagPrice: 500,
  topUpAmount: 6600,
  designatedProductId: null,
  designatedProductName: null,
  startsOn: null,
  endsOn: null,
  prizes: [
    { ticketId: "t85", weight: 60, stock: 60 },
    { ticketId: "t82", weight: 30, stock: 30 },
    { ticketId: "t80", weight: 10, stock: 10 },
  ],
};

describe("validateTicketGame", () => {
  it("accepts a buy-bag draw activity with ticket prizes", () => {
    expect(validateTicketGame(activity)).toBeNull();
  });

  it("accepts wheel, scratch and direct games", () => {
    for (const gameType of ["wheel", "scratch", "direct"] as const) {
      expect(validateTicketGame({ ...activity, gameType })).toBeNull();
    }
  });

  it("accepts fortune_board (好運環遊大富翁) incl. stored-value activities", () => {
    expect(validateTicketGame({ ...activity, gameType: "fortune_board" })).toBeNull();
    expect(
      validateTicketGame({
        ...activity,
        gameType: "fortune_board",
        topUpAmount: null,
        designatedProductId: "123e4567-e89b-12d3-a456-426614174000",
      }),
    ).toBeNull();
    expect(ticketGameLabels.fortune_board).toBe("好運環遊（大富翁）");
    expect(ticketGameActionLabels.fortune_board).toBe("擲骰子");
    expect(ticketGameParticipationDefaults.fortune_board).toContain("擲骰子");
    expect(switchableGameTypes).toContain("fortune_board");
    expect(switchableGameTypes).not.toContain("direct");
  });

  it("accepts designated product, rejects it with top-up", () => {
    const id = "123e4567-e89b-12d3-a456-426614174000";
    expect(validateTicketGame({ ...activity, topUpAmount: null, designatedProductId: id })).toBeNull();
    expect(validateTicketGame({ ...activity, designatedProductId: id })).toContain("儲值活動不用指定商品");
  });

  it("draw mode defaults to member and rejects unknown modes", () => {
    const id = "123e4567-e89b-12d3-a456-426614174000";
    expect(validateTicketGame({ ...activity, topUpAmount: null, designatedProductId: id, drawMode: "member" })).toBeNull();
    expect(validateTicketGame({ ...activity, topUpAmount: null, designatedProductId: id, drawMode: "store" })).toBeNull();
    expect(validateTicketGame({ ...activity, drawMode: "auto" as never })).toContain("抽獎方式");
  });

  it("rejects duplicate prizes", () => {
    expect(
      validateTicketGame({
        ...activity,
        prizes: [...activity.prizes, { ticketId: "t85", weight: 1, stock: 1 }],
      }),
    ).toContain("不能重複");
  });
});

describe("pickTicketPrize", () => {
  it("picks by weight", () => {
    expect(pickTicketPrize(activity.prizes, {}, 0)?.ticketId).toBe("t85");
    expect(pickTicketPrize(activity.prizes, {}, 0.65)?.ticketId).toBe("t82");
    expect(pickTicketPrize(activity.prizes, {}, 0.95)?.ticketId).toBe("t80");
  });

  it("skips prizes whose stock is used up", () => {
    expect(pickTicketPrize(activity.prizes, { t85: 60, t82: 30 }, 0)?.ticketId).toBe("t80");
    expect(pickTicketPrize(activity.prizes, { t85: 60, t82: 30, t80: 10 }, 0)).toBeNull();
  });

  it("reports probability percentages", () => {
    expect(prizeProbability(activity.prizes[0], activity.prizes)).toBe(60);
    expect(prizeProbability(activity.prizes[2], activity.prizes)).toBe(10);
  });
});

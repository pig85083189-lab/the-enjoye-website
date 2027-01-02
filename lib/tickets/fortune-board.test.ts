import { describe, expect, it } from "vitest";
import {
  DEFAULT_FORTUNE_SPECIALS,
  estimateFortuneSpecialRates,
  FORTUNE_PRIZE_TILE_INDICES,
  assignFortuneTiles,
  fortuneDiceForSteps,
  fortuneGrandPrizeIndex,
  fortunePrizeShortLabel,
  fortuneTargetForPrize,
  fortuneIssuedBy,
  fortuneTileGridPosition,
  normalizeFortuneSpecials,
  parseFortuneIssuedBy,
  planFortuneForceJourney,
  planFortuneJourney,
  validateFortuneSpecials,
} from "./fortune-board";

const storedValuePrizes = [
  { name: "儲值 85折", weight: 60 },
  { name: "儲值 82折", weight: 30 },
  { name: "儲值 8折", weight: 10 },
];

describe("fortune board layout", () => {
  it("puts start/chance/fate/luck on the four corners", () => {
    const tiles = assignFortuneTiles(storedValuePrizes);
    expect(tiles).toHaveLength(20);
    expect(tiles[0]).toMatchObject({ kind: "start", label: "起點" });
    expect(tiles[5]).toMatchObject({ kind: "chance", label: "機會" });
    expect(tiles[10]).toMatchObject({ kind: "fate", label: "命運" });
    expect(tiles[15]).toMatchObject({ kind: "luck", label: "好運" });
    expect(fortuneTileGridPosition(0)).toEqual({ row: 5, col: 5 });
    expect(fortuneTileGridPosition(5)).toEqual({ row: 5, col: 0 });
    expect(fortuneTileGridPosition(10)).toEqual({ row: 0, col: 0 });
    expect(fortuneTileGridPosition(15)).toEqual({ row: 0, col: 5 });
    const positions = new Set(
      tiles.map((tile) => {
        const pos = fortuneTileGridPosition(tile.index);
        return `${pos.row},${pos.col}`;
      }),
    );
    expect(positions.size).toBe(20);
  });

  it("fills all 16 prize tiles from the prize pool", () => {
    const tiles = assignFortuneTiles(storedValuePrizes);
    const prizeTiles = tiles.filter((tile) => tile.kind === "prize");
    expect(prizeTiles.map((tile) => tile.index)).toEqual([...FORTUNE_PRIZE_TILE_INDICES]);
    expect(prizeTiles.every((tile) => tile.prizeIndex != null)).toBe(true);
  });

  it("gives common prizes more tiles and the rarest exactly one gold tile", () => {
    const tiles = assignFortuneTiles(storedValuePrizes);
    const counts = [0, 1, 2].map(
      (prizeIndex) => tiles.filter((tile) => tile.prizeIndex === prizeIndex).length,
    );
    expect(counts[0]).toBeGreaterThan(counts[1]);
    expect(counts[1]).toBeGreaterThan(counts[2]);
    expect(counts[2]).toBe(1);
    expect(counts[0] + counts[1] + counts[2]).toBe(16);
    const grandTiles = tiles.filter((tile) => tile.isGrandPrize);
    expect(grandTiles).toHaveLength(1);
    expect(grandTiles[0].prizeIndex).toBe(2);
    expect(grandTiles[0].index).toBeGreaterThanOrEqual(2);
    expect(grandTiles[0].index).toBeLessThanOrEqual(12);
    expect(fortuneGrandPrizeIndex(storedValuePrizes)).toBe(2);
  });

  it("every prize is reachable in 2-12 steps when there are at most 9 prizes", () => {
    for (const count of [1, 2, 3, 4, 6, 9]) {
      const prizes = Array.from({ length: count }, (_, i) => ({
        name: `獎品 ${i + 1} 折券`,
        weight: (count - i) * 10,
      }));
      const tiles = assignFortuneTiles(prizes);
      for (let prizeIndex = 0; prizeIndex < count; prizeIndex += 1) {
        const reachable = tiles.some(
          (tile) =>
            tile.prizeIndex === prizeIndex && tile.index >= 2 && tile.index <= 12,
        );
        expect(reachable, `${count} prizes, prize ${prizeIndex}`).toBe(true);
      }
    }
  });

  it("is deterministic and handles empty / oversized pools", () => {
    expect(assignFortuneTiles(storedValuePrizes)).toEqual(
      assignFortuneTiles(storedValuePrizes),
    );
    // 空獎品池與會員站相同：以「驚喜票券」單獎品填滿棋盤。
    const empty = assignFortuneTiles([]);
    expect(empty.filter((tile) => tile.kind === "prize")).toHaveLength(16);
    expect(empty[0].label).toBe("起點");
    expect(empty[1]).toMatchObject({ prizeIndex: 0, label: "驚喜" });

    const many = Array.from({ length: 20 }, (_, i) => ({
      name: `獎品${i}`,
      weight: 20 - i,
    }));
    const tiles = assignFortuneTiles(many);
    const onBoard = new Set(
      tiles.map((tile) => tile.prizeIndex).filter((value) => value != null),
    );
    expect(onBoard.size).toBe(16);
    // 最稀有獎品一定上棋盤、只有 1 格，且金格落在可達範圍（第 12 格）。
    const grandTiles = tiles.filter((tile) => tile.prizeIndex === 19);
    expect(grandTiles).toHaveLength(1);
    expect(grandTiles[0].isGrandPrize).toBe(true);
    expect(grandTiles[0].index).toBe(12);
  });
});

describe("board layout matches member site", () => {
  it("assigns identical tiles for oil / course / stored-value / equal pools", () => {
    // 與會員站 buildFortuneBoard 逐格比對過的陣列（null＝特殊格）。
    const oil = [40, 30, 20, 10].map((weight, i) => ({
      name: `精油 ${[8, 75, 7, 6][i]}折券`,
      weight,
    }));
    expect(assignFortuneTiles(oil).map((tile) => tile.prizeIndex)).toEqual([
      null, 0, 1, 0, 1, null, 0, 2, 0, 1, null, 2, 3, 0, 1, null, 2, 0, 1, 2,
    ]);
    const course = [1440, 1340, 1240, 1140].map((price, i) => ({
      name: `課程 NT$${price.toLocaleString("en-US")}`,
      weight: [40, 30, 20, 10][i],
    }));
    expect(assignFortuneTiles(course).map((tile) => tile.prizeIndex)).toEqual(
      assignFortuneTiles(oil).map((tile) => tile.prizeIndex),
    );
    expect(assignFortuneTiles(storedValuePrizes).map((tile) => tile.prizeIndex)).toEqual([
      null, 0, 1, 0, 1, null, 0, 1, 0, 1, null, 0, 2, 0, 1, null, 0, 0, 0, 0,
    ]);
    const equal = [10, 10, 10, 10].map((weight, i) => ({ name: `獎品${i}`, weight }));
    expect(assignFortuneTiles(equal).map((tile) => tile.prizeIndex)).toEqual([
      null, 0, 1, 2, 0, null, 1, 2, 0, 1, null, 2, 3, 0, 1, null, 2, 0, 1, 2,
    ]);
    // 金格位置也一致：四種獎品池大獎都在第 12 格。
    for (const pool of [oil, course, storedValuePrizes, equal]) {
      expect(assignFortuneTiles(pool).findIndex((tile) => tile.isGrandPrize)).toBe(12);
    }
  });
});

describe("fortune prize short labels", () => {
  it("keeps only the key number", () => {
    expect(fortunePrizeShortLabel("精油 8折券")).toBe("8折");
    expect(fortunePrizeShortLabel("精油 75折券")).toBe("75折");
    expect(fortunePrizeShortLabel("課程 NT$1,440")).toBe("1,440");
    expect(fortunePrizeShortLabel("課程 1440 元")).toBe("1,440");
    expect(fortunePrizeShortLabel("儲值 85折")).toBe("85折");
    expect(fortunePrizeShortLabel("免費課程體驗券")).toBe("免費課程");
    expect(fortunePrizeShortLabel("")).toBe("獎品");
  });

  it("tiles carry short labels from the pool", () => {
    const tiles = assignFortuneTiles([
      { name: "精油 8折券", weight: 40 },
      { name: "課程 NT$1,440", weight: 10 },
    ]);
    const labels = new Set(tiles.map((tile) => tile.label));
    expect(labels.has("8折")).toBe(true);
    expect(labels.has("1,440")).toBe(true);
  });
});

describe("fortune dice and target", () => {
  it("decomposes steps 2-12 into two dice", () => {
    for (let steps = 2; steps <= 12; steps += 1) {
      const dice = fortuneDiceForSteps(steps);
      expect(dice).not.toBeNull();
      expect(dice![0] + dice![1]).toBe(steps);
      expect(dice![0]).toBeGreaterThanOrEqual(1);
      expect(dice![0]).toBeLessThanOrEqual(6);
      expect(dice![1]).toBeGreaterThanOrEqual(1);
      expect(dice![1]).toBeLessThanOrEqual(6);
    }
    expect(fortuneDiceForSteps(1)).toBeNull();
    expect(fortuneDiceForSteps(13)).toBeNull();
  });

  it("lands on the won prize tile when reachable", () => {
    const tiles = assignFortuneTiles(storedValuePrizes);
    for (let prizeIndex = 0; prizeIndex < 3; prizeIndex += 1) {
      for (const random of [0, 0.5, 0.99]) {
        const target = fortuneTargetForPrize(tiles, prizeIndex, random);
        expect(target.viaSpecial).toBe(false);
        expect(tiles[target.tileIndex].prizeIndex).toBe(prizeIndex);
        expect(target.steps).toBe(target.tileIndex);
        expect(target.dice[0] + target.dice[1]).toBe(target.steps);
      }
    }
  });

  it("falls back to chance/fate flip-card when the prize has no reachable tile", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      name: `獎品${i}`,
      weight: 20 - i,
    }));
    const tiles = assignFortuneTiles(many);
    const offBoard = many.findIndex(
      (_, prizeIndex) => !tiles.some((tile) => tile.prizeIndex === prizeIndex),
    );
    expect(offBoard).toBeGreaterThanOrEqual(0);
    const target = fortuneTargetForPrize(tiles, offBoard, 0);
    expect(target.viaSpecial).toBe(true);
    expect([5, 10]).toContain(target.tileIndex);
    expect(target.dice[0] + target.dice[1]).toBe(target.steps);
  });
});

describe("fortune special tiles (v11)", () => {
  const oil = [40, 30, 20, 10].map((weight, i) => ({
    name: `精油 ${[8, 75, 7, 6][i]}折券`,
    weight,
  }));
  const tiles = assignFortuneTiles(oil);
  const specials = { ...normalizeFortuneSpecials(DEFAULT_FORTUNE_SPECIALS), enabled: true };

  it("defaults are disabled per activity with demo tiles and chain limit 6", () => {
    expect(DEFAULT_FORTUNE_SPECIALS.enabled).toBe(false);
    expect(DEFAULT_FORTUNE_SPECIALS.chainLimit).toBe(6);
    expect(DEFAULT_FORTUNE_SPECIALS.tiles.map((tile) => [tile.type, tile.index, tile.steps])).toEqual([
      ["forward", 3, 3],
      ["plane", 6, 6],
      ["double", 9, 0],
      ["back", 18, 3],
    ]);
    expect(normalizeFortuneSpecials(null).enabled).toBe(false);
    expect(normalizeFortuneSpecials({ enabled: true, chainLimit: 99 }).chainLimit).toBe(6);
    // 重複格號：只留第一個啟用的，避免同一格兩個特殊格。
    const dup = normalizeFortuneSpecials({
      enabled: true,
      tiles: [
        { type: "forward", enabled: true, index: 3, steps: 3, label: "前進3格", banner: "前進" },
        { type: "plane", enabled: true, index: 3, steps: 6, label: "搭飛機", banner: "飛" },
      ],
    });
    expect(dup.tiles.find((tile) => tile.type === "plane")?.enabled).toBe(false);
    expect(validateFortuneSpecials(DEFAULT_FORTUNE_SPECIALS)).toBeNull();
    expect(validateFortuneSpecials({ tiles: [{ type: "forward", enabled: true, index: 5, steps: 3, label: "x", banner: "y" }] })).toContain("角落");
    expect(validateFortuneSpecials({ chainLimit: 7 })).toContain("1 到 6");
  });

  it("force trial: forward chains to plane then grand prize tile", () => {
    const journey = planFortuneForceJourney({ tiles, specials, type: "forward" });
    expect(journey?.events.map((event) => event.type)).toEqual(["forward", "plane", "grand"]);
    expect(journey?.finalTileIndex).toBe(12);
    expect(journey?.isGrand).toBe(true);
    expect(journey?.prizeIndex).toBe(3);
    expect(journey?.multiplier).toBe(1);
    expect(journey?.chainCount).toBeLessThanOrEqual(6);
  });

  it("force trial: plane, double, back and grand land like the demo", () => {
    const plane = planFortuneForceJourney({ tiles, specials, type: "plane" });
    expect(plane?.events.map((event) => event.type)).toEqual(["plane", "grand"]);
    expect(plane?.finalTileIndex).toBe(12);

    const double = planFortuneForceJourney({ tiles, specials, type: "double" });
    expect(double?.finalTileIndex).toBe(9);
    expect(double?.multiplier).toBe(2);
    expect(double?.prizeIndex).toBe(tiles[9].prizeIndex);
    expect(double?.events[0].banner).toContain("x2");

    const back = planFortuneForceJourney({ tiles, specials, type: "back" });
    expect(back?.events.map((event) => event.type)).toEqual(["back"]);
    expect(back?.finalTileIndex).toBe(15);
    expect(back?.viaFlip).toBe(true);
    expect(back?.prizeIndex).toBeNull();

    const grand = planFortuneForceJourney({ tiles, specials, type: "grand" });
    expect(grand?.finalTileIndex).toBe(12);
    expect(grand?.isGrand).toBe(true);
    expect(grand?.prizeIndex).toBe(3);

    expect(planFortuneForceJourney({ tiles, specials: DEFAULT_FORTUNE_SPECIALS, type: "double" })).toBeNull();
  });

  it("planned journey always ends on the drawn prize or a flip corner", () => {
    for (let prizeIndex = 0; prizeIndex < oil.length; prizeIndex += 1) {
      for (let fromIndex = 0; fromIndex < 20; fromIndex += 1) {
        for (const random of [0, 0.25, 0.5, 0.75, 0.99]) {
          const journey = planFortuneJourney({
            tiles, prizeIndex, fromIndex, specials, random, allowDouble: true,
          });
          expect(journey.fromIndex).toBe(fromIndex);
          expect(journey.prizeIndex).toBe(prizeIndex);
          expect(journey.chainCount).toBeLessThanOrEqual(6);
          if (journey.viaFlip) {
            expect([5, 10, 15]).toContain(journey.finalTileIndex);
          } else {
            expect(tiles[journey.finalTileIndex].prizeIndex).toBe(prizeIndex);
          }
          if (journey.isGrand) {
            expect(tiles[journey.finalTileIndex].isGrandPrize).toBe(true);
            expect(prizeIndex).toBe(3);
          }
          if (journey.multiplier === 2) {
            expect(journey.events.some((event) => event.type === "double")).toBe(true);
          }
          const dice = journey.segments[0];
          expect(dice.kind).toBe("dice");
          expect(dice.dice![0] + dice.dice![1]).toBe(dice.steps);
          expect(dice.steps).toBeGreaterThanOrEqual(2);
          expect(dice.steps).toBeLessThanOrEqual(12);
        }
      }
    }
  });

  it("movement is exact: total hops = dice + special effects, no extra continue hops", () => {
    // Jun 實測 bug：飛機 +6 後精靈又多跳很多格（沒有停到其他特殊格），
    // 原因是 planner 用 continue 段硬湊到獎品格。現在只選精確停在
    // 抽中獎品格／翻牌角落的骰子路線，總步數一步不多。
    const pools = [
      oil,
      Array.from({ length: 16 }, (_, i) => ({
        name: `課程單堂 $${(1000 + i * 100).toLocaleString("en-US")}券`,
        weight: 16 - i,
      })),
      Array.from({ length: 20 }, (_, i) => ({ name: `獎品${i}`, weight: 20 - i })),
    ];
    for (const pool of pools) {
      const poolTiles = assignFortuneTiles(pool);
      for (let prizeIndex = 0; prizeIndex < pool.length; prizeIndex += 1) {
        for (let fromIndex = 0; fromIndex < 20; fromIndex += 1) {
          for (const allowDouble of [true, false]) {
            for (const random of [0, 0.17, 0.42, 0.71, 0.99]) {
              const journey = planFortuneJourney({
                tiles: poolTiles, prizeIndex, fromIndex, specials, random, allowDouble,
              });
              let current = journey.fromIndex;
              let diceSteps = 0;
              let specialSteps = 0;
              for (const segment of journey.segments) {
                expect<string>(segment.kind).not.toBe("continue");
                expect(segment.fromIndex).toBe(current);
                expect(segment.toIndex).toBe(
                  ((segment.fromIndex + segment.direction * segment.steps) % 20 + 20) % 20,
                );
                if (segment.kind === "dice") {
                  diceSteps += segment.steps;
                  expect(segment.dice![0] + segment.dice![1]).toBe(segment.steps);
                }
                if (segment.kind === "move") {
                  specialSteps += segment.steps;
                  const config = specials.tiles.find((tile) => tile.type === segment.specialType);
                  expect(config?.index).toBe(segment.fromIndex);
                  expect(config?.steps).toBe(segment.steps);
                }
                if (segment.kind === "banner") expect(segment.steps).toBe(0);
                current = segment.toIndex;
              }
              expect(current).toBe(journey.finalTileIndex);
              const totalHops = journey.segments.reduce((sum, segment) => sum + segment.steps, 0);
              expect(totalHops).toBe(diceSteps + specialSteps);
              if (journey.viaFlip) {
                expect([5, 10, 15]).toContain(journey.finalTileIndex);
              } else {
                expect(poolTiles[journey.finalTileIndex].prizeIndex).toBe(prizeIndex);
              }
              if (journey.multiplier === 2) {
                // x2 只在精確停在 x2 格、且格子底下就是抽中獎品時觸發。
                expect(journey.finalTileIndex).toBe(9);
                expect(poolTiles[9].prizeIndex).toBe(prizeIndex);
              }
            }
          }
        }
      }
    }
  });

  it("video regression: plane +6 never continues extra hops to reach the prize tile", () => {
    // 影片情境（16 種獎品、每種 1 格）：從第 16 格擲 7 步停前進格（3）
    // → 前進 3 格到搭飛機（6）→ 飛機 +6 到第 12 格，舊版再多跳 15 格
    // 到第 7 格的獎品。現在這條路線整條不選，改選其他骰子點數。
    const pool16 = Array.from({ length: 16 }, (_, i) => ({
      name: `課程單堂 $${(1000 + i * 100).toLocaleString("en-US")}券`,
      weight: 16 - i,
    }));
    const tiles16 = assignFortuneTiles(pool16);
    const prizeIndex = tiles16[7].prizeIndex!;
    for (let step = 0; step < 100; step += 1) {
      const journey = planFortuneJourney({
        tiles: tiles16, prizeIndex, fromIndex: 16, specials,
        random: step / 100, allowDouble: true,
      });
      expect(journey.segments[0].steps === 7 && journey.events.some((e) => e.type === "plane"))
        .toBe(false);
      expect(journey.segments.some((segment) => (segment.kind as string) === "continue")).toBe(false);
      if (!journey.viaFlip) {
        expect(tiles16[journey.finalTileIndex].prizeIndex).toBe(prizeIndex);
      }
    }
    // 強制踩飛機：1 步踩上飛機格 + 飛機 6 格 = 共 7 步，精確停大獎格。
    const plane = planFortuneForceJourney({ tiles, specials, type: "plane" })!;
    expect(plane.segments.map((segment) => [segment.kind, segment.fromIndex, segment.toIndex, segment.steps]))
      .toEqual([
        ["force", 5, 6, 1],
        ["move", 6, 12, 6],
        ["banner", 12, 12, 0],
      ]);
  });

  it("allowDouble=false never plans a double journey (stock / stored-value guard)", () => {
    for (let prizeIndex = 0; prizeIndex < oil.length; prizeIndex += 1) {
      for (let fromIndex = 0; fromIndex < 20; fromIndex += 1) {
        for (const random of [0, 0.1, 0.3, 0.5, 0.7, 0.9, 0.99]) {
          const journey = planFortuneJourney({
            tiles, prizeIndex, fromIndex, specials, random, allowDouble: false,
          });
          expect(journey.multiplier).toBe(1);
          expect(journey.events.some((event) => event.type === "double")).toBe(false);
        }
      }
    }
  });

  it("disabled specials plan a plain journey with no events", () => {
    const journey = planFortuneJourney({
      tiles, prizeIndex: 0, fromIndex: 0,
      specials: DEFAULT_FORTUNE_SPECIALS, random: 0.5, allowDouble: true,
    });
    expect(journey.events).toEqual([]);
    expect(journey.multiplier).toBe(1);
    expect(tiles[journey.finalTileIndex].prizeIndex).toBe(0);
  });

  it("position continues: next journey starts where the last one ended", () => {
    let fromIndex = 0;
    for (const prizeIndex of [0, 1, 2, 3, 0]) {
      const journey = planFortuneJourney({
        tiles, prizeIndex, fromIndex, specials, random: 0.42, allowDouble: true,
      });
      expect(journey.fromIndex).toBe(fromIndex);
      fromIndex = journey.finalTileIndex;
    }
  });

  it("estimated double rate stays near demo level, not one in five", () => {
    const rates = estimateFortuneSpecialRates({ tiles, prizes: oil, specials });
    expect(rates.doubleRate).toBeGreaterThan(0.03);
    expect(rates.doubleRate).toBeLessThan(0.12);
    expect(rates.anySpecialRate).toBeGreaterThan(rates.doubleRate);
    expect(estimateFortuneSpecialRates({ tiles, prizes: oil, specials: DEFAULT_FORTUNE_SPECIALS }))
      .toEqual({ doubleRate: 0, anySpecialRate: 0 });
  });

  it("issued_by tag round-trips position and multiplier for idempotent replay", () => {
    const journey = planFortuneForceJourney({ tiles, specials, type: "double" })!;
    const qualificationId = "123e4567-e89b-12d3-a456-426614174000";
    const issuedBy = fortuneIssuedBy("member-draw", journey, qualificationId);
    expect(parseFortuneIssuedBy(issuedBy)).toEqual({
      fromIndex: journey.fromIndex,
      finalTileIndex: 9,
      multiplier: 2,
      qualificationId,
    });
    expect(parseFortuneIssuedBy("member-draw")).toBeNull();
    expect(parseFortuneIssuedBy(null)).toBeNull();
  });
});

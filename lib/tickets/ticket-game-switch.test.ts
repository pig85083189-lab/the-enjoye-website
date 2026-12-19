import assert from "node:assert/strict";
import { test } from "vitest";
import { validateGameTypeSwitch } from "./ticket-game";
import {
  mergeAppearance,
  normalizeAppearance,
  validateAppearance,
} from "./ticket-appearance";

test("四種抽獎遊戲可互切（含好運環遊大富翁）", () => {
  assert.equal(validateGameTypeSwitch("buy_bag_draw", "fortune_board"), null);
  assert.equal(validateGameTypeSwitch("wheel", "fortune_board"), null);
  assert.equal(validateGameTypeSwitch("scratch", "fortune_board"), null);
  assert.equal(validateGameTypeSwitch("fortune_board", "wheel"), null);
  assert.equal(validateGameTypeSwitch("fortune_board", "buy_bag_draw"), null);
  assert.equal(validateGameTypeSwitch("fortune_board", "fortune_board"), null);
  assert.equal(validateGameTypeSwitch("buy_bag_draw", "wheel"), null);
  assert.equal(validateGameTypeSwitch("wheel", "scratch"), null);
  assert.equal(validateGameTypeSwitch("scratch", "buy_bag_draw"), null);
  assert.equal(validateGameTypeSwitch("wheel", "wheel"), null);
});

test("直接發送維持、不能切成直接發送；儲值活動可切換遊戲", () => {
  assert.match(validateGameTypeSwitch("direct", "wheel") ?? "", /直接發送/);
  assert.match(validateGameTypeSwitch("direct", "fortune_board") ?? "", /直接發送/);
  assert.match(validateGameTypeSwitch("wheel", "direct") ?? "", /請選/);
  assert.match(validateGameTypeSwitch("fortune_board", "direct") ?? "", /請選/);
  // 儲值活動（top_up_amount 有值）與一般活動一樣可切換，驗證不看儲值級距。
  assert.equal(validateGameTypeSwitch("buy_bag_draw", "wheel"), null);
  assert.equal(validateGameTypeSwitch("buy_bag_draw", "scratch"), null);
  assert.equal(validateGameTypeSwitch("wheel", "buy_bag_draw"), null);
  assert.match(validateGameTypeSwitch("wheel", "unknown") ?? "", /請選/);
  assert.match(validateGameTypeSwitch("wheel", null) ?? "", /請選/);
});

test("切換後舊預設按鈕文字換新遊戲，自訂保留，遊戲樣式欄位不丟", () => {
  const wheel = normalizeAppearance(
    {
      buttonText: "開啟我的福袋",
      gameStyle: { bagEmoji: "🌸", scratchImageUrl: "https://example.com/s.png" },
    },
    "wheel",
  );
  assert.equal(wheel.buttonText, "開始轉盤");
  assert.equal(wheel.gameStyle.bagEmoji, "🌸");
  assert.equal(wheel.gameStyle.scratchImageUrl, "https://example.com/s.png");
  assert.equal(wheel.gameStyle.wheelColors.length >= 2, true);
  const custom = normalizeAppearance({ buttonText: "抽我的好禮" }, "scratch");
  assert.equal(custom.buttonText, "抽我的好禮");
  // 切到好運環遊：舊預設按鈕換「擲骰子」，自訂保留；切回轉盤也換回來。
  const board = normalizeAppearance({ buttonText: "開始轉盤" }, "fortune_board");
  assert.equal(board.buttonText, "擲骰子");
  assert.equal(normalizeAppearance({ buttonText: "擲骰子" }, "wheel").buttonText, "開始轉盤");
  assert.equal(
    normalizeAppearance({ buttonText: "抽我的好禮" }, "fortune_board").buttonText,
    "抽我的好禮",
  );
});

test("背景圖欄位正規化、驗證與部分更新保留", () => {
  const withBg = normalizeAppearance({
    backgroundUrl: "https://example.com/bg.jpg",
    backgroundPath: "org/appearance/bg.jpg",
  });
  assert.equal(withBg.backgroundUrl, "https://example.com/bg.jpg");
  assert.equal(withBg.backgroundPath, "org/appearance/bg.jpg");
  assert.equal(validateAppearance(withBg), null);
  assert.match(
    validateAppearance({ ...withBg, backgroundUrl: "http://example.com/bg.jpg" }) ?? "",
    /背景圖網址要用 https/,
  );
  assert.match(
    validateAppearance({ ...withBg, backgroundPath: "../bg.jpg" }) ?? "",
    /背景圖路徑錯誤/,
  );
  const merged = mergeAppearance(withBg, { buttonText: "抽好禮" });
  assert.equal(merged.backgroundPath, "org/appearance/bg.jpg");
  assert.equal(normalizeAppearance(null).backgroundUrl, "");
});

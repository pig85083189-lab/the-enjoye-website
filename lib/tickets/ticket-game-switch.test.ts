import assert from "node:assert/strict";
import test from "node:test";
import { validateGameTypeSwitch } from "./ticket-game";
import { normalizeAppearance } from "./ticket-appearance";

test("三種抽獎遊戲可互切", () => {
  assert.equal(validateGameTypeSwitch("buy_bag_draw", "wheel"), null);
  assert.equal(validateGameTypeSwitch("wheel", "scratch"), null);
  assert.equal(validateGameTypeSwitch("scratch", "buy_bag_draw"), null);
  assert.equal(validateGameTypeSwitch("wheel", "wheel"), null);
});

test("直接發送維持、不能切成直接發送、儲值活動維持", () => {
  assert.match(validateGameTypeSwitch("direct", "wheel") ?? "", /直接發送/);
  assert.match(validateGameTypeSwitch("wheel", "direct") ?? "", /請選/);
  assert.match(
    validateGameTypeSwitch("buy_bag_draw", "wheel", { topUpAmount: 6600 }) ?? "",
    /儲值/,
  );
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
});

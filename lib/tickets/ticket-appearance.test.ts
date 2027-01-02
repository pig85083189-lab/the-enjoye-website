import { describe, expect, it } from "vitest";
import {
  appearanceExamples,
  APPEARANCE_IMAGE_MAX_BYTES,
  defaultAppearance,
  GAME_BACKGROUND_ACCEPT,
  GAME_BACKGROUND_ANIMATED_IMAGE_MAX_BYTES,
  GAME_BACKGROUND_VIDEO_MAX_BYTES,
  gameBackgroundMediaKind,
  mergeAppearance,
  normalizeAppearance,
  resolveAppearanceUpload,
  validateAppearance,
  wheelLabelLayout,
} from "./ticket-appearance";

describe("activity appearance", () => {
  it("defaults differ by game type and validate", () => {
    for (const gameType of ["buy_bag_draw", "wheel", "scratch", "fortune_board", "direct"] as const) {
      expect(validateAppearance(defaultAppearance(gameType))).toBeNull();
    }
    expect(defaultAppearance("wheel").buttonText).toBe("開始轉盤");
    const board = defaultAppearance("fortune_board");
    expect(board.buttonText).toBe("擲骰子");
    expect(board.primaryColor).toBe("#1e4a3a");
    expect(board.howToText).toContain("擲兩顆骰子");
    expect(board.winTitle).toContain("好運到站");
  });

  it("fortune_board appearance save/load round-trips", () => {
    const saved = {
      ...defaultAppearance("fortune_board"),
      introText: "自訂介紹",
      buttonText: "擲骰子",
    };
    const loaded = normalizeAppearance(
      JSON.parse(JSON.stringify(saved)) as unknown,
      "fortune_board",
    );
    expect(loaded).toEqual(saved);
    expect(validateAppearance(loaded)).toBeNull();
    // 沒存過 appearance 的好運環遊活動：預設按鈕擲骰子、森林綠。
    expect(normalizeAppearance(null, "fortune_board").buttonText).toBe("擲骰子");
    // 部分更新沒帶按鈕文字時保留擲骰子，不洗回福袋預設。
    const merged = normalizeAppearance(
      mergeAppearance(saved, { introText: "改介紹" }, "fortune_board"),
      "fortune_board",
    );
    expect(merged.buttonText).toBe("擲骰子");
    expect(merged.introText).toBe("改介紹");
  });

  it("examples validate and carry no cover image", () => {
    for (const example of appearanceExamples) {
      expect(validateAppearance(example.appearance)).toBeNull();
      expect(example.appearance.coverUrl).toBe("");
      expect(example.appearance.coverPath).toBe("");
    }
  });

  it("normalize fills missing fields and drops bad colors", () => {
    const normalized = normalizeAppearance(
      { primaryColor: "red", gameStyle: { wheelColors: ["#ffffff"] } },
      "scratch",
    );
    expect(normalized.primaryColor).toBe(defaultAppearance("scratch").primaryColor);
    expect(normalized.gameStyle.wheelColors.length).toBeGreaterThanOrEqual(2);
    expect(normalized.buttonText).toBe("開始刮刮");
    expect(normalizeAppearance(null)).toEqual(defaultAppearance("buy_bag_draw"));
  });

  it("old appearance without page fields normalizes with defaults", () => {
    const old = {
      version: 1,
      coverUrl: "",
      coverPath: "",
      coverEmoji: "🧧",
      primaryColor: "#be123c",
      buttonText: "開啟我的福袋",
      winTitle: "恭喜抽中！",
      winText: "票券已放進你的票券包。",
      gameStyle: {
        bagEmoji: "🧧",
        bagColor: "#fff1f2",
        wheelColors: ["#fbcfe8", "#fde68a"],
        scratchCoverColor: "#fda4af",
        scratchText: "刮開看看",
        directEmoji: "🎟️",
      },
    };
    const normalized = normalizeAppearance(old, "wheel");
    expect(normalized.introText).toBe("");
    expect(normalized.howToText).toBe("");
    expect(normalized.prizeDisplay).toBe("tag");
    expect(normalized.gameStyle.scratchImageUrl).toBe("");
    expect(validateAppearance(normalized)).toBeNull();
    expect(normalizeAppearance({ ...old, prizeDisplay: "grid" }).prizeDisplay).toBe("tag");
    expect(normalizeAppearance({ ...old, prizeDisplay: "card" }).prizeDisplay).toBe("card");
  });

  it("validates page text, prize display and scratch image", () => {
    const base = defaultAppearance("scratch");
    expect(validateAppearance({ ...base, introText: "介紹", howToText: "怎麼參加" })).toBeNull();
    expect(validateAppearance({ ...base, introText: "x".repeat(301) })).toContain("活動介紹");
    expect(validateAppearance({ ...base, howToText: 123 })).toContain("怎麼參加");
    expect(validateAppearance({ ...base, prizeDisplay: "grid" })).toContain("獎品展示");
    expect(
      validateAppearance({
        ...base,
        gameStyle: { ...base.gameStyle, scratchImageUrl: "http://example.com/a.png" },
      }),
    ).toContain("https");
    expect(
      validateAppearance({
        ...base,
        gameStyle: { ...base.gameStyle, scratchImageUrl: "https://example.com/a.png" },
      }),
    ).toBeNull();
  });

  it("merge keeps fields the patch does not carry", () => {
    const existing = {
      ...defaultAppearance("buy_bag_draw"),
      introText: "原本介紹",
      prizeDisplay: "card" as const,
      gameStyle: { ...defaultAppearance("buy_bag_draw").gameStyle, bagEmoji: "🌸" },
    };
    const merged = mergeAppearance(existing, {
      howToText: "新的怎麼參加",
      gameStyle: { bagColor: "#fdf2f8" },
    });
    const normalized = normalizeAppearance(merged);
    expect(normalized.introText).toBe("原本介紹");
    expect(normalized.howToText).toBe("新的怎麼參加");
    expect(normalized.prizeDisplay).toBe("card");
    expect(normalized.gameStyle.bagEmoji).toBe("🌸");
    expect(normalized.gameStyle.bagColor).toBe("#fdf2f8");
    expect(validateAppearance(merged)).toBeNull();
    // 沒帶任何欄位＝原樣保留
    expect(normalizeAppearance(mergeAppearance(existing, {}))).toEqual(existing);
  });

  it("wheel background normalizes, validates and survives partial merge", () => {
    const base = {
      ...defaultAppearance("wheel"),
      coverPath: "org/appearance/cover.jpg",
      backgroundPath: "org/appearance/page.jpg",
      wheelBackgroundUrl: "https://example.com/wheel.jpg",
      wheelBackgroundPath: "org/appearance/wheel.jpg",
      primaryColor: "#15803d",
      introText: "原本介紹",
    };
    expect(defaultAppearance("wheel").wheelBackgroundUrl).toBe("");
    expect(defaultAppearance("wheel").wheelBackgroundPath).toBe("");
    expect(normalizeAppearance(base, "wheel").wheelBackgroundPath).toBe(
      "org/appearance/wheel.jpg",
    );
    // 舊 appearance 沒這兩個欄位＝空字串，會員站用粉彩格
    expect(normalizeAppearance({}, "wheel").wheelBackgroundUrl).toBe("");
    expect(validateAppearance(base)).toBeNull();
    expect(
      validateAppearance({ ...base, wheelBackgroundUrl: "http://example.com/w.jpg" }),
    ).toContain("輪盤背景圖網址要用 https");
    expect(validateAppearance({ ...base, wheelBackgroundPath: "../wheel.jpg" })).toContain(
      "輪盤背景圖路徑錯誤",
    );
    expect(validateAppearance({ ...base, wheelBackgroundUrl: 123 })).toContain("輪盤背景圖");
    // 部分更新沒帶輪盤背景：保留；只改輪盤背景：其他欄位不洗掉
    const kept = normalizeAppearance(mergeAppearance(base, { buttonText: "抽好禮" }, "wheel"), "wheel");
    expect(kept.wheelBackgroundPath).toBe("org/appearance/wheel.jpg");
    const onlyWheel = normalizeAppearance(
      mergeAppearance(base, { wheelBackgroundUrl: "", wheelBackgroundPath: "org/appearance/w2.jpg" }, "wheel"),
      "wheel",
    );
    expect(onlyWheel.wheelBackgroundPath).toBe("org/appearance/w2.jpg");
    expect(onlyWheel.coverPath).toBe("org/appearance/cover.jpg");
    expect(onlyWheel.backgroundPath).toBe("org/appearance/page.jpg");
    expect(onlyWheel.primaryColor).toBe("#15803d");
    expect(onlyWheel.introText).toBe("原本介紹");
    expect(onlyWheel.gameStyle.wheelColors).toEqual(base.gameStyle.wheelColors);
    for (const example of appearanceExamples) {
      expect(example.appearance.wheelBackgroundUrl).toBe("");
      expect(example.appearance.wheelBackgroundPath).toBe("");
    }
  });

  it("game background normalizes, validates and survives partial merge", () => {
    const base = {
      ...defaultAppearance("wheel"),
      coverPath: "org/appearance/cover.jpg",
      backgroundPath: "org/appearance/page.jpg",
      gameBackgroundUrl: "https://example.com/game.jpg",
      gameBackgroundPath: "org/appearance/game.jpg",
      wheelBackgroundPath: "org/appearance/wheel.jpg",
      primaryColor: "#15803d",
      introText: "原本介紹",
    };
    expect(defaultAppearance("wheel").gameBackgroundUrl).toBe("");
    expect(defaultAppearance("wheel").gameBackgroundPath).toBe("");
    expect(normalizeAppearance(base, "wheel").gameBackgroundPath).toBe(
      "org/appearance/game.jpg",
    );
    // 舊 appearance 沒這兩個欄位＝空字串，會員站用預設卡片底色
    expect(normalizeAppearance({}, "wheel").gameBackgroundUrl).toBe("");
    expect(validateAppearance(base)).toBeNull();
    expect(
      validateAppearance({ ...base, gameBackgroundUrl: "http://example.com/g.jpg" }),
    ).toContain("遊戲區背景圖網址要用 https");
    expect(validateAppearance({ ...base, gameBackgroundPath: "../game.jpg" })).toContain(
      "遊戲區背景圖路徑錯誤",
    );
    expect(validateAppearance({ ...base, gameBackgroundUrl: 123 })).toContain("遊戲區背景圖");
    // 部分更新沒帶遊戲區背景：保留；只改遊戲區背景：全頁／輪盤等其他欄位不洗掉
    const kept = normalizeAppearance(mergeAppearance(base, { buttonText: "抽好禮" }, "wheel"), "wheel");
    expect(kept.gameBackgroundPath).toBe("org/appearance/game.jpg");
    const onlyGame = normalizeAppearance(
      mergeAppearance(base, { gameBackgroundUrl: "", gameBackgroundPath: "org/appearance/g2.jpg" }, "wheel"),
      "wheel",
    );
    expect(onlyGame.gameBackgroundPath).toBe("org/appearance/g2.jpg");
    expect(onlyGame.coverPath).toBe("org/appearance/cover.jpg");
    expect(onlyGame.backgroundPath).toBe("org/appearance/page.jpg");
    expect(onlyGame.wheelBackgroundPath).toBe("org/appearance/wheel.jpg");
    expect(onlyGame.primaryColor).toBe("#15803d");
    expect(onlyGame.introText).toBe("原本介紹");
    for (const example of appearanceExamples) {
      expect(example.appearance.gameBackgroundUrl).toBe("");
      expect(example.appearance.gameBackgroundPath).toBe("");
    }
  });

it("game background accepts animated gif/webp and mp4/webm, other backgrounds stay static", () => {
    const base = defaultAppearance("wheel");
    // https 網址：gif／webp／mp4／webm（含 query）都可存，http 仍擋。
    for (const url of [
      "https://example.com/bg.gif",
      "https://example.com/bg.webp",
      "https://example.com/bg.mp4",
      "https://example.com/bg.webm?token=abc",
      "https://example.com/bg.jpg",
    ]) {
      expect(validateAppearance({ ...base, gameBackgroundUrl: url })).toBeNull();
    }
    expect(
      validateAppearance({ ...base, gameBackgroundUrl: "http://example.com/bg.mp4" }),
    ).toContain("https");
    // 上傳路徑：遊戲區可放影片，其他背景放影片路徑要擋、維持靜態圖。
    for (const path of ["org/appearance/a.gif", "org/appearance/a.webp", "org/appearance/a.mp4", "org/appearance/a.webm"]) {
      expect(validateAppearance({ ...base, gameBackgroundPath: path })).toBeNull();
    }
    expect(validateAppearance({ ...base, coverPath: "org/appearance/a.mp4" })).toContain("不能用影片");
    expect(validateAppearance({ ...base, wheelBackgroundPath: "org/appearance/a.webm" })).toContain("不能用影片");
    expect(validateAppearance({ ...base, backgroundPath: "org/appearance/a.mp4" })).toContain("不能用影片");
    expect(validateAppearance({ ...base, gameBackgroundPath: "org/appearance/a.exe" })).toContain("路徑錯誤");
    // 媒體種類判斷：影片用 video、gif/webp/靜態用 img、沒設定退預設底色。
    expect(gameBackgroundMediaKind("https://example.com/bg.mp4")).toBe("video");
    expect(gameBackgroundMediaKind("https://example.com/bg.WEBM?x=1")).toBe("video");
    expect(gameBackgroundMediaKind("/api/staff/tickets/appearance-media?path=org%2Fappearance%2Fa.mp4")).toBe("video");
    expect(gameBackgroundMediaKind("https://example.com/bg.gif")).toBe("image");
    expect(gameBackgroundMediaKind("https://example.com/bg.webp")).toBe("image");
    expect(gameBackgroundMediaKind("https://cdn.example.com/image/abc")).toBe("image");
    expect(gameBackgroundMediaKind("")).toBe("none");
    // 上傳上限：影片 10 MB、gif/webp 5 MB、png/jpg 3 MB；其他背景一律 3 MB 且拒影片。
    expect(GAME_BACKGROUND_VIDEO_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(GAME_BACKGROUND_ANIMATED_IMAGE_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(APPEARANCE_IMAGE_MAX_BYTES).toBe(3 * 1024 * 1024);
    expect(resolveAppearanceUpload({ type: "video/mp4", name: "a.mp4" }, true)?.maxBytes).toBe(GAME_BACKGROUND_VIDEO_MAX_BYTES);
    expect(resolveAppearanceUpload({ type: "video/webm", name: "a.webm" }, true)?.extension).toBe("webm");
    expect(resolveAppearanceUpload({ type: "image/gif", name: "a.gif" }, true)?.maxBytes).toBe(GAME_BACKGROUND_ANIMATED_IMAGE_MAX_BYTES);
    expect(resolveAppearanceUpload({ type: "image/webp", name: "a.webp" }, true)?.maxBytes).toBe(GAME_BACKGROUND_ANIMATED_IMAGE_MAX_BYTES);
    expect(resolveAppearanceUpload({ type: "image/png", name: "a.png" }, true)?.maxBytes).toBe(APPEARANCE_IMAGE_MAX_BYTES);
    expect(resolveAppearanceUpload({ type: "video/mp4", name: "a.mp4" }, false)).toBeNull();
    expect(resolveAppearanceUpload({ type: "image/gif", name: "a.gif" }, false)?.maxBytes).toBe(APPEARANCE_IMAGE_MAX_BYTES);
    // 手機選影片 mime 空白時用副檔名補；不支援格式拒絕。
    expect(resolveAppearanceUpload({ type: "", name: "clip.MP4" }, true)?.mimeType).toBe("video/mp4");
    expect(resolveAppearanceUpload({ type: "video/quicktime", name: "a.mov" }, true)).toBeNull();
    expect(GAME_BACKGROUND_ACCEPT).toContain("video/mp4");
    expect(GAME_BACKGROUND_ACCEPT).toContain("video/webm");
    expect(GAME_BACKGROUND_ACCEPT).toContain("image/gif");
    expect(GAME_BACKGROUND_ACCEPT).toContain("image/webp");
  });

  it("rejects non-https cover and bad paths", () => {
    const base = defaultAppearance("buy_bag_draw");
    expect(validateAppearance({ ...base, coverUrl: "http://example.com/a.png" })).toContain("https");
    expect(validateAppearance({ ...base, coverUrl: "https://example.com/a.png" })).toBeNull();
    expect(validateAppearance({ ...base, coverPath: "../secret.png" })).toContain("路徑");
  });
});

describe("wheel label layout (preview matches member site)", () => {
  it("centers each label on its segment centerline at one radius", () => {
    const four = [0, 1, 2, 3].map((i) => wheelLabelLayout("精油 8 折券", i, 4));
    expect(four.map((l) => l.angleDeg)).toEqual([45, 135, 225, 315]);
    const eight = Array.from({ length: 8 }, (_, i) =>
      wheelLabelLayout("精油 8 折券", i, 8),
    );
    expect(eight.map((l) => l.angleDeg)).toEqual([
      22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5,
    ]);
    expect(new Set([...four, ...eight].map((l) => l.radiusRatio)).size).toBe(1);
    expect(eight[0].widthRatio).toBeLessThan(four[0].widthRatio);
  });

  it("keeps short names at base size and wraps/shrinks long names", () => {
    const short = wheelLabelLayout("精油 8 折券", 0, 4);
    expect(short.fontSizeRatio).toBe(0.046);
    expect(short.lines).toEqual(["精油 8 折券"]);
    expect(wheelLabelLayout("精油 8 折券", 0, 8).lines).toEqual(["精油", "8 折券"]);
    expect(wheelLabelLayout("課程 1,440 元", 0, 8).lines).toEqual(["課程", "1,440 元"]);
    const long = wheelLabelLayout("儲值金加碼贈送課程體驗券", 0, 8);
    expect(long.lines).toHaveLength(2);
    expect(long.fontSizeRatio).toBeLessThan(0.046);
    expect(long.lines.join("")).toBe("儲值金加碼贈送課程體驗券");
    expect(wheelLabelLayout("超級無敵長的獎品名稱測試文字券", 0, 8).lines).toHaveLength(3);
  });
});

describe("fortune special tiles appearance config", () => {
  it("defaults disabled and round-trips through save/load", () => {
    const board = defaultAppearance("fortune_board");
    expect(board.gameStyle.fortuneSpecials.enabled).toBe(false);
    expect(board.gameStyle.fortuneSpecials.chainLimit).toBe(6);
    const enabled = {
      ...board,
      gameStyle: {
        ...board.gameStyle,
        fortuneSpecials: { ...board.gameStyle.fortuneSpecials, enabled: true },
      },
    };
    const loaded = normalizeAppearance(JSON.parse(JSON.stringify(enabled)) as unknown, "fortune_board");
    expect(loaded).toEqual(enabled);
    expect(validateAppearance(loaded)).toBeNull();
    // 舊 appearance 沒有 fortuneSpecials：補預設關閉，不影響既有活動。
    const legacy = JSON.parse(JSON.stringify(board)) as Record<string, unknown>;
    delete (legacy.gameStyle as Record<string, unknown>).fortuneSpecials;
    expect(normalizeAppearance(legacy, "fortune_board").gameStyle.fortuneSpecials.enabled).toBe(false);
    expect(validateAppearance(legacy)).toBeNull();
  });

  it("partial merge keeps special tiles the patch does not carry", () => {
    const board = defaultAppearance("fortune_board");
    const existing = {
      ...board,
      gameStyle: {
        ...board.gameStyle,
        fortuneSpecials: { ...board.gameStyle.fortuneSpecials, enabled: true },
      },
    };
    const merged = normalizeAppearance(
      mergeAppearance(existing, { gameStyle: { bagEmoji: "🌸" } }, "fortune_board"),
      "fortune_board",
    );
    expect(merged.gameStyle.fortuneSpecials.enabled).toBe(true);
    const toggled = normalizeAppearance(
      mergeAppearance(existing, { gameStyle: { fortuneSpecials: { chainLimit: 3 } } }, "fortune_board"),
      "fortune_board",
    );
    expect(toggled.gameStyle.fortuneSpecials.enabled).toBe(true);
    expect(toggled.gameStyle.fortuneSpecials.chainLimit).toBe(3);
    expect(toggled.gameStyle.fortuneSpecials.tiles).toHaveLength(4);
  });

  it("rejects duplicate special tile indices on save", () => {
    const board = defaultAppearance("fortune_board");
    const bad = {
      ...board,
      gameStyle: {
        ...board.gameStyle,
        fortuneSpecials: {
          ...board.gameStyle.fortuneSpecials,
          enabled: true,
          tiles: board.gameStyle.fortuneSpecials.tiles.map((tile) =>
            tile.type === "plane" ? { ...tile, index: 3 } : tile,
          ),
        },
      },
    };
    expect(validateAppearance(bad)).toContain("同一格");
  });
});

/**
 * 活動頁面設計（存 ticket_game_activities.appearance jsonb，每個活動自己一頁）。
 *
 * 會員站讀同一張表套用。結構固定如下，欄位缺漏時會員站用預設值：
 * {
 *   version: 1,
 *   coverUrl: string,      // https 圖片網址，"" 表示不用
 *   coverPath: string,     // storage bucket special-activity-media 的路徑，"" 表示不用；
 *                          // 會員站需在伺服器端換 signed URL，不要直接當圖片網址
 *   backgroundUrl: string, // 活動頁背景圖 https 網址，"" 表示用預設柔和背景
 *   backgroundPath: string,// 全頁背景圖 storage 路徑（同封面 bucket），"" 表示不用；
 *                          // 建議手機直式 1080×1920，會員站伺服器端換 signed URL
 *   gameBackgroundUrl: string, // 遊戲區背景圖 https 網址（遊戲大區塊底圖），"" 表示用預設卡片底色
 *   gameBackgroundPath: string,// 遊戲區背景圖 storage 路徑（同封面 bucket），"" 表示不用；
 *                          // 建議正方形 1080×1080，會員站伺服器端換 signed URL
 *   wheelBackgroundUrl: string, // 輪盤背景圖 https 網址（轉盤圓形內底圖），"" 表示用粉彩格
 *   wheelBackgroundPath: string,// 輪盤背景圖 storage 路徑（同封面 bucket），"" 表示不用；
 *                          // 建議正方形 1024×1024，會員站伺服器端換 signed URL
 *   coverEmoji: string,    // 沒有封面圖時顯示
 *   primaryColor: string,  // #RRGGBB 主顏色（標題、按鈕）
 *   introText: string,     // 活動介紹，"" 表示用參加方式文字
 *   howToText: string,     // 怎麼參加，"" 表示用參加方式文字
 *   prizeDisplay: "tag" | "card", // 獎品展示：標籤式／卡片式
 *   buttonText: string,    // 參加按鈕文字
 *   winTitle: string,      // 抽中畫面標題
 *   winText: string,       // 抽中畫面說明（票券名稱由會員站另外顯示）
 *   gameStyle: {
 *     bagEmoji: string,          // 買福袋抽獎：福袋圖案
 *     bagColor: string,          // 買福袋抽獎：福袋底色 #RRGGBB
 *     wheelColors: string[],     // 轉盤：扇形顏色 #RRGGBB，2-8 色循環
 *     scratchCoverColor: string, // 刮刮樂：刮開前底色 #RRGGBB
 *     scratchImageUrl: string,   // 刮刮樂：刮開前底圖 https 網址，"" 表示不用
 *     scratchText: string,       // 刮刮樂：刮開前文字
 *     directEmoji: string        // 直接發送：票券圖案
 *   }
 * }
 */

export type AppearanceGameType = "buy_bag_draw" | "wheel" | "scratch" | "direct";
export type PrizeDisplay = "tag" | "card";

export type ActivityAppearance = {
  version: 1;
  coverUrl: string;
  coverPath: string;
  backgroundUrl: string;
  backgroundPath: string;
  gameBackgroundUrl: string;
  gameBackgroundPath: string;
  wheelBackgroundUrl: string;
  wheelBackgroundPath: string;
  coverEmoji: string;
  primaryColor: string;
  introText: string;
  howToText: string;
  prizeDisplay: PrizeDisplay;
  buttonText: string;
  winTitle: string;
  winText: string;
  gameStyle: {
    bagEmoji: string;
    bagColor: string;
    wheelColors: string[];
    scratchCoverColor: string;
    scratchImageUrl: string;
    scratchText: string;
    directEmoji: string;
  };
};

const hexPattern = /^#[0-9a-fA-F]{6}$/;

export function defaultAppearance(gameType: AppearanceGameType): ActivityAppearance {
  const buttonText: Record<AppearanceGameType, string> = {
    buy_bag_draw: "開啟福袋",
    wheel: "開始轉盤",
    scratch: "開始刮刮",
    direct: "領取票券",
  };
  const coverEmoji: Record<AppearanceGameType, string> = {
    buy_bag_draw: "🧧",
    wheel: "🎡",
    scratch: "🎟️",
    direct: "🎁",
  };
  return {
    version: 1,
    coverUrl: "",
    coverPath: "",
    backgroundUrl: "",
    backgroundPath: "",
    gameBackgroundUrl: "",
    gameBackgroundPath: "",
    wheelBackgroundUrl: "",
    wheelBackgroundPath: "",
    coverEmoji: coverEmoji[gameType],
    primaryColor: "#be123c",
    introText: "",
    howToText: "",
    prizeDisplay: "tag",
    buttonText: buttonText[gameType],
    winTitle: "恭喜抽中！",
    winText: "票券已放進你的票券包，結帳時可以使用。",
    gameStyle: {
      bagEmoji: "🧧",
      bagColor: "#fff1f2",
      wheelColors: ["#fbcfe8", "#fde68a", "#bbf7d0", "#bfdbfe", "#e9d5ff", "#fed7aa"],
      scratchCoverColor: "#fda4af",
      scratchImageUrl: "",
      scratchText: "刮開看看",
      directEmoji: "🎟️",
    },
  };
}

/** 可套用再改數字的外觀範例（不含店家專屬資料）。 */
export const appearanceExamples: { id: string; title: string; appearance: ActivityAppearance }[] = [
  {
    id: "festive-red",
    title: "喜氣紅範例",
    appearance: {
      ...defaultAppearance("buy_bag_draw"),
      coverEmoji: "🧧",
      primaryColor: "#be123c",
      gameStyle: { ...defaultAppearance("buy_bag_draw").gameStyle, bagColor: "#fff1f2" },
    },
  },
  {
    id: "soft-pink",
    title: "柔和粉範例",
    appearance: {
      ...defaultAppearance("buy_bag_draw"),
      coverEmoji: "🌸",
      primaryColor: "#db2777",
      prizeDisplay: "card",
      buttonText: "抽我的好禮",
      winTitle: "抽到了！",
      gameStyle: {
        ...defaultAppearance("buy_bag_draw").gameStyle,
        bagEmoji: "🌸",
        bagColor: "#fdf2f8",
        wheelColors: ["#fbcfe8", "#f9a8d4", "#fde68a", "#e9d5ff"],
        scratchCoverColor: "#f9a8d4",
      },
    },
  },
  {
    id: "calm-green",
    title: "清新綠範例",
    appearance: {
      ...defaultAppearance("buy_bag_draw"),
      coverEmoji: "🍀",
      primaryColor: "#15803d",
      buttonText: "試試手氣",
      winTitle: "好運到！",
      gameStyle: {
        ...defaultAppearance("buy_bag_draw").gameStyle,
        bagEmoji: "🍀",
        bagColor: "#f0fdf4",
        wheelColors: ["#bbf7d0", "#fde68a", "#bfdbfe", "#fbcfe8"],
        scratchCoverColor: "#86efac",
      },
    },
  },
];

function text(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/** 各遊戲歷來用過的預設按鈕文字；切換遊戲後舊預設換新遊戲的，自訂文字保留。 */
const knownDefaultButtons = new Set([
  "開啟我的福袋", "開啟福袋", "馬上抽獎",
  "開始轉盤", "刮開刮刮樂", "開始刮刮", "領取票券",
]);

export function isKnownDefaultButton(value: string): boolean {
  return knownDefaultButtons.has(value.trim());
}

/** 把資料庫／前端傳來的 appearance 補齊成完整結構；無效顏色退回預設。 */
export function normalizeAppearance(
  value: unknown,
  gameType: AppearanceGameType = "buy_bag_draw",
): ActivityAppearance {
  const fallback = defaultAppearance(gameType);
  if (!value || typeof value !== "object" || Array.isArray(value)) return fallback;
  const row = value as Record<string, unknown>;
  const style =
    row.gameStyle && typeof row.gameStyle === "object" && !Array.isArray(row.gameStyle)
      ? (row.gameStyle as Record<string, unknown>)
      : {};
  const color = (input: unknown, def: string) =>
    typeof input === "string" && hexPattern.test(input) ? input : def;
  const wheelColors = Array.isArray(style.wheelColors)
    ? style.wheelColors.filter(
        (item): item is string => typeof item === "string" && hexPattern.test(item),
      )
    : [];
  return {
    version: 1,
    coverUrl: text(row.coverUrl, ""),
    coverPath: text(row.coverPath, ""),
    backgroundUrl: text(row.backgroundUrl, ""),
    backgroundPath: text(row.backgroundPath, ""),
    gameBackgroundUrl: text(row.gameBackgroundUrl, ""),
    gameBackgroundPath: text(row.gameBackgroundPath, ""),
    wheelBackgroundUrl: text(row.wheelBackgroundUrl, ""),
    wheelBackgroundPath: text(row.wheelBackgroundPath, ""),
    coverEmoji: text(row.coverEmoji, fallback.coverEmoji) || fallback.coverEmoji,
    primaryColor: color(row.primaryColor, fallback.primaryColor),
    introText: text(row.introText, "").slice(0, 300),
    howToText: text(row.howToText, "").slice(0, 300),
    prizeDisplay: row.prizeDisplay === "card" ? "card" : "tag",
    buttonText: (() => {
      const button = text(row.buttonText, fallback.buttonText) || fallback.buttonText;
      return knownDefaultButtons.has(button.trim()) ? fallback.buttonText : button;
    })(),
    winTitle: text(row.winTitle, fallback.winTitle) || fallback.winTitle,
    winText: text(row.winText, fallback.winText),
    gameStyle: {
      bagEmoji: text(style.bagEmoji, fallback.gameStyle.bagEmoji) || fallback.gameStyle.bagEmoji,
      bagColor: color(style.bagColor, fallback.gameStyle.bagColor),
      wheelColors: wheelColors.length >= 2 ? wheelColors.slice(0, 8) : fallback.gameStyle.wheelColors,
      scratchCoverColor: color(style.scratchCoverColor, fallback.gameStyle.scratchCoverColor),
      scratchImageUrl: text(style.scratchImageUrl, ""),
      scratchText: text(style.scratchText, fallback.gameStyle.scratchText),
      directEmoji:
        text(style.directEmoji, fallback.gameStyle.directEmoji) || fallback.gameStyle.directEmoji,
    },
  };
}

/** 儲存前驗證；回傳短錯誤訊息，通過回傳 null。 */
export function validateAppearance(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "外觀資料格式錯誤";
  const row = value as Record<string, unknown>;
  if (row.version != null && row.version !== 1) return "外觀版本不支援，請重新整理";
  if (row.coverUrl != null && typeof row.coverUrl !== "string") return "封面圖片網址格式錯誤";
  if (row.coverPath != null && typeof row.coverPath !== "string") return "封面圖片路徑錯誤，請重新上傳";
  if (row.backgroundUrl != null && typeof row.backgroundUrl !== "string")
    return "全頁背景圖網址格式錯誤";
  if (row.backgroundPath != null && typeof row.backgroundPath !== "string")
    return "全頁背景圖路徑錯誤，請重新上傳";
  if (row.gameBackgroundUrl != null && typeof row.gameBackgroundUrl !== "string")
    return "遊戲區背景圖網址格式錯誤";
  if (row.gameBackgroundPath != null && typeof row.gameBackgroundPath !== "string")
    return "遊戲區背景圖路徑錯誤，請重新上傳";
  if (row.wheelBackgroundUrl != null && typeof row.wheelBackgroundUrl !== "string")
    return "輪盤背景圖網址格式錯誤";
  if (row.wheelBackgroundPath != null && typeof row.wheelBackgroundPath !== "string")
    return "輪盤背景圖路徑錯誤，請重新上傳";
  for (const [input, label] of [
    [row.introText, "活動介紹"],
    [row.howToText, "怎麼參加"],
  ] as const) {
    if (input != null && (typeof input !== "string" || input.length > 300))
      return `${label}請填 300 字以內`;
  }
  if (row.prizeDisplay != null && row.prizeDisplay !== "tag" && row.prizeDisplay !== "card")
    return "獎品展示請選標籤式或卡片式";
  for (const [url, label] of [
    [text(row.coverUrl, ""), "封面圖片"],
    [text(row.backgroundUrl, ""), "全頁背景圖"],
    [text(row.gameBackgroundUrl, ""), "遊戲區背景圖"],
    [text(row.wheelBackgroundUrl, ""), "輪盤背景圖"],
  ] as const) {
    if (!url) continue;
    if (url.length > 1000) return `${label}網址太長`;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return `${label}網址格式錯誤`;
    }
    if (parsed.protocol !== "https:") return `${label}網址要用 https 開頭`;
  }
  for (const [path, label] of [
    [text(row.coverPath, ""), "封面圖片"],
    [text(row.backgroundPath, ""), "全頁背景圖"],
    [text(row.gameBackgroundPath, ""), "遊戲區背景圖"],
    [text(row.wheelBackgroundPath, ""), "輪盤背景圖"],
  ] as const) {
    if (path && (path.length > 300 || path.includes("..") || path.startsWith("/")))
      return `${label}路徑錯誤，請重新上傳`;
  }
  for (const [input, label, max] of [
    [row.coverEmoji, "封面圖案", 8],
    [row.buttonText, "按鈕文字", 30],
    [row.winTitle, "抽中標題", 40],
    [row.winText, "抽中說明", 120],
  ] as const) {
    if (typeof input !== "string" || input.trim().length === 0 || input.length > max)
      return `${label}請填 1 到 ${max} 字`;
  }
  if (typeof row.primaryColor !== "string" || !hexPattern.test(row.primaryColor))
    return "主顏色格式錯誤";
  const style = row.gameStyle as Record<string, unknown> | undefined;
  if (!style || typeof style !== "object" || Array.isArray(style)) return "遊戲樣式格式錯誤";
  if (style.scratchImageUrl != null) {
    if (typeof style.scratchImageUrl !== "string" || style.scratchImageUrl.length > 1000)
      return "刮刮樂底圖網址太長";
    if (style.scratchImageUrl) {
      let parsed: URL;
      try {
        parsed = new URL(style.scratchImageUrl);
      } catch {
        return "刮刮樂底圖網址格式錯誤";
      }
      if (parsed.protocol !== "https:") return "刮刮樂底圖網址要用 https 開頭";
    }
  }
  for (const [input, label] of [
    [style.bagColor, "福袋底色"],
    [style.scratchCoverColor, "刮刮樂底色"],
  ] as const) {
    if (typeof input !== "string" || !hexPattern.test(input)) return `${label}格式錯誤`;
  }
  for (const [input, label, max] of [
    [style.bagEmoji, "福袋圖案", 8],
    [style.scratchText, "刮刮樂文字", 20],
    [style.directEmoji, "票券圖案", 8],
  ] as const) {
    if (typeof input !== "string" || input.trim().length === 0 || input.length > max)
      return `${label}請填 1 到 ${max} 字`;
  }
  if (
    !Array.isArray(style.wheelColors) ||
    style.wheelColors.length < 2 ||
    style.wheelColors.length > 8 ||
    style.wheelColors.some((item) => typeof item !== "string" || !hexPattern.test(item))
  )
    return "轉盤顏色請選 2 到 8 種";
  return null;
}

/**
 * 部分更新合併：patch 沒帶的欄位保留既有值（不覆寫），gameStyle 逐欄合併。
 * 回傳合併後的原始物件，呼叫端再 validateAppearance + normalizeAppearance。
 */
export function mergeAppearance(
  existing: unknown,
  patch: unknown,
  gameType: AppearanceGameType = "buy_bag_draw",
): Record<string, unknown> {
  const base = normalizeAppearance(existing, gameType) as unknown as Record<string, unknown>;
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return base;
  const row = patch as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(row)) {
    if (key === "gameStyle" && value && typeof value === "object" && !Array.isArray(value)) {
      merged.gameStyle = {
        ...(base.gameStyle as Record<string, unknown>),
        ...(value as Record<string, unknown>),
      };
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

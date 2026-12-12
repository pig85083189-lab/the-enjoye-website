/**
 * 活動外觀設計（存 ticket_game_activities.appearance jsonb）。
 *
 * 會員站讀同一張表套用。結構固定如下，欄位缺漏時會員站用預設值：
 * {
 *   version: 1,
 *   coverUrl: string,      // https 圖片網址，"" 表示不用
 *   coverPath: string,     // storage bucket special-activity-media 的路徑，"" 表示不用；
 *                          // 會員站需在伺服器端換 signed URL，不要直接當圖片網址
 *   coverEmoji: string,    // 沒有封面圖時顯示
 *   primaryColor: string,  // #RRGGBB 主顏色（標題、按鈕）
 *   buttonText: string,    // 參加按鈕文字
 *   winTitle: string,      // 抽中畫面標題
 *   winText: string,       // 抽中畫面說明（票券名稱由會員站另外顯示）
 *   gameStyle: {
 *     bagEmoji: string,          // 買福袋抽獎：福袋圖案
 *     bagColor: string,          // 買福袋抽獎：福袋底色 #RRGGBB
 *     wheelColors: string[],     // 轉盤：扇形顏色 #RRGGBB，2-8 色循環
 *     scratchCoverColor: string, // 刮刮樂：刮開前底色 #RRGGBB
 *     scratchText: string,       // 刮刮樂：刮開前文字
 *     directEmoji: string        // 直接發送：票券圖案
 *   }
 * }
 */

export type AppearanceGameType = "buy_bag_draw" | "wheel" | "scratch" | "direct";

export type ActivityAppearance = {
  version: 1;
  coverUrl: string;
  coverPath: string;
  coverEmoji: string;
  primaryColor: string;
  buttonText: string;
  winTitle: string;
  winText: string;
  gameStyle: {
    bagEmoji: string;
    bagColor: string;
    wheelColors: string[];
    scratchCoverColor: string;
    scratchText: string;
    directEmoji: string;
  };
};

const hexPattern = /^#[0-9a-fA-F]{6}$/;

export function defaultAppearance(gameType: AppearanceGameType): ActivityAppearance {
  const buttonText: Record<AppearanceGameType, string> = {
    buy_bag_draw: "開啟我的福袋",
    wheel: "開始轉盤",
    scratch: "刮開刮刮樂",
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
    coverEmoji: coverEmoji[gameType],
    primaryColor: "#be123c",
    buttonText: buttonText[gameType],
    winTitle: "恭喜抽中！",
    winText: "票券已放進你的票券包，結帳時可以使用。",
    gameStyle: {
      bagEmoji: "🧧",
      bagColor: "#fff1f2",
      wheelColors: ["#fbcfe8", "#fde68a", "#bbf7d0", "#bfdbfe", "#e9d5ff", "#fed7aa"],
      scratchCoverColor: "#fda4af",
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
    coverEmoji: text(row.coverEmoji, fallback.coverEmoji) || fallback.coverEmoji,
    primaryColor: color(row.primaryColor, fallback.primaryColor),
    buttonText: text(row.buttonText, fallback.buttonText) || fallback.buttonText,
    winTitle: text(row.winTitle, fallback.winTitle) || fallback.winTitle,
    winText: text(row.winText, fallback.winText),
    gameStyle: {
      bagEmoji: text(style.bagEmoji, fallback.gameStyle.bagEmoji) || fallback.gameStyle.bagEmoji,
      bagColor: color(style.bagColor, fallback.gameStyle.bagColor),
      wheelColors: wheelColors.length >= 2 ? wheelColors.slice(0, 8) : fallback.gameStyle.wheelColors,
      scratchCoverColor: color(style.scratchCoverColor, fallback.gameStyle.scratchCoverColor),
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
  const coverUrl = text(row.coverUrl, "");
  if (coverUrl) {
    if (coverUrl.length > 1000) return "封面圖片網址太長";
    let parsed: URL;
    try {
      parsed = new URL(coverUrl);
    } catch {
      return "封面圖片網址格式錯誤";
    }
    if (parsed.protocol !== "https:") return "封面圖片網址要用 https 開頭";
  }
  const coverPath = text(row.coverPath, "");
  if (coverPath && (coverPath.length > 300 || coverPath.includes("..") || coverPath.startsWith("/")))
    return "封面圖片路徑錯誤，請重新上傳";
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

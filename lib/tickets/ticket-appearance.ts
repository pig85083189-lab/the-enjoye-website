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
 *   gameBackgroundUrl: string, // 遊戲區背景圖 https 網址（遊戲大區塊底圖），"" 表示用預設卡片底色；
 *                          // 可為靜態圖／gif／動態 webp／mp4／webm（以副檔名判斷影片）
 *   gameBackgroundPath: string,// 遊戲區背景圖 storage 路徑（同封面 bucket），"" 表示不用；
 *                          // 建議正方形 1080×1080，會員站伺服器端換 signed URL；
 *                          // 上傳上限：影片 mp4/webm 10 MB、gif/webp 5 MB、png/jpg 3 MB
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
 *     directEmoji: string,       // 直接發送：票券圖案
 *     fortuneSpecials: {         // 好運環遊特殊格（逐活動開關，預設關閉）
 *       enabled: boolean,
 *       chainLimit: number,      // 連鎖上限 1-6，預設 6
 *       tiles: [{ type: "forward"|"plane"|"double"|"back", enabled: boolean,
 *                 index: number, // 格號 1-19，不可放角落 0/5/10/15
 *                 steps: number, // 移動步數 1-12，double 固定 0
 *                 label: string, banner: string }],
 *       grand: { enabled: boolean, label: string, banner: string }
 *              // 終點大獎＝最稀有獎品金格，無固定格號
 *     }
 *   }
 * }
 */

import {
  DEFAULT_FORTUNE_SPECIALS,
  normalizeFortuneSpecials,
  validateFortuneSpecials,
  type FortuneSpecialsConfig,
} from "./fortune-board";

export type { FortuneSpecialsConfig };

export type AppearanceGameType = "buy_bag_draw" | "wheel" | "scratch" | "fortune_board" | "direct";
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
    fortuneSpecials: FortuneSpecialsConfig;
  };
};

const hexPattern = /^#[0-9a-fA-F]{6}$/;

/**
 * 遊戲區背景圖動態媒體：gif／動態 webp 用 <img>、mp4／webm 用 <video>，
 * 其他背景（封面／全頁／輪盤）維持靜態圖不變。
 * 上限分開算：影片 10 MB、gif/webp 5 MB、png/jpg 沿用原本 3 MB。
 * 遊戲區背景上傳走 Supabase signed upload URL 直傳，不經 Vercel 函式
 * （函式 request body 上限約 4.5 MB，10 MB 影片經 route 會被平台擋下）。
 */
export const APPEARANCE_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const GAME_BACKGROUND_ANIMATED_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const GAME_BACKGROUND_VIDEO_MAX_BYTES = 10 * 1024 * 1024;
export const GAME_BACKGROUND_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,.mp4,.webm";

export type GameBackgroundMediaKind = "video" | "image" | "none";

/**
 * 由網址／storage 路徑／後台預覽代理網址（?path=...mp4）判斷遊戲區背景媒體種類。
 * 無副檔名的 https 網址（CDN 靜態圖）退回 image 當靜態圖顯示，讀不到時呼叫端再退預設底色。
 */
export function gameBackgroundMediaKind(source: string): GameBackgroundMediaKind {
  const trimmed = source.trim();
  if (!trimmed) return "none";
  let candidate = trimmed;
  const pathParam = candidate.match(/[?&]path=([^&#]+)/);
  if (pathParam) {
    try {
      candidate = decodeURIComponent(pathParam[1]);
    } catch {
      candidate = pathParam[1];
    }
  } else {
    candidate = candidate.split(/[?#]/)[0];
  }
  if (/\.(mp4|webm)$/i.test(candidate)) return "video";
  return "image";
}

const appearanceUploadTypes: Record<string, { mimeType: string; extension: string }> = {
  "image/png": { mimeType: "image/png", extension: "png" },
  "image/jpeg": { mimeType: "image/jpeg", extension: "jpg" },
  "image/webp": { mimeType: "image/webp", extension: "webp" },
  "image/gif": { mimeType: "image/gif", extension: "gif" },
  "video/mp4": { mimeType: "video/mp4", extension: "mp4" },
  "video/webm": { mimeType: "video/webm", extension: "webm" },
};
const appearanceUploadExtensions: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
};

/**
 * 解析上傳檔案種類與大小上限。allowVideo 只給遊戲區背景圖；
 * 其他背景傳 false，影片一律拒絕、維持原本 png/jpg/webp/gif 3 MB。
 * 瀏覽器沒給 mime 時用副檔名補（部分手機選 mp4/webm 時 type 是空的）。
 */
export function resolveAppearanceUpload(
  file: { type: string; name: string },
  allowVideo: boolean,
): { mimeType: string; extension: string; maxBytes: number } | null {
  let mimeType = file.type.trim().toLowerCase();
  if (!appearanceUploadTypes[mimeType]) {
    const extension = file.name.trim().toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
    mimeType = appearanceUploadExtensions[extension] ?? "";
  }
  const found = appearanceUploadTypes[mimeType];
  if (!found) return null;
  const isVideo = mimeType.startsWith("video/");
  if (isVideo && !allowVideo) return null;
  const maxBytes = !allowVideo
    ? APPEARANCE_IMAGE_MAX_BYTES
    : isVideo
      ? GAME_BACKGROUND_VIDEO_MAX_BYTES
      : mimeType === "image/gif" || mimeType === "image/webp"
        ? GAME_BACKGROUND_ANIMATED_IMAGE_MAX_BYTES
        : APPEARANCE_IMAGE_MAX_BYTES;
  return { ...found, maxBytes };
}

export function defaultAppearance(gameType: AppearanceGameType): ActivityAppearance {
  const buttonText: Record<AppearanceGameType, string> = {
    buy_bag_draw: "開啟福袋",
    wheel: "開始轉盤",
    scratch: "開始刮刮",
    fortune_board: "擲骰子",
    direct: "領取票券",
  };
  const coverEmoji: Record<AppearanceGameType, string> = {
    buy_bag_draw: "🧧",
    wheel: "🎡",
    scratch: "🎟️",
    fortune_board: "🎲",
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
    // 好運環遊（大富翁）預設療癒森林深綠；其他遊戲維持原本喜氣紅。
    primaryColor: gameType === "fortune_board" ? "#1e4a3a" : "#be123c",
    introText:
      gameType === "fortune_board"
        ? "擲骰子走療癒森林好運環遊，停在哪一格，就抽中那一格的好禮。"
        : "",
    howToText:
      gameType === "fortune_board"
        ? "付款後擲兩顆骰子，棋子往前走，停在哪一格就抽中那格的票券。停在機會／命運格會翻牌揭曉獎品。"
        : "",
    prizeDisplay: "tag",
    buttonText: buttonText[gameType],
    winTitle: gameType === "fortune_board" ? "好運到站，恭喜抽中！" : "恭喜抽中！",
    winText: "票券已放進你的票券包，結帳時可以使用。",
    gameStyle: {
      bagEmoji: "🧧",
      bagColor: "#fff1f2",
      wheelColors: ["#fbcfe8", "#fde68a", "#bbf7d0", "#bfdbfe", "#e9d5ff", "#fed7aa"],
      scratchCoverColor: "#fda4af",
      scratchImageUrl: "",
      scratchText: "刮開看看",
      directEmoji: "🎟️",
      fortuneSpecials: normalizeFortuneSpecials(DEFAULT_FORTUNE_SPECIALS),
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
  "開始轉盤", "刮開刮刮樂", "開始刮刮", "擲骰子", "領取票券",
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
      fortuneSpecials: normalizeFortuneSpecials(style.fortuneSpecials),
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
  for (const [path, label, allowVideo] of [
    [text(row.coverPath, ""), "封面圖片", false],
    [text(row.backgroundPath, ""), "全頁背景圖", false],
    [text(row.gameBackgroundPath, ""), "遊戲區背景圖", true],
    [text(row.wheelBackgroundPath, ""), "輪盤背景圖", false],
  ] as const) {
    if (path && (path.length > 300 || path.includes("..") || path.startsWith("/")))
      return `${label}路徑錯誤，請重新上傳`;
    // 影片只准放遊戲區背景；封面／全頁／輪盤背景維持靜態圖，
    // 避免把遊戲區背景上傳的 mp4/webm 路徑誤存到其他背景欄位。
    if (path && !allowVideo && /\.(mp4|webm)$/i.test(path))
      return `${label}不能用影片，請重新上傳圖片`;
    if (path && allowVideo && !/\.(png|jpe?g|webp|gif|mp4|webm)$/i.test(path))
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
  const fortuneSpecialsError = validateFortuneSpecials(style.fortuneSpecials);
  if (fortuneSpecialsError) return fortuneSpecialsError;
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
      const stylePatch = value as Record<string, unknown>;
      const baseStyle = base.gameStyle as Record<string, unknown>;
      merged.gameStyle = { ...baseStyle, ...stylePatch };
      // fortuneSpecials 部分更新時逐欄合併（tiles 依 type、grand 逐欄），
      // patch 沒帶的特殊格保留既有設定，不被預設值蓋掉。
      const specialsPatch = stylePatch.fortuneSpecials;
      if (specialsPatch && typeof specialsPatch === "object" && !Array.isArray(specialsPatch)) {
        const baseSpecials = normalizeFortuneSpecials(baseStyle.fortuneSpecials);
        const patchRow = specialsPatch as Record<string, unknown>;
        const patchTiles = Array.isArray(patchRow.tiles) ? patchRow.tiles : [];
        (merged.gameStyle as Record<string, unknown>).fortuneSpecials = {
          ...baseSpecials,
          ...patchRow,
          tiles: baseSpecials.tiles.map((tile) => {
            const found = patchTiles.find(
              (item): item is Record<string, unknown> =>
                Boolean(item) && typeof item === "object" && !Array.isArray(item) &&
                (item as Record<string, unknown>).type === tile.type,
            );
            return found ? { ...tile, ...found } : tile;
          }),
          grand: {
            ...baseSpecials.grand,
            ...(patchRow.grand && typeof patchRow.grand === "object" && !Array.isArray(patchRow.grand)
              ? (patchRow.grand as Record<string, unknown>)
              : {}),
          },
        };
      }
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

/**
 * 轉盤獎品文字排版（會員站與後台手機預覽共用同一套數字，兩邊同步修改）：
 * - 每格文字中心落在該格中心線上（angleDeg = 格中心角，指針在正上方 0 度），
 *   距圓心固定 radiusRatio × 轉盤直徑，不因獎品名長短或行數偏位；
 * - 文字盒寬依格數算：不超過該格在文字半徑處的弦寬（留邊距），
 *   格數越多盒越窄，文字不溢進相鄰格；
 * - 短名維持基準字級不縮小；長名先均衡換行（最多 2 行，極長 3 行），
 *   仍放不下才逐級縮字級，行寬大致相等、不出現歪斜的鋸齒換行。
 * 呼叫端用 translate(-50%,-50%) rotate(angleDeg) translateY(-radius)
 * 把文字盒中心精準放在格中心線上，旋轉時跟著格子一起轉；
 * 停格時中獎格中心線對齊正上方指針，文字正向好讀。
 */
export type WheelLabelLayout = {
  /** 格中心角（度，0 = 正上方，順時針）。 */
  angleDeg: number;
  /** 文字中心距圓心 / 轉盤直徑，每格相同。 */
  radiusRatio: number;
  /** 文字盒寬 / 轉盤直徑。 */
  widthRatio: number;
  /** 字級 / 轉盤直徑。 */
  fontSizeRatio: number;
  /** 均衡切好的顯示行（1-3 行）。 */
  lines: string[];
};

const WHEEL_LABEL_RADIUS_RATIO = 0.355;
const WHEEL_LABEL_FONT_RATIOS = [0.046, 0.043, 0.04, 0.037, 0.034];

/** 估字寬（em）：中文字 1、半形字約 0.55、空白 0.35。 */
function wheelLabelCharUnits(char: string): number {
  if (char === " ") return 0.35;
  return char.charCodeAt(0) <= 0xff ? 0.55 : 1;
}

function wheelLabelTextUnits(text: string): number {
  return Array.from(text).reduce(
    (sum, char) => sum + wheelLabelCharUnits(char),
    0,
  );
}

/** 把獎品名切成行寬大致相等的 lineCount 行；半形詞組（如 1,440）不切斷，行首行尾不留空白。 */
function splitWheelLabelLines(name: string, lineCount: number): string[] {
  const text = name.replace(/\s+/g, " ").trim();
  if (lineCount <= 1 || text.length <= 1) return [text];
  // token：半形連續字元一組、中文字一字一組、空白獨立一組。
  const tokens = text.match(/[\x00-\xff]+|[^\x00-\xff]/g) ?? [text];
  const tokenUnits = tokens.map((token) =>
    token === " " ? 0 : wheelLabelTextUnits(token),
  );
  // 在 token 邊界切 lineCount-1 刀，挑最寬一行最窄的切法（行寬最均衡）。
  let best: string[] | null = null;
  let bestWidest = Infinity;
  const choose = (start: number, linesLeft: number, acc: string[]) => {
    if (linesLeft === 1) {
      const lines = [...acc, tokens.slice(start).join("").trim()];
      const widest = Math.max(
        ...lines.map((line) => wheelLabelTextUnits(line)),
      );
      if (lines.every(Boolean) && widest < bestWidest) {
        bestWidest = widest;
        best = lines;
      }
      return;
    }
    let units = 0;
    for (let end = start; end < tokens.length - linesLeft + 1; end += 1) {
      units += tokenUnits[end];
      if (units === 0) continue;
      choose(end + 1, linesLeft - 1, [
        ...acc,
        tokens.slice(start, end + 1).join("").trim(),
      ]);
    }
  };
  choose(0, lineCount, []);
  return best ?? [text];
}

export function wheelLabelLayout(
  name: string,
  prizeIndex: number,
  segmentCount: number,
): WheelLabelLayout {
  const count = Math.max(1, Math.floor(segmentCount) || 1);
  const index = ((Math.floor(prizeIndex) % count) + count) % count;
  const segment = 360 / count;
  const angleDeg = index * segment + segment / 2;
  const widthRatio =
    count <= 2
      ? 0.36
      : Math.min(
          0.36,
          2 * WHEEL_LABEL_RADIUS_RATIO * Math.sin(Math.PI / count) * 0.92,
        );
  const label = name.trim() || "獎品";
  const units = Math.max(1, wheelLabelTextUnits(label));
  // 1.04 補字距（letter-spacing .02em）與估寬誤差。
  const linesNeeded = (fontRatio: number) =>
    Math.ceil((units * fontRatio * 1.04) / widthRatio);
  let fontSizeRatio =
    WHEEL_LABEL_FONT_RATIOS[WHEEL_LABEL_FONT_RATIOS.length - 1];
  let lineCount = Math.min(3, Math.max(1, linesNeeded(fontSizeRatio)));
  for (const candidate of WHEEL_LABEL_FONT_RATIOS) {
    if (linesNeeded(candidate) <= 2) {
      fontSizeRatio = candidate;
      lineCount = Math.max(1, linesNeeded(candidate));
      break;
    }
  }
  return {
    angleDeg,
    radiusRatio: WHEEL_LABEL_RADIUS_RATIO,
    widthRatio,
    fontSizeRatio,
    lines: splitWheelLabelLines(label, lineCount),
  };
}

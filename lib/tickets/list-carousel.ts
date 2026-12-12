/**
 * 特殊活動列表上方輪播圖（組織層級設定，存 Finance
 * organizations.activity_list_carousel jsonb，version 1）。
 * 後台「活動頁面設計 → 列表輪播圖」寫入、會員站讀取套用，兩邊格式一致：
 * {
 *   version: 1,
 *   slides: [{
 *     id: string,
 *     imageUrl: string,        // https 圖片網址，"" 表示不用（建議 1200×675）
 *     imagePath: string,       // storage bucket special-activity-media 路徑，
 *                              // "" 表示不用；會員站伺服器端換 signed URL
 *     activityId: string|null  // 點圖連結的活動，null＝不連結
 *   }]
 * }
 * 欄位不存在（SQL 未執行）時後台不能儲存，會員站用進行中活動封面輪播。
 * 輪播圖是整個組織一份，不綁單一活動，所以不放 ticket_game_activities.appearance。
 */

export type ListCarouselSlide = {
  id: string;
  imageUrl: string;
  imagePath: string;
  activityId: string | null;
};

export type ListCarousel = {
  version: 1;
  slides: ListCarouselSlide[];
};

export const MAX_LIST_CAROUSEL_SLIDES = 10;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function emptyListCarousel(): ListCarousel {
  return { version: 1, slides: [] };
}

/** 把資料庫／前端傳來的輪播圖補齊成完整結構；沒圖的項目略過。 */
export function normalizeListCarousel(value: unknown): ListCarousel {
  if (!value || typeof value !== "object" || Array.isArray(value)) return emptyListCarousel();
  const row = value as Record<string, unknown>;
  if (row.version != null && row.version !== 1) return emptyListCarousel();
  if (!Array.isArray(row.slides)) return emptyListCarousel();
  const slides: ListCarouselSlide[] = [];
  for (const item of row.slides.slice(0, MAX_LIST_CAROUSEL_SLIDES)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const slide = item as Record<string, unknown>;
    const imageUrl = typeof slide.imageUrl === "string" ? slide.imageUrl.trim() : "";
    const imagePath = typeof slide.imagePath === "string" ? slide.imagePath.trim() : "";
    if (!imageUrl && !imagePath) continue;
    slides.push({
      id: typeof slide.id === "string" && slide.id ? slide.id.slice(0, 80) : `slide-${slides.length + 1}`,
      imageUrl,
      imagePath,
      activityId:
        typeof slide.activityId === "string" && uuidPattern.test(slide.activityId)
          ? slide.activityId
          : null,
    });
  }
  return { version: 1, slides };
}

/** 儲存前驗證；回傳短錯誤訊息，通過回傳 null。 */
export function validateListCarousel(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "輪播圖資料格式錯誤";
  const row = value as Record<string, unknown>;
  if (row.version != null && row.version !== 1) return "輪播圖版本不支援，請重新整理";
  if (!Array.isArray(row.slides)) return "輪播圖資料格式錯誤";
  if (row.slides.length > MAX_LIST_CAROUSEL_SLIDES)
    return `輪播圖最多 ${MAX_LIST_CAROUSEL_SLIDES} 張`;
  for (let i = 0; i < row.slides.length; i++) {
    const item = row.slides[i];
    const label = `第 ${i + 1} 張輪播圖`;
    if (!item || typeof item !== "object" || Array.isArray(item)) return `${label}格式錯誤`;
    const slide = item as Record<string, unknown>;
    const imageUrl = typeof slide.imageUrl === "string" ? slide.imageUrl.trim() : "";
    const imagePath = typeof slide.imagePath === "string" ? slide.imagePath.trim() : "";
    if (!imageUrl && !imagePath) return `${label}請上傳圖片或填圖片網址`;
    if (imageUrl) {
      if (imageUrl.length > 1000) return `${label}網址太長`;
      let parsed: URL;
      try {
        parsed = new URL(imageUrl);
      } catch {
        return `${label}網址格式錯誤`;
      }
      if (parsed.protocol !== "https:") return `${label}網址要用 https 開頭`;
    }
    if (imagePath && (imagePath.length > 300 || imagePath.includes("..") || imagePath.startsWith("/")))
      return `${label}圖片路徑錯誤，請重新上傳`;
    if (
      slide.activityId != null &&
      slide.activityId !== "" &&
      (typeof slide.activityId !== "string" || !uuidPattern.test(slide.activityId))
    )
      return `${label}連結活動錯誤，請重新選`;
  }
  return null;
}

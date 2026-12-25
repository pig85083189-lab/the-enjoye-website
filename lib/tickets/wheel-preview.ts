/**
 * 後台幸運轉盤預覽試玩的純邏輯（不打 API、不扣資格、不發票）。
 * 正式抽獎結果永遠由伺服器依獎品池決定；這裡只讓店家在活動頁面
 * 設計右邊手機預覽按「開始轉盤」時，依同一獎品池權重模擬停格，
 * 確認格子／顏色／文字在 Jun 核准的森林木框轉盤上看起來對不對。
 */

/** 每格圖示（依獎品在獎品池的順序循環，同一獎品每次試玩圖示相同）。 */
export const WHEEL_SEGMENT_ICONS = [
  "🎟️",
  "🎁",
  "🌸",
  "🍀",
  "✨",
  "💝",
  "🧧",
  "🎡",
] as const;

export function wheelSegmentIcon(prizeIndex: number): string {
  const index =
    ((Math.floor(prizeIndex) % WHEEL_SEGMENT_ICONS.length) +
      WHEEL_SEGMENT_ICONS.length) %
    WHEEL_SEGMENT_ICONS.length;
  return WHEEL_SEGMENT_ICONS[index];
}

/**
 * 依獎品池權重挑試玩停格。權重 <=0 或非有限值視為 0；
 * 全部權重都是 0 時退回等機率。random 傳入方便測試（0 <= random < 1）。
 */
export function pickWheelTrialIndex(
  weights: number[],
  random: number = Math.random(),
): number {
  const count = Math.max(1, weights.length);
  const safe = Array.from({ length: count }, (_, index) => {
    const weight = weights[index];
    return Number.isFinite(weight) && weight > 0 ? weight : 0;
  });
  const total = safe.reduce((sum, weight) => sum + weight, 0);
  const unit = Math.min(Math.max(random, 0), 0.999999999);
  if (total <= 0) return Math.min(count - 1, Math.floor(unit * count));
  let cursor = unit * total;
  for (let index = 0; index < count; index += 1) {
    cursor -= safe[index];
    if (cursor < 0) return index;
  }
  return count - 1;
}

/**
 * 下一次試玩的最終旋轉角（度，累加不歸零，轉盤只往前轉）。
 * 格 i 的中心角是 i*segment + segment/2（0 = 正上方葉子指針，
 * 順時針）；最終角度 mod 360 必須讓中獎格中心正好停在指針下，
 * 所以 targetMod = (360 - 中心角) mod 360，再加上整圈數。
 */
export function nextWheelRotation(
  currentRotation: number,
  winIndex: number,
  segmentCount: number,
  turns = 6,
): number {
  const count = Math.max(1, Math.floor(segmentCount) || 1);
  const index = ((Math.floor(winIndex) % count) + count) % count;
  const segment = 360 / count;
  const centerAngle = index * segment + segment / 2;
  const targetMod = (360 - centerAngle) % 360;
  const currentMod = ((currentRotation % 360) + 360) % 360;
  const delta = ((targetMod - currentMod) + 360) % 360;
  return currentRotation + Math.max(0, Math.floor(turns)) * 360 + delta;
}

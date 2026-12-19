/**
 * 好運環遊（大富翁）棋盤純邏輯（後台預覽與會員站共用同一套，會員站鏡像此檔）。
 *
 * 棋盤是正方形 20 格外圈（6×6 格線的外圍）：
 * - 0 起點（右下角）→ 沿底邊往左 → 5 機會（左下角）→ 沿左邊往上
 *   → 10 命運（左上角）→ 沿頂邊往右 → 15 好運（右上角）→ 沿右邊往下回起點。
 * - 其餘 16 格是獎品格，依活動獎品池分配：每種獎品至少 1 格（獎品 ≤16 種時），
 *   格數大致依機率權重（常見獎品多格），最稀有獎品固定 1 格金色大獎格。
 * - 客人從起點擲兩顆骰子走 2–12 步；獎品 ≤9 種時每種獎品在 2–12 步範圍內
 *   至少有 1 格，可以直接走到。獎品不在可達範圍（或獎品 >16 種沒上棋盤）時，
 *   改停在機會（5）／命運（10）格翻牌揭曉，結果仍由伺服器先決定，
 *   棋盤動畫只是把已決定的結果演給客人看。
 */

export type FortunePrizeInput = {
  name: string;
  /** 機率權重（相對值）；沒填視為等權重。 */
  weight?: number | null;
};

export type FortuneTileKind = "start" | "chance" | "fate" | "luck" | "prize";

export type FortuneTile = {
  index: number;
  kind: FortuneTileKind;
  /** kind=prize 時對應獎品池的第幾種獎品；沒有獎品池時為 null。 */
  prizeIndex: number | null;
  label: string;
  /** 最稀有獎品的金色大獎格。 */
  isGrandPrize: boolean;
};

export const FORTUNE_BOARD_TILE_COUNT = 20;

/** 四個角落特殊格：起點／機會／命運／好運。 */
export const FORTUNE_SPECIAL_TILES: Record<number, { kind: FortuneTileKind; label: string }> = {
  0: { kind: "start", label: "起點" },
  5: { kind: "chance", label: "機會" },
  10: { kind: "fate", label: "命運" },
  15: { kind: "luck", label: "好運" },
};

/** 16 個獎品格的位置（扣掉四個角落）。 */
export const FORTUNE_PRIZE_TILE_INDICES = [
  1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 19,
] as const;

/** 兩顆骰子從起點一步可達的步數範圍。 */
export const FORTUNE_REACHABLE_MIN = 2;
export const FORTUNE_REACHABLE_MAX = 12;

/** 療癒森林配色（後台預覽與會員站共用）。 */
export const FORTUNE_BOARD_COLORS = {
  board: "#14342a",
  tile: "#f4f8ec",
  tileAlt: "#e2f0d8",
  tileWarm: "#f7ecd2",
  grandTile: "#f6c453",
  centre: "#eef6e4",
  button: "#1e4a3a",
  token: "#d4af37",
  ink: "#1e3a2f",
} as const;

/** 格子在 6×6 格線的位置（row／col 皆 0 起算），棋子與格子排版共用。 */
export function fortuneTileGridPosition(index: number): { row: number; col: number } {
  const i = ((Math.floor(index) % 20) + 20) % 20;
  if (i <= 5) return { row: 5, col: 5 - i }; // 底邊：右下起點往左到機會
  if (i <= 10) return { row: 10 - i, col: 0 }; // 左邊：往上到命運
  if (i <= 15) return { row: 0, col: i - 10 }; // 頂邊：往右到好運
  return { row: i - 15, col: 5 }; // 右邊：往下回起點
}

/**
 * 獎品短標籤（格子很小，只放最關鍵的數字）：
 * 「精油 8折券」→「8折」、「課程 NT$1,440」→「1,440」、「儲值 85折」→「85折」。
 * 沒有折數也沒有金額時，去掉券／票尾字後取前 6 字。
 */
export function fortunePrizeShortLabel(name: string): string {
  const text = (name ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "獎品";
  const discount = text.match(/(\d+(?:\.\d+)?)\s*折/);
  if (discount) return `${discount[1]}折`;
  const money =
    text.match(/(?:NT\$|NT|\$)\s*([\d,]+)/i) ??
    text.match(/(\d{1,3}(?:,\d{3})+|\d{3,})/);
  if (money) return Number(money[1].replace(/,/g, "")).toLocaleString("en-US");
  const cleaned = text.replace(/(折扣券|優惠券|體驗券|票券|券|票)$/, "").trim() || text;
  return Array.from(cleaned).slice(0, 6).join("");
}

/** 權重缺漏／無效視為 1（與會員站 fortune-board.ts 相同）。 */
function effectiveWeight(prize: FortunePrizeInput): number {
  const weight = typeof prize.weight === "number" ? prize.weight : NaN;
  return Number.isFinite(weight) && weight > 0 ? weight : 1;
}

/**
 * 大獎是哪一種獎品（與會員站 fortuneRarestPrizeIndex 相同）：
 * 權重最低（最稀有）；同權重挑折扣最深（折數最小），再同挑池中最後一個。
 * 沒有獎品回傳 -1。
 */
export function fortuneGrandPrizeIndex(prizes: FortunePrizeInput[]): number {
  let best = 0;
  let bestWeight = Infinity;
  let bestDiscount = Infinity;
  prizes.forEach((prize, index) => {
    const weight = effectiveWeight(prize);
    const match = prize.name.match(/(\d+(?:\.\d+)?)\s*折/);
    const discount = match ? Number(match[1]) : Infinity;
    if (weight < bestWeight || (weight === bestWeight && discount <= bestDiscount)) {
      best = index;
      bestWeight = weight;
      bestDiscount = discount;
    }
  });
  return prizes.length ? best : -1;
}

/**
 * 每種獎品分到幾格（總和 16；與會員站 fortuneTileCounts 相同，
 * 加上 >16 種時的修正）：先每種獎品 1 格，剩下格子依權重最大餘數法分配，
 * 大獎固定只有 1 格（只有一種獎品時整盤都是它）。
 * 獎品 >16 種時，大獎必上棋盤，其餘依權重高到低取滿 16 格
 * （同權重依池順序），沒上棋盤的獎品抽中時改停機會／命運格翻牌。
 */
function fortuneTileCounts(prizes: FortunePrizeInput[]): number[] {
  const counts = prizes.map(() => 0);
  if (!prizes.length) return counts;
  const slots = FORTUNE_PRIZE_TILE_INDICES.length;
  const rarest = fortuneGrandPrizeIndex(prizes);
  if (prizes.length > slots) {
    const others = prizes
      .map((prize, index) => ({ index, weight: effectiveWeight(prize) }))
      .filter((item) => item.index !== rarest)
      .sort((a, b) => b.weight - a.weight || a.index - b.index);
    counts[rarest] = 1;
    for (const item of others.slice(0, slots - 1)) counts[item.index] = 1;
    return counts;
  }
  for (let i = 0; i < prizes.length; i += 1) counts[i] = 1;
  let remaining = slots - prizes.length;
  if (remaining <= 0) return counts;
  const eligible = prizes
    .map((prize, index) => ({ index, weight: effectiveWeight(prize) }))
    .filter(({ index }) => prizes.length === 1 || index !== rarest);
  const totalWeight = eligible.reduce((sum, item) => sum + item.weight, 0);
  const shares = eligible.map((item) => {
    const exact = (remaining * item.weight) / totalWeight;
    return { index: item.index, whole: Math.floor(exact), frac: exact % 1 };
  });
  for (const share of shares) {
    counts[share.index] += share.whole;
    remaining -= share.whole;
  }
  shares
    .sort((a, b) => b.frac - a.frac || a.index - b.index)
    .forEach((share) => {
      if (remaining > 0) {
        counts[share.index] += 1;
        remaining -= 1;
      }
    });
  return counts;
}

/**
 * 依獎品池排 20 格棋盤（與會員站 buildFortuneBoard 完全相同的
 * 貪婪排版：同獎品盡量不相鄰、剩格越多越先排；獎品 ≤9 種時每種
 * 至少一格在 2–12 步可達範圍，含金色大獎格）。
 * 獎品 >16 種時額外保證：大獎那 1 格落在可達範圍（最後一個可達格
 * 12 還沒排到大獎就先排大獎），不會被擠到走不到的位置。
 * 同一獎品池後台預覽與會員站排出一模一樣的棋盤。
 */
export function assignFortuneTiles(prizesInput: FortunePrizeInput[]): FortuneTile[] {
  const prizes = prizesInput.length ? prizesInput : [{ name: "驚喜票券", weight: 1 }];
  const counts = fortuneTileCounts(prizes);
  const rarest = fortuneGrandPrizeIndex(prizes);
  const remaining = [...counts];
  const placedReachable = new Set<number>();
  const assignment = new Map<number, number>();
  const reachable = new Set<number>(
    FORTUNE_PRIZE_TILE_INDICES.filter(
      (index) => index >= FORTUNE_REACHABLE_MIN && index <= FORTUNE_REACHABLE_MAX,
    ),
  );
  const lastReachableSlot = Math.max(...reachable);
  let previous = -1;

  const slotsLeft = [...FORTUNE_PRIZE_TILE_INDICES];
  for (const slot of FORTUNE_PRIZE_TILE_INDICES) {
    slotsLeft.shift();
    const reachableLeft =
      (reachable.has(slot) ? 1 : 0) +
      slotsLeft.filter((item) => reachable.has(item)).length;
    // 還沒進可達範圍、但有格子的獎品；可達格快不夠時優先排它們。
    const unplaced = prizes
      .map((_, index) => index)
      .filter((index) => remaining[index] > 0 && !placedReachable.has(index));
    const mustPlaceReachable =
      reachable.has(slot) && unplaced.length > 0 && unplaced.length >= reachableLeft;
    let candidates = prizes
      .map((_, index) => index)
      .filter((index) => remaining[index] > 0)
      .filter((index) => !mustPlaceReachable || unplaced.includes(index));
    // 獎品 >16 種時大獎保證可達：最後一個可達格還沒排到大獎，
    // 就先排大獎的金格（與會員站同步套用的修正）。
    if (
      prizes.length > FORTUNE_PRIZE_TILE_INDICES.length &&
      slot === lastReachableSlot &&
      remaining[rarest] > 0 &&
      !placedReachable.has(rarest)
    ) {
      candidates = [rarest];
    }
    const pool = candidates.filter((index) => index !== previous);
    const chooseFrom = pool.length ? pool : candidates;
    // 剩格越多越先排（同獎品分散），同分挑權重高、池順序前者。
    chooseFrom.sort(
      (a, b) =>
        remaining[b] - remaining[a] ||
        effectiveWeight(prizes[b]) - effectiveWeight(prizes[a]) ||
        a - b,
    );
    const chosen = chooseFrom[0] ?? 0;
    assignment.set(slot, chosen);
    remaining[chosen] -= 1;
    if (reachable.has(slot)) placedReachable.add(chosen);
    previous = chosen;
  }

  // 金色大獎格：最稀有獎品在可達範圍的那一格（單獎品時挑第一個可達格）。
  let goldSlot = -1;
  for (const slot of FORTUNE_PRIZE_TILE_INDICES) {
    if (reachable.has(slot) && assignment.get(slot) === rarest) {
      goldSlot = slot;
      break;
    }
  }
  if (goldSlot < 0) {
    for (const slot of FORTUNE_PRIZE_TILE_INDICES) {
      if (assignment.get(slot) === rarest) {
        goldSlot = slot;
        break;
      }
    }
  }

  return Array.from({ length: FORTUNE_BOARD_TILE_COUNT }, (_, index) => {
    const special = FORTUNE_SPECIAL_TILES[index];
    if (special) {
      return {
        index,
        kind: special.kind,
        prizeIndex: null,
        label: special.label,
        isGrandPrize: false,
      };
    }
    const prizeIndex = assignment.get(index) ?? 0;
    return {
      index,
      kind: "prize" as const,
      prizeIndex,
      label: fortunePrizeShortLabel(prizes[prizeIndex].name),
      isGrandPrize: index === goldSlot,
    };
  });
}

/** 步數拆成兩顆骰子（2–12 步）；超出範圍回傳 null。 */
export function fortuneDiceForSteps(steps: number): [number, number] | null {
  if (!Number.isInteger(steps) || steps < 2 || steps > 12) return null;
  const first = Math.min(6, Math.max(1, Math.round(steps / 2)));
  return [first, steps - first];
}

export type FortuneTarget = {
  /** 棋子停的格子（從起點走 steps 步）。 */
  tileIndex: number;
  steps: number;
  dice: [number, number];
  /** true＝停機會／命運格翻牌揭曉（獎品格不在 2–12 步可達範圍）。 */
  viaSpecial: boolean;
};

/**
 * 已抽中某種獎品時，棋子要停哪一格：優先停在該獎品 2–12 步內的一格；
 * 沒有可達格（獎品格都在 13 步以後／第 1 格／沒上棋盤）就停機會（5）
 * 或命運（10）格翻牌。random（0–1）只決定挑哪一格，不影響抽獎結果。
 */
export function fortuneTargetForPrize(
  tiles: FortuneTile[],
  prizeIndex: number,
  random = 0,
): FortuneTarget {
  const pickFrom = <T,>(items: T[]): T => {
    const ratio = Math.min(Math.max(random, 0), 0.999999999);
    return items[Math.floor(ratio * items.length)];
  };
  const direct = tiles.filter(
    (tile) =>
      tile.prizeIndex === prizeIndex &&
      tile.index >= FORTUNE_REACHABLE_MIN &&
      tile.index <= FORTUNE_REACHABLE_MAX,
  );
  const tileIndex = direct.length ? pickFrom(direct).index : pickFrom([5, 10]);
  return {
    tileIndex,
    steps: tileIndex,
    dice: fortuneDiceForSteps(tileIndex) ?? [1, 1],
    viaSpecial: direct.length === 0,
  };
}

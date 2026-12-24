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

/**
 * 好運環遊特殊格（Jun 核准 v11 demo 的後台／會員站共用規格）。
 *
 * 設定存每個活動自己的 appearance.gameStyle.fortuneSpecials（jsonb，
 * 不用新 SQL），會員站鏡像本檔的型別、預設值、normalize 與 journey
 * planner，兩邊必須逐欄一致。預設 enabled=false：既有活動不會因為
 * 部署就突然出現特殊格，店家在活動頁面設計逐活動開啟。
 *
 * 重要原則（獎品池／資格不變）：
 * - 獎品永遠先由伺服器依獎品池權重＋庫存抽好，棋子 journey 只是把
 *   已決定的結果演給客人看，最後停的格子（finalTileIndex）一定是
 *   抽中獎品的格子，或機會／命運／好運角落翻牌揭曉。
 * - 特殊格在 journey 中途觸發：前進／搭飛機／後退移動後再檢查新
 *   落點，可連鎖，連鎖上限 chainLimit（預設 6，同 v11 demo）。
 * - 獎勵 x2：停到（或連鎖到）x2 格時 multiplier=2，伺服器發兩份
 *   同一張抽中票券（同一個資格、兩筆 wallet entry）。庫存只剩
 *   1 張或儲值活動（top_up_amount 有值）時伺服器必須 allowDouble
 *   =false，planner 不會選會觸發 x2 的路徑，不會演了 x2 卻只發一份，
 *   也不會把儲值本金變兩倍。
 * - 終點大獎：不是固定格號，就是棋盤上最稀有獎品的金色大獎格；
 *   只有抽中大獎獎品、最後停在金格時才觸發橫幅，獎品仍是獎品池
 *   的大獎，不另外發明一張「終點大獎券」。
 * - 位置跨抽保留：journey.fromIndex 是這次出發格、finalTileIndex
 *   是下次出發格。會員站由伺服器從該會員在該活動最新一筆帶
 *   fortune tag 的 wallet entry 讀 finalTileIndex（見下方 tag
 *   helpers），不信任客人端傳來的 fromIndex 決定 x2，避免改位置
 *   洗 x2 機率；後台代抽由店員畫面傳 fromIndex（店員已登入）。
 */

export type FortuneSpecialType = "forward" | "plane" | "double" | "back" | "grand";

export type FortuneSpecialTileConfig = {
  type: Exclude<FortuneSpecialType, "grand">;
  enabled: boolean;
  /** 格號 1–19，不可放在四個角落（0 起點／5 機會／10 命運／15 好運）。 */
  index: number;
  /** forward／plane／back 移動步數 1–12；double 固定 0。 */
  steps: number;
  label: string;
  banner: string;
};

export type FortuneSpecialsConfig = {
  enabled: boolean;
  /** 連鎖上限 1–6（v11 demo 為 6）。 */
  chainLimit: number;
  tiles: FortuneSpecialTileConfig[];
  grand: { enabled: boolean; label: string; banner: string };
};

export const FORTUNE_SPECIAL_PRESENTATION: Record<
  FortuneSpecialType,
  { emoji: string; defaultLabel: string; defaultBanner: string }
> = {
  forward: { emoji: "➡️", defaultLabel: "前進3格", defaultBanner: "➡️ 前進 3 格！" },
  plane: { emoji: "✈️", defaultLabel: "搭飛機", defaultBanner: "✈️ 搭飛機往前 6 格！" },
  double: { emoji: "🎁", defaultLabel: "獎勵x2", defaultBanner: "🎁 獎勵 x2！" },
  back: { emoji: "⬅️", defaultLabel: "後退3格", defaultBanner: "⬅️ 後退 3 格！" },
  grand: { emoji: "👑", defaultLabel: "終點大獎", defaultBanner: "👑 終點大獎！" },
};

/**
 * 預設特殊格（20 格棋盤版，位置避開通常在第 12 格的金色大獎格）：
 * 前進第 3 格 +3 → 搭飛機第 6 格 +6 → 終點大獎金格（通常第 12 格）
 * 形成 v11 demo 的連鎖；獎勵 x2 在第 9 格；後退第 18 格 -3 到好運
 * 角落翻牌。enabled 預設 false，逐活動開啟。
 */
export const DEFAULT_FORTUNE_SPECIALS: FortuneSpecialsConfig = {
  enabled: false,
  chainLimit: 6,
  tiles: [
    { type: "forward", enabled: true, index: 3, steps: 3, label: "前進3格", banner: "➡️ 前進 3 格！" },
    { type: "plane", enabled: true, index: 6, steps: 6, label: "搭飛機", banner: "✈️ 搭飛機往前 6 格！" },
    { type: "double", enabled: true, index: 9, steps: 0, label: "獎勵x2", banner: "🎁 獎勵 x2！" },
    { type: "back", enabled: true, index: 18, steps: 3, label: "後退3格", banner: "⬅️ 後退 3 格！" },
  ],
  grand: { enabled: true, label: "終點大獎", banner: "👑 終點大獎！" },
};

const FORTUNE_CORNER_INDICES = new Set([0, 5, 10, 15]);

function fortuneSpecialText(value: unknown, fallback: string, max: number): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : fallback;
}

/** 把資料庫／前端傳來的 fortuneSpecials 補齊；無效格號退回預設、重複格號只留第一個啟用的。 */
export function normalizeFortuneSpecials(value: unknown): FortuneSpecialsConfig {
  const fallback = DEFAULT_FORTUNE_SPECIALS;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...fallback, tiles: fallback.tiles.map((tile) => ({ ...tile })), grand: { ...fallback.grand } };
  }
  const row = value as Record<string, unknown>;
  const rawTiles = Array.isArray(row.tiles) ? row.tiles : [];
  const tiles = fallback.tiles.map((def) => {
    const raw = rawTiles.find(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item) &&
        (item as Record<string, unknown>).type === def.type,
    );
    if (!raw) return { ...def };
    const index =
      typeof raw.index === "number" && Number.isInteger(raw.index) &&
      raw.index >= 1 && raw.index < FORTUNE_BOARD_TILE_COUNT &&
      !FORTUNE_CORNER_INDICES.has(raw.index)
        ? raw.index
        : def.index;
    const steps =
      def.type === "double"
        ? 0
        : typeof raw.steps === "number" && Number.isFinite(raw.steps)
          ? Math.min(12, Math.max(1, Math.round(raw.steps)))
          : def.steps;
    return {
      type: def.type,
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : def.enabled,
      index,
      steps,
      label: fortuneSpecialText(raw.label, def.label, 12),
      banner: fortuneSpecialText(raw.banner, def.banner, 30),
    };
  });
  const seenIndices = new Set<number>();
  for (const tile of tiles) {
    if (!tile.enabled) continue;
    if (seenIndices.has(tile.index)) tile.enabled = false;
    else seenIndices.add(tile.index);
  }
  const grandRaw =
    row.grand && typeof row.grand === "object" && !Array.isArray(row.grand)
      ? (row.grand as Record<string, unknown>)
      : {};
  return {
    enabled: row.enabled === true,
    chainLimit:
      typeof row.chainLimit === "number" && Number.isFinite(row.chainLimit)
        ? Math.min(6, Math.max(1, Math.round(row.chainLimit)))
        : fallback.chainLimit,
    tiles,
    grand: {
      enabled: typeof grandRaw.enabled === "boolean" ? grandRaw.enabled : fallback.grand.enabled,
      label: fortuneSpecialText(grandRaw.label, fallback.grand.label, 12),
      banner: fortuneSpecialText(grandRaw.banner, fallback.grand.banner, 30),
    },
  };
}

/** 儲存前驗證；fortuneSpecials 缺漏（舊資料）通過，回傳短錯誤訊息或 null。 */
export function validateFortuneSpecials(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return "好運環遊特殊格設定格式錯誤";
  const row = value as Record<string, unknown>;
  if (row.enabled != null && typeof row.enabled !== "boolean") return "特殊格開關格式錯誤";
  if (
    row.chainLimit != null &&
    (typeof row.chainLimit !== "number" || !Number.isInteger(row.chainLimit) ||
      row.chainLimit < 1 || row.chainLimit > 6)
  )
    return "特殊格連鎖上限請填 1 到 6 的整數";
  if (row.tiles != null) {
    if (!Array.isArray(row.tiles) || row.tiles.length > 4) return "特殊格設定格式錯誤";
    const seenTypes = new Set<string>();
    const seenIndices = new Set<number>();
    for (const item of row.tiles) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return "特殊格設定格式錯誤";
      const tile = item as Record<string, unknown>;
      if (!["forward", "plane", "double", "back"].includes(String(tile.type)))
        return "特殊格種類錯誤";
      if (seenTypes.has(String(tile.type))) return "特殊格種類不能重複";
      seenTypes.add(String(tile.type));
      if (tile.enabled != null && typeof tile.enabled !== "boolean") return "特殊格開關格式錯誤";
      if (
        typeof tile.index !== "number" || !Number.isInteger(tile.index) ||
        tile.index < 1 || tile.index >= FORTUNE_BOARD_TILE_COUNT ||
        FORTUNE_CORNER_INDICES.has(tile.index)
      )
        return "特殊格格號請填 1 到 19，且不能放在起點／機會／命運／好運角落（0、5、10、15）";
      if (tile.enabled !== false) {
        if (seenIndices.has(tile.index)) return "兩個特殊格不能放在同一格，請改格號";
        seenIndices.add(tile.index);
      }
      if (tile.type === "double") {
        if (tile.steps != null && tile.steps !== 0) return "獎勵x2 格不用填步數";
      } else if (
        typeof tile.steps !== "number" || !Number.isInteger(tile.steps) ||
        tile.steps < 1 || tile.steps > 12
      )
        return "特殊格步數請填 1 到 12 的整數";
      if (typeof tile.label !== "string" || !tile.label.trim() || tile.label.length > 12)
        return "特殊格標籤請填 1 到 12 字";
      if (typeof tile.banner !== "string" || !tile.banner.trim() || tile.banner.length > 30)
        return "特殊格橫幅文字請填 1 到 30 字";
    }
  }
  if (row.grand != null) {
    if (typeof row.grand !== "object" || Array.isArray(row.grand)) return "終點大獎設定格式錯誤";
    const grand = row.grand as Record<string, unknown>;
    if (grand.enabled != null && typeof grand.enabled !== "boolean") return "終點大獎開關格式錯誤";
    if (typeof grand.label !== "string" || !grand.label.trim() || grand.label.length > 12)
      return "終點大獎標籤請填 1 到 12 字";
    if (typeof grand.banner !== "string" || !grand.banner.trim() || grand.banner.length > 30)
      return "終點大獎橫幅文字請填 1 到 30 字";
  }
  return null;
}

export type FortuneJourneySegment = {
  kind: "dice" | "move" | "banner" | "continue" | "force";
  fromIndex: number;
  toIndex: number;
  /** 絕對步數；banner 段為 0。 */
  steps: number;
  direction: 1 | -1;
  /** kind=dice 時的兩顆骰子點數，總和等於 steps。 */
  dice: [number, number] | null;
  specialType: FortuneSpecialType | null;
  label: string | null;
  banner: string | null;
};

export type FortuneJourneyEvent = {
  type: FortuneSpecialType;
  tileIndex: number;
  label: string;
  banner: string;
};

export type FortuneJourney = {
  fromIndex: number;
  finalTileIndex: number;
  /** 抽中獎品在獎品池的順序；試玩強制踩格停翻牌角落時為 null，由試玩端自選示意獎品。 */
  prizeIndex: number | null;
  multiplier: 1 | 2;
  isGrand: boolean;
  /** true＝最後停機會／命運／好運角落翻牌揭曉。 */
  viaFlip: boolean;
  chainCount: number;
  segments: FortuneJourneySegment[];
  events: FortuneJourneyEvent[];
};

function wrapTile(index: number): number {
  return ((Math.floor(index) % FORTUNE_BOARD_TILE_COUNT) + FORTUNE_BOARD_TILE_COUNT) %
    FORTUNE_BOARD_TILE_COUNT;
}

function resolveFortuneJourney(input: {
  tiles: FortuneTile[];
  specials: FortuneSpecialsConfig;
  prizeIndex: number | null;
  allowDouble: boolean;
  fromIndex: number;
  firstSegment: FortuneJourneySegment;
}): FortuneJourney | null {
  const { tiles, specials, allowDouble } = input;
  const segments: FortuneJourneySegment[] = [input.firstSegment];
  const events: FortuneJourneyEvent[] = [];
  let current = input.firstSegment.toIndex;
  let prizeIndex = input.prizeIndex;
  let multiplier: 1 | 2 = 1;
  let chainCount = 0;
  let firstLanding = true;

  const finish = (finalTileIndex: number, viaFlip: boolean, isGrand: boolean): FortuneJourney => ({
    fromIndex: input.fromIndex,
    finalTileIndex,
    prizeIndex,
    multiplier,
    isGrand,
    viaFlip,
    chainCount,
    segments,
    events,
  });

  // 特殊格移動後停在非抽中獎品格：精靈繼續往前走到抽中獎品格
  // （獎品不在棋盤上時走到最近的翻牌角落），經過的格子不觸發。
  const continueToFinal = (): FortuneJourney => {
    for (let distance = 1; distance < FORTUNE_BOARD_TILE_COUNT; distance += 1) {
      const index = wrapTile(current + distance);
      if (prizeIndex != null && tiles[index]?.prizeIndex === prizeIndex) {
        segments.push({
          kind: "continue", fromIndex: current, toIndex: index, steps: distance,
          direction: 1, dice: null, specialType: null, label: null, banner: null,
        });
        const isGrand = tiles[index].isGrandPrize && specials.grand.enabled && specials.enabled;
        if (isGrand && chainCount < specials.chainLimit) {
          chainCount += 1;
          events.push({ type: "grand", tileIndex: index, label: specials.grand.label, banner: specials.grand.banner });
          segments.push({
            kind: "banner", fromIndex: index, toIndex: index, steps: 0, direction: 1,
            dice: null, specialType: "grand", label: specials.grand.label, banner: specials.grand.banner,
          });
        }
        return finish(index, false, isGrand);
      }
    }
    for (let distance = 1; distance < FORTUNE_BOARD_TILE_COUNT; distance += 1) {
      const index = wrapTile(current + distance);
      if (tiles[index]?.kind === "chance" || tiles[index]?.kind === "fate" || tiles[index]?.kind === "luck") {
        segments.push({
          kind: "continue", fromIndex: current, toIndex: index, steps: distance,
          direction: 1, dice: null, specialType: null, label: null, banner: null,
        });
        return finish(index, true, false);
      }
    }
    return finish(current, true, false);
  };

  for (let guard = 0; guard < 30; guard += 1) {
    const tile = tiles[current];
    if (!tile) return null;

    // 終點大獎金格：只有抽中大獎獎品才成立，否則這條路徑不選
    // （不會演停在大獎格卻拿到別的獎品）。
    if (specials.enabled && specials.grand.enabled && tile.isGrandPrize) {
      if (prizeIndex != null && tile.prizeIndex !== prizeIndex) return null;
      prizeIndex = tile.prizeIndex;
      if (chainCount < specials.chainLimit) {
        chainCount += 1;
        events.push({ type: "grand", tileIndex: current, label: specials.grand.label, banner: specials.grand.banner });
        segments.push({
          kind: "banner", fromIndex: current, toIndex: current, steps: 0, direction: 1,
          dice: null, specialType: "grand", label: specials.grand.label, banner: specials.grand.banner,
        });
      }
      return finish(current, false, true);
    }

    const special = specials.enabled
      ? specials.tiles.find((item) => item.enabled && item.index === current)
      : undefined;
    if (special && chainCount < specials.chainLimit) {
      if (special.type === "double") {
        // 不能發兩份時整條路徑不選，避免演 x2 卻只發一份。
        if (!allowDouble && prizeIndex != null) return null;
        chainCount += 1;
        multiplier = 2;
        events.push({ type: "double", tileIndex: current, label: special.label, banner: special.banner });
        segments.push({
          kind: "banner", fromIndex: current, toIndex: current, steps: 0, direction: 1,
          dice: null, specialType: "double", label: special.label, banner: special.banner,
        });
        if (prizeIndex == null) {
          prizeIndex = tile.prizeIndex;
          return finish(current, false, false);
        }
        if (tile.prizeIndex === prizeIndex) return finish(current, false, false);
        return continueToFinal();
      }
      const direction: 1 | -1 = special.type === "back" ? -1 : 1;
      const toIndex = wrapTile(current + direction * special.steps);
      chainCount += 1;
      events.push({ type: special.type, tileIndex: current, label: special.label, banner: special.banner });
      segments.push({
        kind: "move", fromIndex: current, toIndex, steps: special.steps, direction,
        dice: null, specialType: special.type, label: special.label, banner: special.banner,
      });
      current = toIndex;
      firstLanding = false;
      continue;
    }

    if (tile.kind === "chance" || tile.kind === "fate" || tile.kind === "luck") {
      return finish(current, true, false);
    }
    if (prizeIndex == null) {
      // 試玩強制踩格：停在哪格就是哪格的獎品（v11 demo 語意）。
      prizeIndex = tile.prizeIndex;
      return finish(current, false, false);
    }
    if (tile.prizeIndex === prizeIndex) return finish(current, false, false);
    // 骰子第一落點必須是抽中獎品格／特殊格／翻牌角落；普通非抽中
    // 格不選這條路徑。特殊格移動後的落點才用 continue 走到獎品格。
    if (firstLanding) return null;
    return continueToFinal();
  }
  return null;
}

/**
 * 已抽中獎品時規劃整段 journey：從 fromIndex 擲兩顆骰子走 2–12 步，
 * 第一落點候選依兩顆骰子點數機率加權（點數越接近 7 越常出現），
 * 落點觸發特殊格就連鎖，最後一定停在抽中獎品格或翻牌角落。
 * 有直接停獎品格的候選時不選翻牌候選（與既有 fortuneTargetForPrize
 * 相同原則）。random 注入方便測試（0 到 1，不含 1）。
 * allowDouble=false 時不會選觸發獎勵 x2 的路徑（庫存只剩 1 張、
 * 儲值活動、或特殊格未開啟時伺服器必須傳 false）。
 */
/**
 * 獎勵 x2 路徑的候選權重校準：journey 候選只挑「停獎品格／特殊格／
 * 翻牌」的落點，若照骰子機率原樣加權，x2 會被放大到約兩成抽獎
 * 多發一份票（demo 約 5%）。x2 是真的多發票，所以觸發 x2 的候選
 * 權重乘 0.3，預設設定下約 6–8% 抽獎發兩份；其他特殊格不花成本，
 * 維持原權重常出現。店家可在編輯器看到估算觸發率，也可停用 x2 格。
 */
export const FORTUNE_DOUBLE_JOURNEY_WEIGHT = 0.3;

function fortuneJourneyCandidates(input: {
  tiles: FortuneTile[];
  prizeIndex: number;
  fromIndex: number;
  specials: FortuneSpecialsConfig;
  allowDouble: boolean;
}): { journey: FortuneJourney; weight: number }[] {
  const fromIndex = wrapTile(input.fromIndex);
  const candidates: { journey: FortuneJourney; weight: number }[] = [];
  for (let steps = FORTUNE_REACHABLE_MIN; steps <= FORTUNE_REACHABLE_MAX; steps += 1) {
    const toIndex = wrapTile(fromIndex + steps);
    const journey = resolveFortuneJourney({
      tiles: input.tiles,
      specials: input.specials,
      prizeIndex: input.prizeIndex,
      allowDouble: input.allowDouble && input.specials.enabled,
      fromIndex,
      firstSegment: {
        kind: "dice", fromIndex, toIndex, steps, direction: 1,
        dice: fortuneDiceForSteps(steps) ?? [1, 1],
        specialType: null, label: null, banner: null,
      },
    });
    if (journey) {
      const diceWeight = 6 - Math.abs(steps - 7);
      candidates.push({
        journey,
        weight: journey.multiplier === 2 ? diceWeight * FORTUNE_DOUBLE_JOURNEY_WEIGHT : diceWeight,
      });
    }
  }
  const direct = candidates.filter((candidate) => !candidate.journey.viaFlip);
  return direct.length ? direct : candidates;
}

/**
 * 估算特殊格觸發率（編輯器顯示用）：假設出發格平均分布、獎品依
 * 權重抽、x2 允許觸發。回傳 0–1 的 doubleRate（發兩份比例）與
 * anySpecialRate（任一特殊格觸發比例）。實際比例依客人停留位置
 * 與庫存略有不同，僅供店家評估成本。
 */
export function estimateFortuneSpecialRates(input: {
  tiles: FortuneTile[];
  prizes: FortunePrizeInput[];
  specials: FortuneSpecialsConfig;
}): { doubleRate: number; anySpecialRate: number } {
  if (!input.specials.enabled || !input.prizes.length) return { doubleRate: 0, anySpecialRate: 0 };
  let total = 0;
  let doubleTotal = 0;
  let specialTotal = 0;
  input.prizes.forEach((prize, prizeIndex) => {
    const prizeWeight = effectiveWeight(prize);
    for (let fromIndex = 0; fromIndex < FORTUNE_BOARD_TILE_COUNT; fromIndex += 1) {
      const candidates = fortuneJourneyCandidates({
        tiles: input.tiles, prizeIndex, fromIndex, specials: input.specials, allowDouble: true,
      });
      const candidateTotal = candidates.reduce((sum, candidate) => sum + candidate.weight, 0);
      if (!candidateTotal) continue;
      for (const candidate of candidates) {
        const share = (prizeWeight / FORTUNE_BOARD_TILE_COUNT) * (candidate.weight / candidateTotal);
        total += share;
        if (candidate.journey.multiplier === 2) doubleTotal += share;
        if (candidate.journey.events.length) specialTotal += share;
      }
    }
  });
  if (!total) return { doubleRate: 0, anySpecialRate: 0 };
  return { doubleRate: doubleTotal / total, anySpecialRate: specialTotal / total };
}

export function planFortuneJourney(input: {
  tiles: FortuneTile[];
  prizeIndex: number;
  fromIndex: number;
  specials: FortuneSpecialsConfig;
  random?: number;
  allowDouble: boolean;
}): FortuneJourney {
  const fromIndex = wrapTile(input.fromIndex);
  const pool = fortuneJourneyCandidates({
    tiles: input.tiles,
    prizeIndex: input.prizeIndex,
    fromIndex,
    specials: input.specials,
    allowDouble: input.allowDouble,
  });
  if (pool.length) {
    const total = pool.reduce((sum, candidate) => sum + candidate.weight, 0);
    let cursor = Math.min(Math.max(input.random ?? Math.random(), 0), 0.999999999) * total;
    for (const candidate of pool) {
      cursor -= candidate.weight;
      if (cursor < 0) return candidate.journey;
    }
    return pool[pool.length - 1].journey;
  }
  // 理論上翻牌角落每 5 格一個、2–12 步一定有候選；走到這裡代表
  // 設定異常，退回停機會格翻牌，不擋發票。
  const steps = (5 - fromIndex + FORTUNE_BOARD_TILE_COUNT) % FORTUNE_BOARD_TILE_COUNT || 20;
  const diceSteps = Math.min(FORTUNE_REACHABLE_MAX, Math.max(FORTUNE_REACHABLE_MIN, steps));
  return {
    fromIndex,
    finalTileIndex: 5,
    prizeIndex: input.prizeIndex,
    multiplier: 1,
    isGrand: false,
    viaFlip: true,
    chainCount: 0,
    segments: [{
      kind: "dice", fromIndex, toIndex: 5, steps: diceSteps, direction: 1,
      dice: fortuneDiceForSteps(diceSteps) ?? [1, 1],
      specialType: null, label: null, banner: null,
    }],
    events: [],
  };
}

/**
 * 後台預覽試玩「直接踩到特殊格」：從特殊格前一格跳上特殊格，
 * 之後照連鎖規則走，停在哪格就是哪格獎品（停翻牌角落時
 * prizeIndex=null，試玩端自選示意獎品）。不打 API、不發票。
 * 特殊格未開啟或該格已停用時回傳 null。
 */
export function planFortuneForceJourney(input: {
  tiles: FortuneTile[];
  specials: FortuneSpecialsConfig;
  type: FortuneSpecialType;
}): FortuneJourney | null {
  const { tiles, specials, type } = input;
  if (!specials.enabled) return null;
  let landing: number;
  if (type === "grand") {
    if (!specials.grand.enabled) return null;
    landing = tiles.findIndex((tile) => tile.isGrandPrize);
    if (landing < 0) return null;
  } else {
    const tile = specials.tiles.find((item) => item.type === type && item.enabled);
    if (!tile) return null;
    landing = tile.index;
  }
  const fromIndex = wrapTile(landing - 1);
  return resolveFortuneJourney({
    tiles,
    specials,
    prizeIndex: null,
    allowDouble: true,
    fromIndex,
    firstSegment: {
      kind: "force", fromIndex, toIndex: landing, steps: 1, direction: 1,
      dice: null, specialType: null, label: null, banner: null,
    },
  });
}

/**
 * wallet entry 的 issued_by 標記（不用新 SQL 就能跨抽保留位置＋
 * x2 冪等回復）：`<actor>|fortune-board:v1:from=<n>:pos=<n>:x=<1|2>`
 * 會員站再加 `:q=<qualificationId>`，兩份 x2 票券帶同一個 tag，
 * 重播／回復時用 q 查回兩筆；下次抽獎用最新一筆 tag 的 pos 當
 * fromIndex。actor 後台是店員帳號、會員站固定 "member-draw"。
 */
export function fortuneIssuedBy(
  actor: string,
  journey: Pick<FortuneJourney, "fromIndex" | "finalTileIndex" | "multiplier">,
  qualificationId?: string | null,
): string {
  const tag = `fortune-board:v1:from=${journey.fromIndex}:pos=${journey.finalTileIndex}:x=${journey.multiplier}`;
  return `${actor}|${tag}${qualificationId ? `:q=${qualificationId}` : ""}`;
}

export function parseFortuneIssuedBy(value: unknown): {
  fromIndex: number;
  finalTileIndex: number;
  multiplier: 1 | 2;
  qualificationId: string | null;
} | null {
  if (typeof value !== "string") return null;
  const match = value.match(
    /fortune-board:v1:from=(\d{1,2}):pos=(\d{1,2}):x=([12])(?::q=([0-9a-fA-F-]{36}))?/,
  );
  if (!match) return null;
  const fromIndex = Number(match[1]);
  const finalTileIndex = Number(match[2]);
  if (fromIndex >= FORTUNE_BOARD_TILE_COUNT || finalTileIndex >= FORTUNE_BOARD_TILE_COUNT) return null;
  return {
    fromIndex,
    finalTileIndex,
    multiplier: match[3] === "2" ? 2 : 1,
    qualificationId: match[4] ?? null,
  };
}

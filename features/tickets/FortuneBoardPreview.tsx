"use client";

/**
 * 療癒森林「好運環遊（大富翁）」棋盤（後台預覽／試玩／店家代抽演出共用）。
 *
 * 外觀採 Jun 核准的 v10 棋盤（lucky-tour-interactive-v10.html）：
 * 木框棋盤、色帶＋圖示的獎品格、四角底圖、森林背景中心、兩顆骰子圖、
 * 森林精靈棋子逐格跳、粉紅擲骰按鈕、落地中獎卡。美術圖以 data URI
 * 常數嵌入（fortune-board-assets.ts），不另外上傳圖片檔。
 *
 * - trial=true（預設）：按鈕是試玩，依獎品池權重模擬擲骰，格子顯示
 *   獎品池的真實獎品名稱；明確標示不會真的抽獎、不發票、不扣資格，
 *   不打任何 API。連續試玩從上次停留的格子繼續往前走（不回起點），
 *   位置只存在元件 state，重新整理／切換活動（父層以 activityId 當
 *   key 重新掛載）／獎品池被編輯時才回起點。按擲骰子立刻開始骰子
 *   動畫（規劃 journey 延後到動畫畫面出現後才算，不讓按鈕先卡住）；
 *   落地結果卡不會自動消失，按「確認」關掉後才能再擲下一次。
 * - trial=false：不顯示試玩按鈕；父層把伺服器已決定的結果
 *   （resultPrizeIndex + resultNonce 遞增）傳進來，這裡只負責把
 *   骰子、精靈走到對應獎品格（或機會／命運翻牌）演給客人看，
 *   動畫結束呼叫 onAnimationDone。結果永遠由伺服器決定，動畫不改結果。
 *
 * 棋盤邏輯不變：正方形 20 格外圈（四角 17%、邊格 16.5%×17%），
 * 獎品分配／目標格／骰子點數都走 lib/tickets/fortune-board，
 * 字級用 cqw 跟棋盤寬度縮放，360px 與 320px 手機寬都不溢出。
 * prefers-reduced-motion 時直接顯示結果。
 *
 * 特殊格（v11）：specials.enabled 時棋盤顯示前進／搭飛機／獎勵x2／
 * 後退／終點大獎格，試玩多一排「直接踩到」按鈕；journey 由
 * lib/tickets/fortune-board 的 planner 規劃（連鎖上限、橫幅、位置
 * 跨抽保留）。總移動＝骰子＋特殊格效果，精確停在抽中獎品格或
 * 機會／命運／好運角落翻牌，不會多跳幾格硬湊獎品格。店家代抽由
 * 伺服器回傳 resultJourney，這裡照 segments 演出，不自己決定
 * multiplier。
 */

/* eslint-disable @next/next/no-img-element -- v10 美術圖是 data URI 常數，不走 next/image 最佳化 */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  assignFortuneTiles,
  DEFAULT_FORTUNE_SPECIALS,
  FORTUNE_BOARD_TILE_COUNT,
  normalizeFortuneSpecials,
  planFortuneForceJourney,
  planFortuneJourney,
  type FortuneJourney,
  type FortunePrizeInput,
  type FortuneSpecialsConfig,
  type FortuneSpecialType,
} from "@/lib/tickets/fortune-board";
import {
  FORTUNE_BOARD_BACKGROUND,
  FORTUNE_BOARD_CORNER_IMAGES,
  FORTUNE_BOARD_DICE_FACES,
  FORTUNE_BOARD_ICONS,
  FORTUNE_BOARD_SPIRIT,
  FORTUNE_BOARD_START_ARROW,
  FORTUNE_SPECIAL_TILE_IMAGES,
  type FortuneBoardIconName,
} from "./fortune-board-assets";

/** 特殊格圖示：Jun 的圖（前進／飛機／後退／終點大獎）；獎勵x2 沿用既有 gift 圖。 */
const SPECIAL_TILE_IMAGES: Record<FortuneSpecialType, string> = {
  forward: FORTUNE_SPECIAL_TILE_IMAGES.forward,
  plane: FORTUNE_SPECIAL_TILE_IMAGES.plane,
  double: FORTUNE_BOARD_ICONS.gift,
  back: FORTUNE_SPECIAL_TILE_IMAGES.back,
  grand: FORTUNE_SPECIAL_TILE_IMAGES.grand,
};

export type FortuneBoardPrize = FortunePrizeInput;

const SAMPLE_PRIZES: FortuneBoardPrize[] = [
  { name: "好禮 8折券", weight: 40 },
  { name: "好禮 75折券", weight: 30 },
  { name: "好禮 7折券", weight: 20 },
  { name: "好禮 6折券", weight: 10 },
];

/** v10 色帶顏色（依格子順序輪替）。 */
const BAND_COLORS = ["#f6c453", "#8fce6e", "#f28b82", "#ffd94d", "#f7a8b8", "#a8c8ec", "#b39ddb"];

/** v10 一般格圖示（依格子順序輪替）。 */
const TILE_ICONS: FortuneBoardIconName[] = ["gift", "clover", "question", "star", "sakura", "rainbow"];

/** 角落特殊格底圖（起點用箭頭，不用底圖）。 */
const CORNER_IMAGES: Record<string, string> = {
  chance: FORTUNE_BOARD_CORNER_IMAGES.fountain,
  fate: FORTUNE_BOARD_CORNER_IMAGES.forest,
  luck: FORTUNE_BOARD_CORNER_IMAGES.tent,
};

type TileRect = { left: number; top: number; width: number; height: number };

/**
 * 20 格在棋盤上的位置（百分比，v10 比例：角落 17%×17%，
 * 邊格沿邊 16.5%、深度 17%）。0 起點右下 → 沿底邊往左 →
 * 5 機會左下 → 沿左邊往上 → 10 命運左上 → 沿頂邊往右 →
 * 15 好運右上 → 沿右邊往下回起點，與 fortune-board 邏輯一致。
 */
function tileRect(index: number): TileRect {
  const corner = 17;
  const edge = (100 - corner * 2) / 4; // 16.5
  const far = 100 - corner; // 83
  if (index === 0) return { left: far, top: far, width: corner, height: corner };
  if (index < 5) return { left: far - index * edge, top: far, width: edge, height: corner };
  if (index === 5) return { left: 0, top: far, width: corner, height: corner };
  if (index < 10) return { left: 0, top: far - (index - 5) * edge, width: corner, height: edge };
  if (index === 10) return { left: 0, top: 0, width: corner, height: corner };
  if (index < 15) return { left: corner + (index - 11) * edge, top: 0, width: edge, height: corner };
  if (index === 15) return { left: far, top: 0, width: corner, height: corner };
  return { left: far, top: corner + (index - 16) * edge, width: corner, height: edge };
}

function DiceImage({
  value,
  rolling,
  onClick,
}: {
  value: number;
  rolling: boolean;
  onClick?: () => void;
}) {
  return (
    <img
      src={FORTUNE_BOARD_DICE_FACES[Math.min(6, Math.max(1, value)) - 1]}
      alt={`骰子 ${value} 點`}
      onClick={onClick}
      className={rolling ? "fb-dice-tumble" : undefined}
      style={{
        width: "14cqw",
        height: "14cqw",
        objectFit: "contain",
        filter: "drop-shadow(0 8px 10px rgba(60,50,20,.35))",
        cursor: onClick ? "pointer" : undefined,
      }}
    />
  );
}

export function FortuneBoardPreview({
  prizes,
  buttonText = "擲骰子",
  trial = true,
  specials: specialsInput,
  resultPrizeIndex = null,
  resultJourney = null,
  resultNonce = 0,
  onAnimationDone,
  onPositionChange,
  idleStatus,
}: {
  prizes: FortuneBoardPrize[];
  buttonText?: string;
  trial?: boolean;
  /** 特殊格設定（appearance.gameStyle.fortuneSpecials）；沒傳＝預設關閉。 */
  specials?: FortuneSpecialsConfig | null;
  resultPrizeIndex?: number | null;
  /** 伺服器規劃好的 journey（含 multiplier）；有傳就照 segments 演出。 */
  resultJourney?: FortuneJourney | null;
  resultNonce?: number;
  onAnimationDone?: () => void;
  /** 精靈停留格改變時通知父層（代抽下一次 fromIndex、位置跨抽保留）。 */
  onPositionChange?: (tileIndex: number) => void;
  idleStatus?: string;
}) {
  const usingSample = prizes.length === 0;
  const pool = usingSample ? SAMPLE_PRIZES : prizes;
  const tiles = useMemo(() => assignFortuneTiles(pool), [pool]);
  const specials = useMemo(
    () => normalizeFortuneSpecials(specialsInput ?? DEFAULT_FORTUNE_SPECIALS),
    [specialsInput],
  );
  const defaultStatus = idleStatus ?? "森林精靈等你擲骰子 🌿";

  const [tokenIndex, setTokenIndex] = useState(0);
  const [dice, setDice] = useState<[number, number]>([6, 6]);
  const [phase, setPhase] = useState<"idle" | "rolling" | "hopping" | "landed">("idle");
  const [trail, setTrail] = useState<number[]>([]);
  const [landedIndex, setLandedIndex] = useState<number | null>(null);
  const [banner, setBanner] = useState<{ text: string; key: number } | null>(null);
  const [flying, setFlying] = useState(false);
  const [win, setWin] = useState<{
    title: string;
    prizeName: string;
    icon: FortuneBoardIconName;
    multiplier: 1 | 2;
  } | null>(null);
  const [confettiSeed, setConfettiSeed] = useState(0);
  const [status, setStatus] = useState(defaultStatus);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // 連續擲骰的出發點：上次停留的格子，不回起點（試玩與代抽都一樣）。
  const tokenIndexRef = useRef(0);
  useEffect(() => {
    tokenIndexRef.current = tokenIndex;
    onPositionChange?.(tokenIndex);
    // onPositionChange 只在位置改變時通知，不因父層重渲染重複呼叫。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenIndex]);
  const doneRef = useRef(onAnimationDone);
  doneRef.current = onAnimationDone;
  const animating = phase === "rolling" || phase === "hopping";
  // 落地後（含結果卡還沒跳出來、以及結果卡顯示中）都要先按確認，
  // 才能再擲下一次；棋盤下方的擲骰／特殊格按鈕在這段期間一併鎖住，
  // 不能繞過結果卡直接重擲。結果卡本身沒有自動消失的計時器。
  const awaitingConfirm = phase === "landed";
  const busy = animating || awaitingConfirm;

  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => clearTimers, []);

  const later = (fn: () => void, ms: number) => {
    timers.current.push(setTimeout(fn, ms));
  };

  // 獎品池被編輯（名稱／權重改變）時回到起點，避免舊的中獎卡／落地格殘留。
  const poolSignature = pool.map((prize) => `${prize.name}|${prize.weight ?? ""}`).join("\n");
  const lastPoolSignature = useRef(poolSignature);
  useEffect(() => {
    if (lastPoolSignature.current === poolSignature) return;
    lastPoolSignature.current = poolSignature;
    clearTimers();
    setPhase("idle");
    tokenIndexRef.current = 0;
    setTokenIndex(0);
    setTrail([]);
    setLandedIndex(null);
    setBanner(null);
    setWin(null);
    setStatus(defaultStatus);
    // defaultStatus 只在重置當下讀取，不因它改變而重置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poolSignature]);

  function weightedTrialPrizeIndex(): number {
    const weights = pool.map((prize) =>
      typeof prize.weight === "number" && prize.weight > 0 ? prize.weight : 0,
    );
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total > 0) {
      let cursor = Math.random() * total;
      const found = weights.findIndex((weight) => {
        cursor -= weight;
        return cursor < 0;
      });
      return found >= 0 ? found : pool.length - 1;
    }
    return Math.floor(Math.random() * pool.length);
  }

  function runJourney(journey: FortuneJourney, prizeName: string, statusPrefix: string) {
    clearTimers();
    const finalTile = tiles[journey.finalTileIndex];
    const multiplierSuffix = journey.multiplier > 1 ? ` x${journey.multiplier}（兩份）` : "";
    const finishStatus = journey.isGrand
      ? `${statusPrefix}👑 終點大獎！停在金色大獎格，抽中「${prizeName}」${multiplierSuffix}！`
      : journey.viaFlip
        ? `${statusPrefix}停在${finalTile?.label ?? ""}格，翻牌抽中「${prizeName}」${multiplierSuffix}！`
        : `${statusPrefix}停在「${finalTile?.label ?? ""}」格，抽中「${prizeName}」${multiplierSuffix}！`;
    const winCard = {
      title: journey.isGrand
        ? "👑 終點大獎！"
        : journey.viaFlip
          ? `停在「${finalTile?.label ?? ""}」格，翻牌抽中！`
          : `停在「${finalTile?.label ?? ""}」格！`,
      prizeName,
      icon: TILE_ICONS[journey.finalTileIndex % TILE_ICONS.length],
      multiplier: journey.multiplier,
    };
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    setTrail([]);
    setLandedIndex(null);
    setBanner(null);
    setFlying(false);
    setWin(null);
    tokenIndexRef.current = journey.fromIndex;
    setTokenIndex(journey.fromIndex);

    if (reduced) {
      const diceSegment = journey.segments.find((segment) => segment.dice);
      if (diceSegment?.dice) setDice(diceSegment.dice);
      tokenIndexRef.current = journey.finalTileIndex;
      setTokenIndex(journey.finalTileIndex);
      setLandedIndex(journey.finalTileIndex);
      setPhase("landed");
      setWin(winCard);
      setStatus(finishStatus);
      later(() => doneRef.current?.(), 350);
      return;
    }

    const totalHops = journey.segments.reduce((sum, segment) => sum + segment.steps, 0);
    const hopMs = totalHops > 18 ? 180 : 300;
    let at = 0;
    let bannerKey = 0;
    const scheduleHops = (fromIndex: number, steps: number, direction: 1 | -1, fly: boolean) => {
      for (let step = 1; step <= steps; step += 1) {
        const index =
          ((fromIndex + direction * step) % FORTUNE_BOARD_TILE_COUNT + FORTUNE_BOARD_TILE_COUNT) %
          FORTUNE_BOARD_TILE_COUNT;
        const when = at + step * hopMs;
        later(() => {
          tokenIndexRef.current = index;
          setTokenIndex(index);
          setTrail((prev) => [...prev.slice(-7), index]);
          setFlying(fly);
        }, when);
      }
      at += steps * hopMs + 120;
      later(() => setFlying(false), at);
    };
    const scheduleBanner = (text: string) => {
      bannerKey += 1;
      const key = bannerKey;
      later(() => {
        setBanner({ text, key });
        setStatus(`${statusPrefix}${text}`);
      }, at);
      at += 1150;
      later(() => setBanner((prev) => (prev?.key === key ? null : prev)), at);
    };

    setPhase("rolling");
    for (const segment of journey.segments) {
      if (segment.kind === "dice" && segment.dice) {
        const segmentDice = segment.dice;
        later(() => setStatus(`${statusPrefix}骰子滾動中…`), at);
        const tumbleStart = at;
        later(() => {
          const tumble = setInterval(() => {
            setDice([1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)]);
          }, 85);
          timers.current.push(tumble as unknown as ReturnType<typeof setTimeout>);
          later(() => clearInterval(tumble), 1000);
        }, tumbleStart);
        at += 1000;
        later(() => {
          setDice(segmentDice);
          setPhase("hopping");
          setStatus(
            `${statusPrefix}擲出 ${segmentDice[0]} + ${segmentDice[1]} = ${segment.steps} 步，精靈出發！`,
          );
        }, at);
        at += 250;
        scheduleHops(segment.fromIndex, segment.steps, segment.direction, false);
      } else if (segment.kind === "force") {
        later(() => {
          setPhase("hopping");
          setStatus(`${statusPrefix}直接踩到特殊格！`);
        }, at);
        at += 200;
        scheduleHops(segment.fromIndex, segment.steps, segment.direction, false);
      } else if (segment.kind === "move") {
        if (segment.banner) scheduleBanner(segment.banner);
        later(() => setPhase("hopping"), at);
        scheduleHops(
          segment.fromIndex,
          segment.steps,
          segment.direction,
          segment.specialType === "plane",
        );
      } else if (segment.kind === "banner") {
        if (segment.banner) scheduleBanner(segment.banner);
      }
    }

    later(() => {
      tokenIndexRef.current = journey.finalTileIndex;
      setTokenIndex(journey.finalTileIndex);
      setPhase("landed");
      setLandedIndex(journey.finalTileIndex);
      setConfettiSeed((seed) => seed + 1);
      setStatus(finishStatus);
      later(() => setWin(winCard), 650);
      later(() => doneRef.current?.(), journey.viaFlip ? 1100 : 700);
    }, at + 200);
  }

  // 父層傳入伺服器結果（nonce 遞增）時演出；第一次掛載不演。
  const lastNonce = useRef(0);
  useEffect(() => {
    if (resultNonce > 0 && resultNonce !== lastNonce.current) {
      if (resultJourney) {
        lastNonce.current = resultNonce;
        const prizeIndex = resultJourney.prizeIndex ?? resultPrizeIndex;
        runJourney(resultJourney, pool[prizeIndex ?? 0]?.name ?? "獎品", "");
      } else if (resultPrizeIndex != null) {
        // 伺服器沒回 journey（舊版／特殊格未開啟）：只演普通走格，
        // 不自己觸發特殊格，避免演了 x2 卻只發一份。
        lastNonce.current = resultNonce;
        const journey = planFortuneJourney({
          tiles,
          prizeIndex: resultPrizeIndex,
          fromIndex: tokenIndexRef.current,
          specials: DEFAULT_FORTUNE_SPECIALS,
          allowDouble: false,
        });
        runJourney(journey, pool[resultPrizeIndex]?.name ?? "獎品", "");
      }
    }
    // runJourney 讀最新 tiles/pool；只以 nonce 觸發，避免重演。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultNonce, resultPrizeIndex, resultJourney]);

  function trialRoll() {
    if (busy) return;
    // 按下去立刻開始骰子動畫：先進 rolling 讓骰子滾起來，抽獎品與
    // 規劃 journey 的計算延後一小段，等動畫畫面先出現再算，避免
    // 手機上按了擲骰子卻先卡一下才看到骰子動。runJourney 會接手
    // 計時器（clearTimers 清掉這裡的滾動 interval，改排正式演出）。
    setPhase("rolling");
    setStatus("試玩：骰子滾動中…");
    const tumble = setInterval(() => {
      setDice([1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)]);
    }, 85);
    timers.current.push(tumble as unknown as ReturnType<typeof setTimeout>);
    later(() => {
      try {
        const prizeIndex = weightedTrialPrizeIndex();
        const journey = planFortuneJourney({
          tiles,
          prizeIndex,
          fromIndex: tokenIndexRef.current,
          specials,
          allowDouble: true,
        });
        runJourney(journey, pool[prizeIndex]?.name ?? "獎品", "試玩：");
      } catch {
        clearInterval(tumble);
        setPhase("idle");
        setStatus("試玩：剛剛沒擲成功，再按一次擲骰子。");
      }
    }, 40);
  }

  // 結果卡確認：只關卡回到待擲狀態，不直接重擲；下一次試玩要再按
  // 棋盤下方的擲骰子（或特殊格試玩按鈕）。
  function confirmWin() {
    setWin(null);
    setPhase("idle");
  }

  function forceTrial(type: FortuneSpecialType) {
    if (busy) return;
    const journey = planFortuneForceJourney({ tiles, specials, type });
    if (!journey) return;
    const prizeIndex = journey.prizeIndex ?? weightedTrialPrizeIndex();
    runJourney(journey, pool[prizeIndex]?.name ?? "獎品", "試玩：");
  }

  const tokenRect = tileRect(tokenIndex);

  return (
    <div style={{ width: "100%", maxWidth: 420, margin: "0 auto", containerType: "inline-size" } as CSSProperties}>
      <style>{`
        @keyframes fb-dice-tumble { 0%{transform:rotate(0) scale(1)} 50%{transform:translateY(-12%) rotate(14deg) scale(1.08)} 100%{transform:rotate(-10deg) scale(1)} }
        .fb-dice-tumble { animation: fb-dice-tumble .16s linear infinite; }
        @keyframes fb-spirit-hop { 0%{transform:translateY(0)} 50%{transform:translateY(-42%)} 100%{transform:translateY(0)} }
        .fb-spirit-hop { animation: fb-spirit-hop .3s ease-in-out; }
        @keyframes fb-spirit-bob { from{transform:translateY(0)} to{transform:translateY(-6%)} }
        .fb-spirit-bob { animation: fb-spirit-bob 1.1s ease-in-out infinite alternate; }
        @keyframes fb-arrow-nudge { from{transform:scaleX(-1) translateX(-3px)} to{transform:scaleX(-1) translateX(4px)} }
        .fb-arrow-nudge { animation: fb-arrow-nudge 1s ease-in-out infinite alternate; }
        @keyframes fb-win-in { 0%{transform:translateY(14px) scale(.94);opacity:0} 100%{transform:translateY(0) scale(1);opacity:1} }
        .fb-win-in { animation: fb-win-in .35s ease-out; }
        @keyframes fb-spirit-fly { 0%{transform:translateY(0) scale(1)} 50%{transform:translateY(-130%) scale(1.18)} 100%{transform:translateY(0) scale(1)} }
        .fb-spirit-fly { animation: fb-spirit-fly .3s ease-in-out; }
        @keyframes fb-banner-in { 0%{transform:translate(-50%,-50%) scale(.6);opacity:0} 100%{transform:translate(-50%,-50%) scale(1);opacity:1} }
        .fb-banner-in { animation: fb-banner-in .25s ease-out; }
        @keyframes fb-confetti-fall { 0%{transform:translate(0,-6%) rotate(0);opacity:1} 100%{transform:translate(var(--fb-x), 340%) rotate(var(--fb-r));opacity:0} }
        .fb-confetti { animation: fb-confetti-fall var(--fb-d) ease-in forwards; }
        @media (prefers-reduced-motion: reduce) {
          .fb-dice-tumble,.fb-spirit-hop,.fb-spirit-fly,.fb-spirit-bob,.fb-arrow-nudge,.fb-win-in,.fb-banner-in,.fb-confetti { animation: none !important; }
        }
      `}</style>

      <div
        role="group"
        aria-label={`好運環遊棋盤：${pool.map((prize) => prize.name).join("、")}`}
        style={{
          position: "relative",
          width: "100%",
          aspectRatio: "1 / 1",
          boxSizing: "border-box",
          background: "#8a6a48",
          border: "4px solid #8a6a48",
          borderRadius: 14,
          boxShadow: "0 10px 30px rgba(60,80,40,.35)",
          overflow: "hidden",
        }}
      >
        {/* 中心：森林背景、標題、兩顆骰子、狀態 */}
        <div
          style={{
            position: "absolute",
            left: "17%",
            top: "17%",
            width: "66%",
            height: "66%",
            borderRadius: 10,
            overflow: "hidden",
            border: "1.5px solid #a8845c",
            background: `#cfe3bd url(${FORTUNE_BOARD_BACKGROUND}) center 30% / cover no-repeat`,
            boxSizing: "border-box",
          }}
        >
          <p
            style={{
              position: "absolute",
              top: "6%",
              left: 0,
              right: 0,
              margin: 0,
              textAlign: "center",
              color: "#2e5d33",
              fontSize: "clamp(20px,8.5cqw,36px)",
              lineHeight: 1.15,
              fontWeight: 900,
              letterSpacing: ".18em",
              textShadow: "0 2px 0 rgba(255,255,255,.8), 0 0 18px #fff",
            }}
          >
            好運環遊
          </p>
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: "52%",
              transform: "translateY(-50%)",
              display: "flex",
              justifyContent: "center",
              gap: "3cqw",
            }}
          >
            <DiceImage value={dice[0]} rolling={phase === "rolling"} onClick={trial ? trialRoll : undefined} />
            <DiceImage value={dice[1]} rolling={phase === "rolling"} onClick={trial ? trialRoll : undefined} />
          </div>
          <p
            aria-live="polite"
            style={{
              position: "absolute",
              left: "4%",
              right: "4%",
              bottom: "4%",
              margin: 0,
              textAlign: "center",
              color: "#33512f",
              fontSize: "clamp(11px,3.8cqw,16px)",
              lineHeight: 1.35,
              fontWeight: 800,
              textShadow: "0 1px 0 #fff, 0 0 12px #fff",
              wordBreak: "break-word",
            }}
          >
            {status}
          </p>
        </div>

        {/* 20 格外圈 */}
        {tiles.map((tile) => {
          const rect = tileRect(tile.index);
          const isSpecial = tile.kind !== "prize";
          const prizeName =
            tile.prizeIndex != null ? (pool[tile.prizeIndex]?.name ?? tile.label) : tile.label;
          const specialTile = specials.enabled
            ? specials.tiles.find((item) => item.enabled && item.index === tile.index)
            : undefined;
          const grandTile =
            specials.enabled && specials.grand.enabled && tile.isGrandPrize && !specialTile;
          const trailStep = trail.indexOf(tile.index);
          const landed = landedIndex === tile.index;
          const glowing = phase === "hopping" && tokenIndex === tile.index;
          return (
            <div
              key={tile.index}
              title={specialTile ? `${specialTile.label}（底下獎品：${prizeName}）` : grandTile ? `${specials.grand.label}（${prizeName}）` : prizeName}
              style={{
                position: "absolute",
                left: `${rect.left}%`,
                top: `${rect.top}%`,
                width: `${rect.width}%`,
                height: `${rect.height}%`,
                background: landed ? "#ffe98a" : glowing ? "#fff3b0" : "#fdf6e3",
                border: "1.5px solid #a8845c",
                borderRadius: 6,
                overflow: "hidden",
                textAlign: "center",
                boxSizing: "border-box",
                boxShadow: landed
                  ? "inset 0 0 0 3px #e08a00, 0 0 22px #ffcf3d"
                  : specialTile || grandTile
                    ? "inset 0 0 0 2px #ffffff, inset 0 0 0 4px #e08a00"
                  : glowing
                    ? "inset 0 0 0 3px #f2b705, 0 0 14px #ffd94d"
                    : trailStep >= 0
                      ? `inset 0 0 0 2px rgba(242,183,5,${0.3 + (trailStep / Math.max(trail.length, 1)) * 0.5})`
                      : undefined,
                zIndex: landed || glowing ? 3 : 1,
              }}
            >
              {tile.kind === "start" ? (
                <>
                  <span
                    style={{
                      position: "absolute",
                      top: "6%",
                      left: 0,
                      right: 0,
                      fontSize: "clamp(13px,4.6cqw,19px)",
                      fontWeight: 900,
                      color: "#2e5d33",
                      letterSpacing: ".12em",
                      lineHeight: 1.2,
                    }}
                  >
                    起點
                  </span>
                  {/*
                    起點在右下、精靈沿底邊往左走。原圖箭頭朝右，必須翻面
                    朝左才跟行進方向一致；翻面寫在基本 transform（不只靠
                    fb-arrow-nudge 動畫的 keyframes），這樣
                    prefers-reduced-motion 停用動畫時箭頭還是朝左。
                  */}
                  <img
                    src={FORTUNE_BOARD_START_ARROW}
                    alt=""
                    aria-hidden="true"
                    className="fb-arrow-nudge"
                    style={{
                      position: "absolute",
                      left: "14%",
                      top: "38%",
                      width: "72%",
                      transform: "scaleX(-1)",
                    }}
                  />
                </>
              ) : isSpecial ? (
                <>
                  <img
                    src={CORNER_IMAGES[tile.kind]}
                    alt=""
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: 0,
                      top: 0,
                      width: "100%",
                      height: "100%",
                      objectFit: "cover",
                    }}
                  />
                  <span
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      bottom: 0,
                      padding: "2px 0",
                      background: "rgba(253,246,227,.88)",
                      fontSize: "clamp(11px,3.8cqw,15px)",
                      fontWeight: 900,
                      color: "#5b4632",
                      lineHeight: 1.2,
                    }}
                  >
                    {tile.label}
                  </span>
                </>
              ) : (
                <>
                  <span
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: 0,
                      top: 0,
                      width: "100%",
                      height: "16%",
                      background: tile.isGrandPrize
                        ? "linear-gradient(90deg,#f6c453,#ffd94d,#f6c453)"
                        : BAND_COLORS[tile.index % BAND_COLORS.length],
                      borderBottom: "1.5px solid #a8845c",
                      boxSizing: "border-box",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: "clamp(8px,2.6cqw,11px)",
                      fontWeight: 900,
                      color: "#7c4a03",
                      letterSpacing: ".08em",
                      lineHeight: 1,
                    }}
                  >
                    {tile.isGrandPrize ? "★大獎★" : ""}
                  </span>
                  {specialTile || grandTile ? (
                    <img
                      src={SPECIAL_TILE_IMAGES[specialTile?.type ?? "grand"]}
                      alt=""
                      aria-hidden="true"
                      style={{
                        position: "absolute",
                        left: "14%",
                        top: "18%",
                        width: "72%",
                        height: "48%",
                        objectFit: "contain",
                      }}
                    />
                  ) : (
                  <img
                    src={FORTUNE_BOARD_ICONS[tile.isGrandPrize ? "star" : TILE_ICONS[tile.index % TILE_ICONS.length]]}
                    alt=""
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: "16%",
                      top: "17%",
                      width: "68%",
                      height: "46%",
                      objectFit: "contain",
                    }}
                  />
                  )}
                  <span
                    style={{
                      position: "absolute",
                      left: "2%",
                      right: "2%",
                      bottom: 1,
                      fontSize: "clamp(10px,3.3cqw,13px)",
                      fontWeight: 900,
                      color: "#5b4632",
                      lineHeight: 1.15,
                      wordBreak: "break-all",
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {specialTile ? specialTile.label : grandTile ? specials.grand.label : prizeName}
                  </span>
                </>
              )}
            </div>
          );
        })}

        {/* 森林精靈棋子（逐格跳） */}
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            left: `${tokenRect.left + tokenRect.width / 2}%`,
            top: `${tokenRect.top + tokenRect.height / 2}%`,
            width: "11%",
            transform: "translate(-50%,-88%)",
            transition: phase === "hopping" ? "left .3s ease-in-out, top .3s ease-in-out" : undefined,
            zIndex: 6,
            pointerEvents: "none",
            filter: "drop-shadow(0 4px 5px rgba(50,70,30,.45))",
          }}
        >
          <img
            key={tokenIndex}
            src={FORTUNE_BOARD_SPIRIT}
            alt=""
            className={flying ? "fb-spirit-fly" : phase === "hopping" ? "fb-spirit-hop" : "fb-spirit-bob"}
            style={{ width: "100%", display: "block" }}
          />
        </div>

        {/* 特殊格橫幅（v11 demo 同款膠囊橫幅） */}
        {banner ? (
          <div
            key={banner.key}
            role="status"
            className="fb-banner-in"
            style={{
              position: "absolute",
              left: "50%",
              top: "38%",
              transform: "translate(-50%,-50%)",
              zIndex: 9,
              background: "linear-gradient(#fff8e6,#ffe3a3)",
              border: "3px solid #e08a00",
              color: "#8a5a1e",
              fontWeight: 900,
              fontSize: "clamp(16px,5.5cqw,24px)",
              padding: "12px 20px",
              borderRadius: 999,
              boxShadow: "0 14px 34px rgba(0,0,0,.3)",
              whiteSpace: "nowrap",
              maxWidth: "94%",
              overflow: "hidden",
              textOverflow: "ellipsis",
              pointerEvents: "none",
            }}
          >
            {banner.text}
          </div>
        ) : null}

        {/* 落地彩帶 */}
        {confettiSeed > 0 && phase === "landed" ? (
          <div key={confettiSeed} aria-hidden="true" style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none", zIndex: 7 }}>
            {Array.from({ length: 36 }, (_, i) => {
              const rand = (n: number) => {
                const x = Math.sin(confettiSeed * 127.1 + i * 311.7 + n * 74.7) * 43758.5453;
                return x - Math.floor(x);
              };
              const colors = ["#f25c7e", "#ffd94d", "#7ec850", "#5aa9e6", "#f7a8b8", "#ffffff"];
              return (
                <span
                  key={i}
                  className="fb-confetti"
                  style={
                    {
                      position: "absolute",
                      top: "-4%",
                      left: `${rand(1) * 100}%`,
                      width: `${1.6 + rand(2) * 1.8}cqw`,
                      height: `${2.6 + rand(3) * 2.4}cqw`,
                      borderRadius: 2,
                      background: colors[i % colors.length],
                      "--fb-x": `${(rand(4) - 0.5) * 22}cqw`,
                      "--fb-r": `${(rand(5) - 0.5) * 720}deg`,
                      "--fb-d": `${1.15 + rand(6) * 0.9}s`,
                      animationDelay: `${rand(7) * 0.25}s`,
                    } as CSSProperties
                  }
                />
              );
            })}
          </div>
        ) : null}

        {/* 落地中獎卡（只蓋棋盤，不蓋整個編輯頁） */}
        {win ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(50,70,40,.45)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "5cqw",
              boxSizing: "border-box",
              zIndex: 8,
            }}
          >
            <div
              className="fb-win-in"
              role="status"
              style={{
                background: "#fdf6e3",
                border: "3px solid #d9b878",
                borderRadius: 22,
                width: "100%",
                maxWidth: 320,
                textAlign: "center",
                padding: "5cqw 5cqw 6cqw",
                boxSizing: "border-box",
                boxShadow: "0 18px 44px rgba(0,0,0,.35)",
              }}
            >
              <img
                src={FORTUNE_BOARD_ICONS[win.icon]}
                alt=""
                aria-hidden="true"
                style={{ width: "22cqw", height: "22cqw", maxWidth: 96, maxHeight: 96, objectFit: "contain", margin: "0 auto", display: "block" }}
              />
              <p style={{ margin: "6px 0", color: "#8a5a1e", fontSize: "clamp(16px,5.2cqw,22px)", fontWeight: 900, lineHeight: 1.3 }}>
                {win.title}
              </p>
              <div
                style={{
                  border: "2px dashed #d9a441",
                  borderRadius: 12,
                  padding: "10px 8px",
                  fontWeight: 900,
                  color: "#b07a1e",
                  fontSize: "clamp(14px,4.6cqw,19px)",
                  lineHeight: 1.35,
                  marginBottom: 16,
                  background: "#fff8e6",
                  wordBreak: "break-word",
                }}
              >
                🎟️ {win.prizeName}
                {win.multiplier > 1 ? ` x${win.multiplier}（兩份）` : ""}
              </div>
              <button
                type="button"
                onClick={confirmWin}
                style={{
                  border: "none",
                  cursor: "pointer",
                  background: "linear-gradient(#ff8fab,#f25c7e)",
                  color: "#fff",
                  fontSize: "clamp(14px,4.4cqw,18px)",
                  fontWeight: 900,
                  padding: "12px 36px",
                  borderRadius: 999,
                  boxShadow: "0 5px 0 #c93a5c",
                  maxWidth: "100%",
                }}
              >
                {trial ? "確認" : "知道了"}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {trial ? (
        <>
          <button
            type="button"
            onClick={trialRoll}
            disabled={busy}
            style={{
              display: "block",
              margin: "14px auto 0",
              border: "none",
              cursor: animating ? "wait" : awaitingConfirm ? "not-allowed" : "pointer",
              background: "linear-gradient(#ff8fab,#f25c7e)",
              color: "#fff",
              fontSize: "clamp(17px,5.4cqw,23px)",
              fontWeight: 900,
              letterSpacing: ".12em",
              padding: "14px 52px",
              borderRadius: 999,
              boxShadow: "0 7px 0 #c93a5c, 0 12px 24px rgba(200,60,90,.4)",
              opacity: busy ? 0.55 : 1,
              maxWidth: "100%",
              whiteSpace: "normal",
            }}
          >
            {animating ? "走棋中…" : awaitingConfirm ? "先確認結果" : `🎲 ${buttonText}`}
          </button>
          <p style={{ margin: "10px 0 0", textAlign: "center", fontSize: 12, lineHeight: 1.5, color: "#5b6b5e" }}>
            {usingSample ? "示意獎品（選好獎品池後格子會換成你的獎品）。" : ""}
            試玩預覽：按了只會演動畫，不會真的抽獎、不會發票、也不扣資格。
          </p>
          {specials.enabled ? (
            <div
              style={{
                marginTop: 12,
                border: "2px dashed #d9a441",
                borderRadius: 14,
                padding: "10px 10px 12px",
                background: "#fff8e6",
                textAlign: "center",
              }}
            >
              <p style={{ margin: "0 0 8px", fontSize: 13, fontWeight: 900, color: "#8a5a1e" }}>
                試玩特殊格（點了直接踩到）：
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "center" }}>
                {specials.tiles
                  .filter((tile) => tile.enabled)
                  .map((tile) => (
                    <button
                      key={tile.type}
                      type="button"
                      disabled={busy}
                      onClick={() => forceTrial(tile.type)}
                      style={{
                        border: "1.5px solid #d9a441",
                        background: "#fff",
                        color: "#8a5a1e",
                        fontWeight: 800,
                        fontSize: 13,
                        padding: "7px 12px",
                        borderRadius: 999,
                        cursor: animating ? "wait" : awaitingConfirm ? "not-allowed" : "pointer",
                        opacity: busy ? 0.55 : 1,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <img
                        src={SPECIAL_TILE_IMAGES[tile.type]}
                        alt=""
                        aria-hidden="true"
                        style={{ width: 20, height: 20, objectFit: "contain" }}
                      />
                      {tile.label}
                    </button>
                  ))}
                {specials.grand.enabled ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => forceTrial("grand")}
                    style={{
                      border: "1.5px solid #d9a441",
                      background: "#fff",
                      color: "#8a5a1e",
                      fontWeight: 800,
                      fontSize: 13,
                      padding: "7px 12px",
                      borderRadius: 999,
                      cursor: animating ? "wait" : awaitingConfirm ? "not-allowed" : "pointer",
                      opacity: busy ? 0.55 : 1,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <img
                      src={SPECIAL_TILE_IMAGES.grand}
                      alt=""
                      aria-hidden="true"
                      style={{ width: 20, height: 20, objectFit: "contain" }}
                    />
                    {specials.grand.label}
                  </button>
                ) : null}
              </div>
              <p style={{ margin: "8px 0 0", fontSize: 12, color: "#6b5638" }}>
                特殊格會連鎖（最多 {specials.chainLimit} 次）；骰子加特殊格效果精確停在獎品格，或停機會／命運／好運格翻牌，不會多跳。位置會跨抽保留，不回起點。
              </p>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

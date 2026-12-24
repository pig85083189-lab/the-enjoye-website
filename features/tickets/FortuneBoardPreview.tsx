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
 *   key 重新掛載）／獎品池被編輯時才回起點。
 * - trial=false：不顯示試玩按鈕；父層把伺服器已決定的結果
 *   （resultPrizeIndex + resultNonce 遞增）傳進來，這裡只負責把
 *   骰子、精靈走到對應獎品格（或機會／命運翻牌）演給客人看，
 *   動畫結束呼叫 onAnimationDone。結果永遠由伺服器決定，動畫不改結果。
 *
 * 棋盤邏輯不變：正方形 20 格外圈（四角 17%、邊格 16.5%×17%），
 * 獎品分配／目標格／骰子點數都走 lib/tickets/fortune-board，
 * 字級用 cqw 跟棋盤寬度縮放，360px 與 320px 手機寬都不溢出。
 * prefers-reduced-motion 時直接顯示結果。
 */

/* eslint-disable @next/next/no-img-element -- v10 美術圖是 data URI 常數，不走 next/image 最佳化 */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  assignFortuneTiles,
  fortuneDiceForSteps,
  fortuneTargetForPrize,
  FORTUNE_BOARD_TILE_COUNT,
  FORTUNE_REACHABLE_MAX,
  FORTUNE_REACHABLE_MIN,
  type FortunePrizeInput,
  type FortuneTarget,
  type FortuneTile,
} from "@/lib/tickets/fortune-board";
import {
  FORTUNE_BOARD_BACKGROUND,
  FORTUNE_BOARD_CORNER_IMAGES,
  FORTUNE_BOARD_DICE_FACES,
  FORTUNE_BOARD_ICONS,
  FORTUNE_BOARD_SPIRIT,
  FORTUNE_BOARD_START_ARROW,
  type FortuneBoardIconName,
} from "./fortune-board-assets";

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

/**
 * 試玩連續擲骰的目標格：獎品先依權重抽好（機率不變），棋子從上次
 * 停留的格子沿行進方向（底邊往左→左邊往上→頂邊往右→右邊往下）
 * 走兩顆骰子的 2–12 步，停在該獎品在這個範圍內的一格；範圍內沒有
 * 該獎品的格子時，改停機會／命運／好運角落格翻牌揭曉（與正式版
 * fortuneTargetForPrize 停機會／命運翻牌同一套道理，只是出發點不
 * 再固定是起點，所以好運格也可能在可達範圍）。骰子點數永遠等於
 * 實際走的步數。第一次試玩出發點是起點，結果與 fortuneTargetForPrize
 * 相同。
 */
function trialTargetForPrize(
  tiles: FortuneTile[],
  prizeIndex: number,
  fromIndex: number,
): FortuneTarget {
  const forwardSteps = (toIndex: number) =>
    (toIndex - fromIndex + FORTUNE_BOARD_TILE_COUNT) % FORTUNE_BOARD_TILE_COUNT;
  const reachable = (steps: number) =>
    steps >= FORTUNE_REACHABLE_MIN && steps <= FORTUNE_REACHABLE_MAX;
  const pick = <T,>(items: T[]): T => items[Math.floor(Math.random() * items.length)];

  const direct = tiles
    .filter((tile) => tile.prizeIndex === prizeIndex)
    .map((tile) => ({ tileIndex: tile.index, steps: forwardSteps(tile.index) }))
    .filter((candidate) => reachable(candidate.steps));
  if (direct.length) {
    const chosen = pick(direct);
    return {
      tileIndex: chosen.tileIndex,
      steps: chosen.steps,
      dice: fortuneDiceForSteps(chosen.steps) ?? [1, 1],
      viaSpecial: false,
    };
  }
  // 三個翻牌角落每 5 格一個，2–12 步範圍內一定至少有一個可達。
  const specials = [5, 10, 15]
    .map((tileIndex) => ({ tileIndex, steps: forwardSteps(tileIndex) }))
    .filter((candidate) => reachable(candidate.steps));
  const chosen = pick(specials.length ? specials : [{ tileIndex: 5, steps: forwardSteps(5) || 20 }]);
  return {
    tileIndex: chosen.tileIndex,
    steps: chosen.steps,
    dice: fortuneDiceForSteps(chosen.steps) ?? [1, 1],
    viaSpecial: true,
  };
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
  resultPrizeIndex = null,
  resultNonce = 0,
  onAnimationDone,
  idleStatus,
}: {
  prizes: FortuneBoardPrize[];
  buttonText?: string;
  trial?: boolean;
  resultPrizeIndex?: number | null;
  resultNonce?: number;
  onAnimationDone?: () => void;
  idleStatus?: string;
}) {
  const usingSample = prizes.length === 0;
  const pool = usingSample ? SAMPLE_PRIZES : prizes;
  const tiles = useMemo(() => assignFortuneTiles(pool), [pool]);
  const defaultStatus = idleStatus ?? "森林精靈等你擲骰子 🌿";

  const [tokenIndex, setTokenIndex] = useState(0);
  const [dice, setDice] = useState<[number, number]>([6, 6]);
  const [phase, setPhase] = useState<"idle" | "rolling" | "hopping" | "landed">("idle");
  const [trail, setTrail] = useState<number[]>([]);
  const [landedIndex, setLandedIndex] = useState<number | null>(null);
  const [win, setWin] = useState<{ title: string; prizeName: string; icon: FortuneBoardIconName } | null>(
    null,
  );
  const [confettiSeed, setConfettiSeed] = useState(0);
  const [status, setStatus] = useState(defaultStatus);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // 試玩連續擲骰的出發點：上次停留的格子。tokenIndex state 本來就
  // 會停在落地格，這個 ref 讓下一次試玩同步讀到它，不回起點。
  const tokenIndexRef = useRef(0);
  useEffect(() => {
    tokenIndexRef.current = tokenIndex;
  }, [tokenIndex]);
  const doneRef = useRef(onAnimationDone);
  doneRef.current = onAnimationDone;
  const animating = phase === "rolling" || phase === "hopping";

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
    setWin(null);
    setStatus(defaultStatus);
    // defaultStatus 只在重置當下讀取，不因它改變而重置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poolSignature]);

  function runAnimation(
    prizeIndex: number,
    statusPrefix: string,
    continueFromCurrent = false,
  ) {
    clearTimers();
    // 試玩從上次停留格繼續；店家代抽演出（伺服器結果）維持從起點出發。
    const fromIndex = continueFromCurrent ? tokenIndexRef.current : 0;
    const target = continueFromCurrent
      ? trialTargetForPrize(tiles, prizeIndex, fromIndex)
      : fortuneTargetForPrize(tiles, prizeIndex, Math.random());
    const prizeName = pool[prizeIndex]?.name ?? "獎品";
    const specialLabel = tiles[target.tileIndex]?.label ?? "";
    const finishStatus = target.viaSpecial
      ? `${statusPrefix}停在${specialLabel}格，翻牌抽中「${prizeName}」！`
      : `${statusPrefix}停在「${tiles[target.tileIndex]?.label}」格，抽中「${prizeName}」！`;
    const winCard = {
      title: target.viaSpecial
        ? `停在「${specialLabel}」格，翻牌抽中！`
        : `停在「${tiles[target.tileIndex]?.label}」格！`,
      prizeName,
      icon: TILE_ICONS[target.tileIndex % TILE_ICONS.length],
    };
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    setTrail([]);
    setLandedIndex(null);
    setWin(null);
    tokenIndexRef.current = fromIndex;
    setTokenIndex(fromIndex);

    if (reduced) {
      setDice(target.dice);
      tokenIndexRef.current = target.tileIndex;
      setTokenIndex(target.tileIndex);
      setLandedIndex(target.tileIndex);
      setPhase("landed");
      setWin(winCard);
      setStatus(finishStatus);
      later(() => doneRef.current?.(), 350);
      return;
    }

    setPhase("rolling");
    setStatus(`${statusPrefix}骰子滾動中…`);
    const tumble = setInterval(() => {
      setDice([1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)]);
    }, 85);
    timers.current.push(tumble as unknown as ReturnType<typeof setTimeout>);

    later(() => {
      clearInterval(tumble);
      setDice(target.dice);
      setPhase("hopping");
      setStatus(
        `${statusPrefix}擲出 ${target.dice[0]} + ${target.dice[1]} = ${target.steps} 步，精靈出發！`,
      );
      for (let step = 1; step <= target.steps; step += 1) {
        later(() => {
          // 沿行進方向逐格前進，繞過起點時回到 0 再繼續（20 格一圈）。
          const index = (fromIndex + step) % FORTUNE_BOARD_TILE_COUNT;
          tokenIndexRef.current = index;
          setTokenIndex(index);
          setTrail((prev) => [...prev.slice(-7), index]);
        }, step * 300);
      }
      later(
        () => {
          tokenIndexRef.current = target.tileIndex;
          setPhase("landed");
          setLandedIndex(target.tileIndex);
          setConfettiSeed((seed) => seed + 1);
          setStatus(finishStatus);
          later(() => setWin(winCard), 650);
          later(() => doneRef.current?.(), target.viaSpecial ? 1100 : 700);
        },
        target.steps * 300 + 320,
      );
    }, 1000);
  }

  // 父層傳入伺服器結果（nonce 遞增）時演出；第一次掛載不演。
  const lastNonce = useRef(0);
  useEffect(() => {
    if (resultNonce > 0 && resultNonce !== lastNonce.current && resultPrizeIndex != null) {
      lastNonce.current = resultNonce;
      runAnimation(resultPrizeIndex, "");
    }
    // runAnimation 讀最新 tiles/pool；只以 nonce 觸發，避免重演。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultNonce, resultPrizeIndex]);

  function trialRoll() {
    if (animating) return;
    const weights = pool.map((prize) =>
      typeof prize.weight === "number" && prize.weight > 0 ? prize.weight : 0,
    );
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let prizeIndex = 0;
    if (total > 0) {
      let cursor = Math.random() * total;
      prizeIndex = weights.findIndex((weight) => {
        cursor -= weight;
        return cursor < 0;
      });
      if (prizeIndex < 0) prizeIndex = pool.length - 1;
    } else {
      prizeIndex = Math.floor(Math.random() * pool.length);
    }
    runAnimation(prizeIndex, "試玩：", true);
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
        @keyframes fb-confetti-fall { 0%{transform:translate(0,-6%) rotate(0);opacity:1} 100%{transform:translate(var(--fb-x), 340%) rotate(var(--fb-r));opacity:0} }
        .fb-confetti { animation: fb-confetti-fall var(--fb-d) ease-in forwards; }
        @media (prefers-reduced-motion: reduce) {
          .fb-dice-tumble,.fb-spirit-hop,.fb-spirit-bob,.fb-arrow-nudge,.fb-win-in,.fb-confetti { animation: none !important; }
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
          const trailStep = trail.indexOf(tile.index);
          const landed = landedIndex === tile.index;
          const glowing = phase === "hopping" && tokenIndex === tile.index;
          return (
            <div
              key={tile.index}
              title={prizeName}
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
                    {prizeName}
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
            className={phase === "hopping" ? "fb-spirit-hop" : "fb-spirit-bob"}
            style={{ width: "100%", display: "block" }}
          />
        </div>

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
              </div>
              <button
                type="button"
                onClick={() => {
                  if (trial) {
                    trialRoll();
                  } else {
                    setWin(null);
                  }
                }}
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
                {trial ? "🎲 再玩一次" : "知道了"}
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
            disabled={animating}
            style={{
              display: "block",
              margin: "14px auto 0",
              border: "none",
              cursor: animating ? "wait" : "pointer",
              background: "linear-gradient(#ff8fab,#f25c7e)",
              color: "#fff",
              fontSize: "clamp(17px,5.4cqw,23px)",
              fontWeight: 900,
              letterSpacing: ".12em",
              padding: "14px 52px",
              borderRadius: 999,
              boxShadow: "0 7px 0 #c93a5c, 0 12px 24px rgba(200,60,90,.4)",
              opacity: animating ? 0.55 : 1,
              maxWidth: "100%",
              whiteSpace: "normal",
            }}
          >
            {animating ? "走棋中…" : `🎲 ${buttonText}`}
          </button>
          <p style={{ margin: "10px 0 0", textAlign: "center", fontSize: 12, lineHeight: 1.5, color: "#5b6b5e" }}>
            {usingSample ? "示意獎品（選好獎品池後格子會換成你的獎品）。" : ""}
            試玩預覽：按了只會演動畫，不會真的抽獎、不會發票、也不扣資格。
          </p>
        </>
      ) : null}
    </div>
  );
}

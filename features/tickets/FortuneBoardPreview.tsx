"use client";

/**
 * 療癒森林「好運環遊（大富翁）」棋盤（後台預覽／試玩／店家代抽演出共用）。
 *
 * - trial=true（預設）：中心按鈕是試玩，依獎品池權重模擬擲骰，
 *   明確標示不會真的抽獎、不發票、不扣資格，不打任何 API。
 * - trial=false：不顯示試玩按鈕；父層把伺服器已決定的結果
 *   （resultPrizeIndex + resultNonce 遞增）傳進來，這裡只負責把
 *   骰子、棋子走到對應獎品格（或機會／命運翻牌）演給客人看，
 *   動畫結束呼叫 onAnimationDone。結果永遠由伺服器決定，動畫不改結果。
 *
 * 版面：正方形 20 格外圈（6×6 格線），字級用 cqw 跟棋盤寬度縮放，
 * 360px 與 320px 手機寬都不溢出。prefers-reduced-motion 時直接顯示結果。
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  FORTUNE_BOARD_COLORS,
  assignFortuneTiles,
  fortuneTargetForPrize,
  fortuneTileGridPosition,
  type FortunePrizeInput,
} from "@/lib/tickets/fortune-board";

export type FortuneBoardPrize = FortunePrizeInput;

const SAMPLE_PRIZES: FortuneBoardPrize[] = [
  { name: "好禮 8折券", weight: 40 },
  { name: "好禮 75折券", weight: 30 },
  { name: "好禮 7折券", weight: 20 },
  { name: "好禮 6折券", weight: 10 },
];

const SPECIAL_SYMBOLS: Record<string, string> = {
  start: "⚑",
  chance: "？",
  fate: "✦",
  luck: "福",
};

function DiceFace({ value, rolling }: { value: number; rolling: boolean }) {
  const dots: Record<number, number[]> = {
    1: [4],
    2: [0, 8],
    3: [0, 4, 8],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8],
  };
  return (
    <span
      aria-label={`骰子 ${value} 點`}
      className={rolling ? "fb-dice-tumble" : undefined}
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(3, 1fr)",
        gridTemplateRows: "repeat(3, 1fr)",
        width: "clamp(30px, 11cqw, 46px)",
        height: "clamp(30px, 11cqw, 46px)",
        padding: "18%",
        boxSizing: "border-box",
        background: "#fffdf5",
        border: "2px solid #c9a227",
        borderRadius: "22%",
        boxShadow: "0 3px 8px rgba(20,52,42,.35)",
      }}
    >
      {Array.from({ length: 9 }, (_, i) => (
        <span
          key={i}
          style={{
            placeSelf: "center",
            width: "72%",
            height: "72%",
            borderRadius: "50%",
            background: (dots[value] ?? []).includes(i) ? "#1e4a3a" : "transparent",
          }}
        />
      ))}
    </span>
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

  const [tokenIndex, setTokenIndex] = useState(0);
  const [dice, setDice] = useState<[number, number]>([6, 6]);
  const [phase, setPhase] = useState<"idle" | "rolling" | "hopping" | "landed">("idle");
  const [trail, setTrail] = useState<number[]>([]);
  const [landedIndex, setLandedIndex] = useState<number | null>(null);
  const [flipText, setFlipText] = useState<string | null>(null);
  const [confettiSeed, setConfettiSeed] = useState(0);
  const [status, setStatus] = useState(
    idleStatus ?? "擲兩顆骰子，停在哪一格就抽中那格的好禮。",
  );
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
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

  function runAnimation(prizeIndex: number, statusPrefix: string) {
    clearTimers();
    const target = fortuneTargetForPrize(tiles, prizeIndex, Math.random());
    const prizeName = pool[prizeIndex]?.name ?? "獎品";
    const specialLabel = tiles[target.tileIndex]?.label ?? "";
    const finishStatus = target.viaSpecial
      ? `${statusPrefix}停在${specialLabel}格，翻牌抽中「${prizeName}」！`
      : `${statusPrefix}停在「${tiles[target.tileIndex]?.label}」格，抽中「${prizeName}」！`;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    setTrail([]);
    setLandedIndex(null);
    setFlipText(null);
    setTokenIndex(0);

    if (reduced) {
      setDice(target.dice);
      setTokenIndex(target.tileIndex);
      setLandedIndex(target.tileIndex);
      setPhase("landed");
      if (target.viaSpecial) setFlipText(`${specialLabel}翻牌\n${prizeName}`);
      setStatus(finishStatus);
      later(() => doneRef.current?.(), 350);
      return;
    }

    setPhase("rolling");
    setStatus(`${statusPrefix}骰子滾動中…`);
    const tumble = setInterval(() => {
      setDice([1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)]);
    }, 90);
    timers.current.push(tumble as unknown as ReturnType<typeof setTimeout>);

    later(() => {
      clearInterval(tumble);
      setDice(target.dice);
      setPhase("hopping");
      setStatus(
        `${statusPrefix}擲出 ${target.dice[0]} + ${target.dice[1]} = ${target.steps} 步，棋子出發！`,
      );
      for (let step = 1; step <= target.steps; step += 1) {
        later(() => {
          setTokenIndex(step);
          setTrail((prev) => [...prev.slice(-7), step]);
        }, step * 240);
      }
      later(
        () => {
          setPhase("landed");
          setLandedIndex(target.tileIndex);
          setConfettiSeed((seed) => seed + 1);
          if (target.viaSpecial) {
            later(() => setFlipText(`${specialLabel}翻牌\n${prizeName}`), 350);
          }
          setStatus(finishStatus);
          later(() => doneRef.current?.(), target.viaSpecial ? 1100 : 700);
        },
        target.steps * 240 + 260,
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
    runAnimation(prizeIndex, "試玩：");
  }

  const tokenPos = fortuneTileGridPosition(tokenIndex);
  const tileBackgrounds = [
    FORTUNE_BOARD_COLORS.tile,
    FORTUNE_BOARD_COLORS.tileAlt,
    FORTUNE_BOARD_COLORS.tileWarm,
  ];

  return (
    <div style={{ width: "100%", maxWidth: 420, margin: "0 auto", containerType: "inline-size" } as CSSProperties}>
      <style>{`
        @keyframes fb-dice-tumble { 0%{transform:rotate(0) translateY(0)} 25%{transform:rotate(14deg) translateY(-4px)} 50%{transform:rotate(-12deg) translateY(2px)} 75%{transform:rotate(10deg) translateY(-3px)} 100%{transform:rotate(0) translateY(0)} }
        .fb-dice-tumble { animation: fb-dice-tumble .28s ease-in-out infinite; }
        @keyframes fb-token-hop { 0%{transform:translateY(0) scale(1)} 45%{transform:translateY(-38%) scale(1.08)} 100%{transform:translateY(0) scale(1)} }
        .fb-token-hop { animation: fb-token-hop .24s ease-out; }
        @keyframes fb-land-pulse { 0%{transform:scale(1)} 40%{transform:scale(1.1)} 100%{transform:scale(1.04)} }
        .fb-land-pulse { animation: fb-land-pulse .55s ease-out forwards; }
        @keyframes fb-flip-in { 0%{transform:rotateY(90deg) scale(.9);opacity:0} 60%{transform:rotateY(-8deg) scale(1.03);opacity:1} 100%{transform:rotateY(0) scale(1);opacity:1} }
        .fb-flip-in { animation: fb-flip-in .65s ease-out; }
        @keyframes fb-confetti-fall { 0%{transform:translate(0,-6%) rotate(0);opacity:1} 100%{transform:translate(var(--fb-x), 340%) rotate(var(--fb-r));opacity:0} }
        .fb-confetti { animation: fb-confetti-fall var(--fb-d) ease-in forwards; }
        @media (prefers-reduced-motion: reduce) {
          .fb-dice-tumble,.fb-token-hop,.fb-land-pulse,.fb-flip-in,.fb-confetti { animation: none !important; }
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
          background: `radial-gradient(circle at 50% 42%, #1d4a3a 0%, ${FORTUNE_BOARD_COLORS.board} 72%)`,
          borderRadius: "6cqw",
          padding: "2.6cqw",
          boxShadow: "0 14px 30px rgba(20,52,42,.35), inset 0 0 0 2px rgba(212,175,55,.55)",
          overflow: "hidden",
        }}
      >
        {/* 療癒森林裝飾：角落葉影（純裝飾，不擋格子） */}
        <span aria-hidden="true" style={{ position: "absolute", top: "-3%", left: "-2%", fontSize: "13cqw", opacity: 0.16, transform: "rotate(-24deg)", pointerEvents: "none" }}>🌿</span>
        <span aria-hidden="true" style={{ position: "absolute", bottom: "-4%", right: "-2%", fontSize: "13cqw", opacity: 0.16, transform: "rotate(140deg)", pointerEvents: "none" }}>🌿</span>

        <div
          style={{
            position: "relative",
            display: "grid",
            gridTemplateColumns: "repeat(6, 1fr)",
            gridTemplateRows: "repeat(6, 1fr)",
            gap: "1.4cqw",
            width: "100%",
            height: "100%",
          }}
        >
          {tiles.map((tile) => {
            const pos = fortuneTileGridPosition(tile.index);
            const isSpecial = tile.kind !== "prize";
            const trailStep = trail.indexOf(tile.index);
            const landed = landedIndex === tile.index;
            return (
              <div
                key={tile.index}
                className={landed ? "fb-land-pulse" : undefined}
                style={{
                  gridRow: pos.row + 1,
                  gridColumn: pos.col + 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 0,
                  minWidth: 0,
                  overflow: "hidden",
                  borderRadius: "2.2cqw",
                  padding: "0.6cqw",
                  boxSizing: "border-box",
                  textAlign: "center",
                  color: FORTUNE_BOARD_COLORS.ink,
                  background: tile.isGrandPrize
                    ? `linear-gradient(150deg,#ffe9a8,${FORTUNE_BOARD_COLORS.grandTile} 60%,#e0a83c)`
                    : isSpecial
                      ? tile.kind === "luck"
                        ? "#fde9b8"
                        : tile.kind === "chance"
                          ? FORTUNE_BOARD_COLORS.tileWarm
                          : FORTUNE_BOARD_COLORS.tileAlt
                      : tileBackgrounds[tile.index % tileBackgrounds.length],
                  border: tile.isGrandPrize
                    ? "2px solid #b8860b"
                    : isSpecial
                      ? "2px solid rgba(201,162,39,.75)"
                      : "1px solid rgba(30,74,58,.18)",
                  boxShadow: landed
                    ? "0 0 0 3px #f6c453, 0 6px 14px rgba(0,0,0,.35)"
                    : trailStep >= 0
                      ? `inset 0 0 0 2px rgba(212,175,55,${0.35 + (trailStep / Math.max(trail.length, 1)) * 0.55})`
                      : "0 2px 5px rgba(0,0,0,.18)",
                  zIndex: landed ? 3 : 1,
                }}
              >
                {isSpecial ? (
                  <>
                    <span aria-hidden="true" style={{ fontSize: "clamp(10px,3.4cqw,15px)", lineHeight: 1.1, color: "#8a6d1f", fontWeight: 900 }}>
                      {SPECIAL_SYMBOLS[tile.kind]}
                    </span>
                    <span style={{ fontSize: "clamp(10px,3.6cqw,15px)", lineHeight: 1.15, fontWeight: 900, whiteSpace: "nowrap" }}>
                      {tile.label}
                    </span>
                  </>
                ) : (
                  <>
                    {tile.isGrandPrize ? (
                      <span style={{ fontSize: "clamp(8px,2.7cqw,11px)", lineHeight: 1.1, fontWeight: 900, color: "#7c4a03", letterSpacing: ".12em" }}>
                        ★大獎★
                      </span>
                    ) : (
                      <span aria-hidden="true" style={{ fontSize: "clamp(8px,2.7cqw,11px)", lineHeight: 1.1, opacity: 0.55 }}>🌱</span>
                    )}
                    <span
                      style={{
                        fontSize: "clamp(10px,3.8cqw,16px)",
                        lineHeight: 1.15,
                        fontWeight: 900,
                        wordBreak: "break-all",
                      }}
                    >
                      {tile.label}
                    </span>
                  </>
                )}
              </div>
            );
          })}

          {/* 中心：標題、骰子、狀態、試玩按鈕 */}
          <div
            style={{
              gridRow: "2 / 6",
              gridColumn: "2 / 6",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: "2cqw",
              minWidth: 0,
              borderRadius: "4cqw",
              padding: "3cqw",
              boxSizing: "border-box",
              textAlign: "center",
              background: `linear-gradient(165deg,#f7fbf0,${FORTUNE_BOARD_COLORS.centre} 55%,#e2f0d8)`,
              border: "2px solid rgba(201,162,39,.6)",
              boxShadow: "inset 0 0 24px rgba(30,74,58,.12)",
              position: "relative",
              overflow: "hidden",
            }}
          >
            <span aria-hidden="true" style={{ position: "absolute", top: "2%", left: "4%", fontSize: "7cqw", opacity: 0.35 }}>🌿</span>
            <span aria-hidden="true" style={{ position: "absolute", bottom: "2%", right: "4%", fontSize: "7cqw", opacity: 0.35, transform: "scaleX(-1)" }}>🌿</span>
            <p style={{ margin: 0, fontSize: "clamp(19px,7.2cqw,32px)", lineHeight: 1.15, fontWeight: 900, color: FORTUNE_BOARD_COLORS.button, letterSpacing: ".06em" }}>
              好運環遊
            </p>
            <div style={{ display: "flex", gap: "3cqw", alignItems: "center" }}>
              <DiceFace value={dice[0]} rolling={phase === "rolling"} />
              <DiceFace value={dice[1]} rolling={phase === "rolling"} />
            </div>
            <p
              aria-live="polite"
              style={{
                margin: 0,
                minHeight: "2.6em",
                fontSize: "clamp(11px,3.5cqw,14px)",
                lineHeight: 1.35,
                fontWeight: 700,
                color: "#33523f",
                wordBreak: "break-word",
              }}
            >
              {status}
            </p>
            {trial ? (
              <button
                type="button"
                onClick={trialRoll}
                disabled={animating}
                style={{
                  border: "2px solid #d4af37",
                  borderRadius: 999,
                  padding: "2.4cqw 8cqw",
                  fontSize: "clamp(14px,4.4cqw,18px)",
                  fontWeight: 900,
                  color: "#fffbe6",
                  background: `linear-gradient(180deg,#2a6350,${FORTUNE_BOARD_COLORS.button})`,
                  boxShadow: "0 6px 14px rgba(20,52,42,.4)",
                  cursor: animating ? "wait" : "pointer",
                  opacity: animating ? 0.65 : 1,
                  maxWidth: "100%",
                  whiteSpace: "normal",
                }}
              >
                {animating ? "走棋中…" : buttonText}
              </button>
            ) : null}

            {flipText ? (
              <div
                className="fb-flip-in"
                role="status"
                style={{
                  position: "absolute",
                  inset: "12% 10%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: "3.5cqw",
                  padding: "3cqw",
                  boxSizing: "border-box",
                  background: "linear-gradient(160deg,#fff7dd,#f6c453)",
                  border: "3px solid #b8860b",
                  boxShadow: "0 14px 28px rgba(20,52,42,.45)",
                  color: "#5c3a02",
                  fontSize: "clamp(14px,4.6cqw,20px)",
                  fontWeight: 900,
                  lineHeight: 1.45,
                  whiteSpace: "pre-line",
                  wordBreak: "break-word",
                }}
              >
                🎴 {flipText}
              </div>
            ) : null}
          </div>
        </div>

        {/* 金色福棋子（覆蓋在格子上，逐格跳） */}
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            left: `calc(2.6cqw + (100% - 5.2cqw) * ${(tokenPos.col + 0.5) / 6})`,
            top: `calc(2.6cqw + (100% - 5.2cqw) * ${(tokenPos.row + 0.5) / 6})`,
            transform: "translate(-50%,-58%)",
            transition: "left .24s ease-in-out, top .24s ease-in-out",
            zIndex: 5,
            pointerEvents: "none",
          }}
        >
          <span
            key={tokenIndex}
            className={phase === "hopping" ? "fb-token-hop" : undefined}
            style={{
              display: "grid",
              placeItems: "center",
              width: "clamp(24px,8.6cqw,38px)",
              height: "clamp(24px,8.6cqw,38px)",
              borderRadius: "50%",
              background: `radial-gradient(circle at 35% 30%,#fff3c4,${FORTUNE_BOARD_COLORS.token} 62%,#a87f14)`,
              border: "2px solid #fffbe6",
              boxShadow: "0 5px 12px rgba(0,0,0,.45)",
              color: "#5c3a02",
              fontSize: "clamp(12px,4.4cqw,19px)",
              fontWeight: 900,
            }}
          >
            福
          </span>
        </div>

        {/* 落地彩帶 */}
        {confettiSeed > 0 && phase === "landed" ? (
          <div key={confettiSeed} aria-hidden="true" style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none", zIndex: 6 }}>
            {Array.from({ length: 36 }, (_, i) => {
              const rand = (n: number) => {
                const x = Math.sin(confettiSeed * 127.1 + i * 311.7 + n * 74.7) * 43758.5453;
                return x - Math.floor(x);
              };
              const colors = ["#f6c453", "#7fb069", "#f4f8ec", "#e8a2b4", "#2a6350"];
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
      </div>

      {trial ? (
        <p style={{ margin: "8px 0 0", textAlign: "center", fontSize: 12, lineHeight: 1.5, color: "#5b6b5e" }}>
          {usingSample ? "示意獎品（選好獎品池後格子會換成你的獎品）。" : ""}
          試玩預覽：按了只會演動畫，不會真的抽獎、不會發票、也不扣資格。
        </p>
      ) : null}
    </div>
  );
}

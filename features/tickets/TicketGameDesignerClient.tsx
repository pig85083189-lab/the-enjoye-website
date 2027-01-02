"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ticketKindLabels,
  ticketSummary,
  type TicketDefinition,
} from "@/lib/tickets/ticket-definitions";
import {
  prizeProbability,
  ticketGameActionLabels,
  ticketDrawModeLabels,
  ticketGameLabels,
  ticketGameParticipationDefaults,
  type TicketDrawMode,
  type TicketGameActivity,
  type TicketGameType,
} from "@/lib/tickets/ticket-game";
import { ticketTemplateSets } from "@/lib/tickets/ticket-templates";
import { FortuneBoardPreview } from "./FortuneBoardPreview";
import type { FortuneJourney } from "@/lib/tickets/fortune-board";

type WalletEntry = {
  id: string;
  member_key: string;
  ticket_definition_id: string;
  activity_id: string | null;
  status: string;
  remaining_uses: number | null;
  payment_reference: string | null;
  created_at: string;
};

const inputClass =
  "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900";
const labelClass = "block text-sm font-medium text-stone-700";

function blankActivity(): TicketGameActivity {
  return {
    id: "",
    name: "",
    gameType: "buy_bag_draw",
    status: "draft",
    participation: "買福袋 500，一次付款後抽獎",
    bagPrice: 500,
    topUpAmount: null,
    designatedProductId: null,
    designatedProductName: null,
    drawMode: "member",
    startsOn: null,
    endsOn: null,
    prizes: [],
  };
}

export function TicketGameDesignerClient() {
  const [tickets, setTickets] = useState<TicketDefinition[]>([]);
  const [products, setProducts] = useState<{id:string;name:string;price:number}[]>([]);
  const [productSearch, setProductSearch] = useState("");
  const [activities, setActivities] = useState<TicketGameActivity[]>([]);
  const [wallet, setWallet] = useState<WalletEntry[]>([]);
  const [setupRequired, setSetupRequired] = useState(false);
  const [memberDrawSetupRequired, setMemberDrawSetupRequired] = useState(false);
  const [appearanceSetupRequired, setAppearanceSetupRequired] = useState(false);
  const [exampleSetId, setExampleSetId] = useState(ticketTemplateSets[0].id);
  const [applyingExample, setApplyingExample] = useState(false);
  const [draft, setDraft] = useState<TicketGameActivity>(blankActivity);
  const [message, setMessage] = useState("讀取雲端票券中…");
  const [memberKey, setMemberKey] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentConfirmed, setPaymentConfirmed] = useState(false);
  const [drawActivityId, setDrawActivityId] = useState("");
  const [playResult, setPlayResult] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [wheelRotation, setWheelRotation] = useState(0);
  const [scratchRevealed, setScratchRevealed] = useState(false);
  const [directTicketId, setDirectTicketId] = useState("");
  const [directConfirm, setDirectConfirm] = useState(false);
  const [directReference, setDirectReference] = useState("");
  // 好運環遊代抽演出：伺服器先決定結果，棋盤再把棋子走到對應獎品格。
  const [boardResult, setBoardResult] = useState<{
    prizeIndex: number;
    journey: FortuneJourney | null;
    nonce: number;
  } | null>(null);
  // 代抽棋子停留格：連續代抽從上次停留格繼續，送給伺服器規劃 journey。
  const [boardPosition, setBoardPosition] = useState(0);
  const boardDoneRef = useRef<(() => void) | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/staff/tickets", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "讀取失敗");
      setSetupRequired(Boolean(data.setupRequired));
      setMemberDrawSetupRequired(Boolean(data.memberDrawSetupRequired));
      setAppearanceSetupRequired(Boolean(data.appearanceSetupRequired));
      setTickets(data.tickets ?? []);
      setProducts(data.products ?? []);
      setActivities(data.activities ?? []);
      setWallet(data.wallet ?? []);
      setMessage(
        data.setupRequired
          ? data.message
          : "票券和活動已存在雲端。先在票券製作器做票，再回來選獎品票設計活動。",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "讀取失敗");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const ticketById = useMemo(
    () => new Map(tickets.map((ticket) => [ticket.id, ticket])),
    [tickets],
  );

  const playActivity = activities.find((activity) => activity.id === drawActivityId) ?? null;
  const playGameType: TicketGameType = playActivity?.gameType ?? "buy_bag_draw";

  async function post(body: object) {
    const response = await fetch("/api/staff/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "操作失敗");
    return data;
  }

  async function save(action: "saveActivity" | "startActivity" | "pauseActivity") {
    try {
      const data = await post({ action, activity: draft });
      setDraft(data.activity);
      setMessage(
        action === "startActivity"
          ? `活動「${data.activity.name}」已開始。客人付款後就可以在下面抽獎發票。`
          : action === "pauseActivity"
            ? `活動「${data.activity.name}」已暫停。`
            : `活動「${data.activity.name}」已儲存到雲端。`,
      );
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "操作失敗");
    }
  }

  async function applyExample() {
    if (applyingExample) return;
    setApplyingExample(true);
    try {
      const data = await post({ action: "applyExamples", setId: exampleSetId });
      setMessage(data.message ?? "範例已套用。檢查數字後再開始活動。");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "套用範例失敗");
    } finally {
      setApplyingExample(false);
    }
  }

  function chooseGameType(gameType: TicketGameType) {
    setDraft((prev) => ({
      ...prev,
      gameType,
      participation: Object.values(ticketGameParticipationDefaults).includes(prev.participation)
        ? ticketGameParticipationDefaults[gameType]
        : prev.participation,
    }));
  }

  async function draw() {
    if (!playActivity || playing) return;
    setPlaying(true);
    setPlayResult(null);
    setScratchRevealed(false);
    try {
      const data = await post({
        action: "draw",
        activityId: playActivity.id,
        memberKey,
        paymentReference,
        paymentConfirmed,
        // 好運環遊特殊格：棋子目前停留格，伺服器據此規劃 journey
        // 並決定獎勵 x2；其他遊戲忽略這個欄位。
        fromIndex: boardPosition,
      });
      if (playActivity.gameType === "wheel") {
        const total = playActivity.prizes.reduce((sum, prize) => sum + prize.weight, 0) || 1;
        let start = 0;
        let center = 0;
        for (const prize of playActivity.prizes) {
          const span = (prize.weight / total) * 360;
          if (prize.ticketId === data.ticket.id) center = start + span / 2;
          start += span;
        }
        const targetMod = (360 - center) % 360;
        setWheelRotation((prev) => prev + 1440 + ((targetMod - (prev % 360) + 360) % 360));
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      if (playActivity.gameType === "fortune_board") {
        const prizeIndex = playActivity.prizes.findIndex(
          (prize) => prize.ticketId === data.ticket.id,
        );
        if (prizeIndex >= 0) {
          await new Promise<void>((resolve) => {
            boardDoneRef.current = resolve;
            setBoardResult((prev) => ({
              prizeIndex,
              journey: (data.journey as FortuneJourney | null) ?? null,
              nonce: (prev?.nonce ?? 0) + 1,
            }));
            // 動畫異常時不要卡住發票流程：逾時直接顯示結果（票已由伺服器發出）。
            // 特殊格連鎖動畫較長，逾時放寬到 25 秒。
            setTimeout(resolve, 25000);
          });
          boardDoneRef.current = null;
        }
      }
      if (playActivity.gameType === "scratch") setScratchRevealed(true);
      setPlayResult(
        data.multiplier === 2 ? `${data.ticket.name} x2（兩份）` : data.ticket.name,
      );
      setMessage(
        data.multiplier === 2
          ? `🎁 獎勵 x2！${memberKey} 拿到「${data.ticket.name}」兩份，已經發到會員票券包。`
          : `🎉 ${memberKey} 拿到「${data.ticket.name}」，已經發到會員票券包。結帳核銷下一步接，現在先不要用這張票算錢。`,
      );
      setPaymentConfirmed(false);
      setPaymentReference("");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "玩法失敗，請稍後再試");
    } finally {
      setPlaying(false);
    }
  }

  async function directSend() {
    if (!playActivity || playing) return;
    if (!directConfirm) {
      setDirectConfirm(true);
      setMessage(
        `請再確認一次：要把「${ticketById.get(directTicketId)?.name ?? "票券"}」直接發給 ${memberKey || "這位會員"} 嗎？確認沒錯再按一次直接發送。`,
      );
      return;
    }
    setPlaying(true);
    try {
      const reference =
        directReference ||
        (typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`);
      setDirectReference(reference);
      const data = await post({
        action: "directSend",
        activityId: playActivity.id,
        ticketId: directTicketId,
        memberKey,
        confirmed: true,
        sendReference: reference,
      });
      setPlayResult(data.ticket.name);
      setMessage(`🎟 已直接把「${data.ticket.name}」發給 ${memberKey}，進會員票券包了。`);
      setDirectConfirm(false);
      setDirectReference("");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "直接發送失敗，請稍後再試");
    } finally {
      setPlaying(false);
    }
  }

  function togglePrize(ticket: TicketDefinition) {
    setDraft((prev) => {
      const exists = prev.prizes.some((prize) => prize.ticketId === ticket.id);
      return {
        ...prev,
        prizes: exists
          ? prev.prizes.filter((prize) => prize.ticketId !== ticket.id)
          : [...prev.prizes, { ticketId: ticket.id, weight: 10, stock: ticket.stock }],
      };
    });
  }

  return (
    <main className="mx-auto max-w-6xl px-4 py-6">
      <h1 className="text-2xl font-bold text-stone-900">活動遊戲設計</h1>
      <ol className="mt-3 grid grid-cols-2 gap-2 text-sm font-bold sm:grid-cols-4">
        <li className="rounded-xl border border-stone-200 bg-white px-3 py-2">
          1{" "}
          <a className="text-pink-700 underline" href="/staff/tickets">
            做票券
          </a>
        </li>
        <li className="rounded-xl bg-pink-700 px-3 py-2 text-white">2 設計活動</li>
        <li className="rounded-xl border border-stone-200 bg-white px-3 py-2">
          3{" "}
          <a className="text-pink-700 underline" href="/staff/special-activities">
            活動頁面設計
          </a>
        </li>
        <li className="rounded-xl border border-stone-200 bg-white px-3 py-2">4 開始活動</li>
      </ol>
      {appearanceSetupRequired ? (
        <p className="mt-2 text-sm font-bold text-[#74243a]">
          活動頁面設計 SQL 未執行：活動外觀設計-2026-12-12.sql（Finance）。活動設計與開始活動不受影響。
        </p>
      ) : null}
      <p className="mt-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{message}</p>
      {setupRequired ? (
        <p className="mt-2 text-sm text-stone-600">
          雲端表建立前，這頁只能看設計，不能儲存活動或抽獎。
        </p>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <h2 className="font-bold text-stone-900">2 設計活動</h2>
          <p className="mt-1 text-xs text-stone-500">選遊戲</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {(Object.keys(ticketGameLabels) as TicketGameType[]).map((gameType) => (
              <button
                key={gameType}
                type="button"
                onClick={() => chooseGameType(gameType)}
                className={`max-w-full whitespace-normal break-words rounded-full px-3 py-1.5 text-center text-sm ${
                  draft.gameType === gameType
                    ? "bg-pink-700 font-bold text-white"
                    : "border border-stone-300 text-stone-700"
                }`}
              >
                {ticketGameLabels[gameType]}
              </button>
            ))}
          </div>

          {draft.gameType === "fortune_board" ? (
            <div className="mt-4 rounded-2xl border border-emerald-900/20 bg-emerald-50/60 p-3">
              <p className="mb-2 text-center text-sm font-bold text-emerald-950">
                療癒森林好運環遊預覽（格子依下面獎品池自動排）
              </p>
              <FortuneBoardPreview
                prizes={draft.prizes.map((prize) => ({
                  name: ticketById.get(prize.ticketId)?.name ?? "獎品票券",
                  weight: prize.weight,
                }))}
                specials={draft.appearance?.gameStyle.fortuneSpecials ?? null}
              />
            </div>
          ) : null}

          <div className="mt-4 grid gap-4">
            <label className={labelClass}>
              活動名稱
              <input
                className={inputClass}
                value={draft.name}
                placeholder="例：儲值自由福袋"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label className={labelClass}>
              參加方式
              <input
                className={inputClass}
                value={draft.participation}
                placeholder="例：儲值 6600 + 福袋 500，一次付款後抽獎"
                onChange={(e) => setDraft({ ...draft, participation: e.target.value })}
              />
            </label>
            <label className={labelClass}>
              購買指定商品（買了自動抽獎）
              <input className={inputClass} value={productSearch} placeholder="搜尋商品，例：福袋"
                onChange={(e) => setProductSearch(e.target.value)} />
              <select className={inputClass} value={draft.designatedProductId ?? ""}
                onChange={(e) => {
                  const product = products.find((row) => row.id === e.target.value);
                  setDraft({ ...draft, designatedProductId: product?.id ?? null,
                    designatedProductName: product?.name ?? null,
                    bagPrice: product ? product.price : draft.bagPrice,
                    participation: product ? `買${product.name} ${product.price}，付款後自動抽獎` : draft.participation });
                }}>
                <option value="">不指定（手動抽獎）</option>
                {products.filter((row) => row.name.includes(productSearch.trim()) || row.id === draft.designatedProductId)
                  .map((row) => <option key={row.id} value={row.id}>{row.name} · NT${row.price}</option>)}
              </select>
              <span className="text-xs text-stone-500">先到商品開福袋 500，再回來選。儲值活動不用選。</span>
            </label>
            {draft.gameType !== "direct" ? (
              <label className={labelClass}>
                抽獎方式
                <select className={inputClass} value={draft.drawMode ?? "member"}
                  onChange={(e) => setDraft({ ...draft, drawMode: e.target.value as TicketDrawMode })}>
                  <option value="member">{ticketDrawModeLabels.member}（{draft.topUpAmount ? "儲值購買後發資格，客人到會員站用選定遊戲抽" : "買福袋發資格，客人到會員站抽"}）</option>
                  <option value="store">{ticketDrawModeLabels.store}（{draft.topUpAmount ? "儲值購買完成馬上抽" : "結帳完成馬上抽"}）</option>
                </select>
                {memberDrawSetupRequired && (draft.drawMode ?? "member") === "member" ? (
                  <span className="text-xs font-bold text-[#74243a]">SQL 未執行：會員站抽獎資格-2026-12-12.sql（Finance）。執行前不能儲存會員站抽獎，福袋與會員站抽的儲值活動不能收款。</span>
                ) : null}
              </label>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <label className={labelClass}>
                福袋價格（NT$）
                <input
                  className={inputClass}
                  type="number"
                  value={draft.bagPrice ?? ""}
                  onChange={(e) =>
                    setDraft({ ...draft, bagPrice: e.target.value ? Number(e.target.value) : null })
                  }
                />
              </label>
              <label className={labelClass}>
                儲值金額（沒有就空白）
                <input
                  className={inputClass}
                  type="number"
                  value={draft.topUpAmount ?? ""}
                  onChange={(e) =>
                    setDraft({ ...draft, topUpAmount: e.target.value ? Number(e.target.value) : null })
                  }
                />
              </label>
              <label className={labelClass}>
                活動開始日
                <input
                  className={inputClass}
                  type="date"
                  value={draft.startsOn ?? ""}
                  onChange={(e) => setDraft({ ...draft, startsOn: e.target.value || null })}
                />
              </label>
              <label className={labelClass}>
                活動結束日
                <input
                  className={inputClass}
                  type="date"
                  value={draft.endsOn ?? ""}
                  onChange={(e) => setDraft({ ...draft, endsOn: e.target.value || null })}
                />
              </label>
            </div>
          </div>

          <h3 className="mt-5 font-bold text-stone-900">
            {draft.gameType === "direct" ? "可發送的票券（從票券庫選票）" : "獎品池（從票券庫選票 + 機率）"}
          </h3>
          {draft.gameType === "direct" ? (
            <p className="mt-1 text-xs text-stone-500">直接發送不用機率，店員選哪張就發哪張；可發張數是這個活動最多能發幾張。</p>
          ) : null}
          {tickets.length === 0 ? (
            <p className="mt-2 text-sm text-stone-500">
              雲端票券庫還沒有票。先去票券製作器做票並儲存到雲端，再回來選。
            </p>
          ) : (
            <ul className="mt-3 grid gap-2">
              {tickets.map((ticket) => {
                const prize = draft.prizes.find((item) => item.ticketId === ticket.id);
                return (
                  <li key={ticket.id} className="rounded-xl border border-stone-200 p-3 text-sm">
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={Boolean(prize)}
                        onChange={() => togglePrize(ticket)}
                        className="mt-1"
                      />
                      <span>
                        🎟 {ticket.name}
                        <span className="block text-xs text-stone-500">
                          {ticketKindLabels[ticket.kind]} · {ticketSummary(ticket)}
                        </span>
                      </span>
                    </label>
                    {prize ? (
                      <div className="mt-2 grid grid-cols-3 gap-2 pl-6 text-xs">
                        <label>
                          機率權重
                          <input
                            className={inputClass}
                            type="number"
                            value={prize.weight}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                prizes: draft.prizes.map((item) =>
                                  item.ticketId === ticket.id
                                    ? { ...item, weight: Number(e.target.value) }
                                    : item,
                                ),
                              })
                            }
                          />
                        </label>
                        <label>
                          可發張數
                          <input
                            className={inputClass}
                            type="number"
                            value={prize.stock}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                prizes: draft.prizes.map((item) =>
                                  item.ticketId === ticket.id
                                    ? { ...item, stock: Number(e.target.value) }
                                    : item,
                                ),
                              })
                            }
                          />
                        </label>
                        <span className="self-end pb-2 font-bold text-pink-700">
                          約 {prizeProbability(prize, draft.prizes)}%
                        </span>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <select
              aria-label="選擇範例"
              className="rounded-xl border border-stone-300 px-3 py-3 text-sm"
              value={exampleSetId}
              onChange={(e) => setExampleSetId(e.target.value as typeof exampleSetId)}
            >
              {ticketTemplateSets.map((set) => (
                <option key={set.id} value={set.id}>
                  {set.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={applyingExample}
              onClick={() => void applyExample()}
              className="rounded-xl border border-stone-300 px-4 py-3 font-bold text-stone-700 disabled:opacity-50"
            >
              {applyingExample ? "套用中…" : "套用範例"}
            </button>
            <a
              href="/staff/special-activities"
              className="rounded-xl border border-pink-700 px-4 py-3 font-bold text-pink-700"
            >
              3 活動頁面設計
            </a>
            <button
              type="button"
              onClick={() => void save("saveActivity")}
              className="rounded-xl border border-pink-700 px-4 py-3 font-bold text-pink-700"
            >
              儲存活動
            </button>
            <button
              type="button"
              onClick={() => void save("startActivity")}
              className="rounded-xl bg-pink-700 px-4 py-3 font-bold text-white"
            >
              4 儲存並開始活動
            </button>
            {draft.id ? (
              <button
                type="button"
                onClick={() => void save("pauseActivity")}
                className="rounded-xl border border-stone-300 px-4 py-3 font-bold text-stone-700"
              >
                暫停活動
              </button>
            ) : null}
          </div>
          <p className="mt-2 text-xs text-stone-500">
            狀態：
            {draft.status === "active" ? "活動進行中" : draft.status === "paused" ? "已暫停" : "草稿"}
            。
          </p>
        </section>

        <section className="grid content-start gap-6">
          <div className="rounded-2xl border border-stone-200 bg-white p-5">
            <h2 className="font-bold text-stone-900">我的活動</h2>
            {activities.length === 0 ? (
              <p className="mt-3 text-sm text-stone-500">還沒有活動。左邊設計一個，儲存後會出現在這裡。</p>
            ) : (
              <ul className="mt-3 grid gap-2">
                {activities.map((activity) => (
                  <li key={activity.id} className="rounded-xl border border-stone-200 p-3 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <span>
                        <b>{activity.name}</b>
                        <span className="block text-xs text-stone-500">
                          {ticketGameLabels[activity.gameType]} · {activity.participation}{activity.designatedProductName ? ` · 指定商品：${activity.designatedProductName}` : ""}{activity.gameType !== "direct" ? ` · ${ticketDrawModeLabels[activity.drawMode ?? "member"]}` : ""}
                        </span>
                        <span className="block text-xs text-stone-500">
                          獎品：
                          {activity.prizes
                            .map((prize) => ticketById.get(prize.ticketId)?.name ?? "票券")
                            .join("、")}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-1 text-xs font-bold ${
                          activity.status === "active"
                            ? "bg-green-100 text-green-800"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {activity.status === "active" ? "進行中" : activity.status === "paused" ? "已暫停" : "草稿"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="mt-2 text-xs font-bold text-pink-700 underline"
                      onClick={() => {
                        setDraft(activity);
                        setDrawActivityId(activity.id);
                      }}
                    >
                      編輯這個活動
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-2xl border border-stone-200 bg-white p-5">
            <h2 className="font-bold text-stone-900">
              {playGameType === "direct" ? "直接發送票券" : "客人付款後玩活動"}
            </h2>
            <p className="mt-1 text-xs text-stone-500">
              {playGameType === "direct"
                ? "不用抽獎，店員選票和會員，確認後直接發到會員票券包。"
                : "先確認客人真的付款，再開始。結果由系統依機率和庫存決定，同一筆付款不能重複玩。"}
            </p>
            <div className="mt-3 grid gap-3">
              <label className={labelClass}>
                活動
                <select
                  className={inputClass}
                  value={drawActivityId}
                  onChange={(e) => {
                    setDrawActivityId(e.target.value);
                    setPlayResult(null);
                    setScratchRevealed(false);
                    setDirectConfirm(false);
                    setDirectReference("");
                    setBoardResult(null);
                    const next = activities.find((activity) => activity.id === e.target.value);
                    setDirectTicketId(next?.prizes[0]?.ticketId ?? "");
                  }}
                >
                  <option value="">請選進行中的活動</option>
                  {activities
                    .filter((activity) => activity.status === "active")
                    .map((activity) => (
                      <option key={activity.id} value={activity.id}>
                        {activity.name}（{ticketGameLabels[activity.gameType]}）
                      </option>
                    ))}
                </select>
              </label>
              <label className={labelClass}>
                會員姓名或電話
                <input
                  className={inputClass}
                  value={memberKey}
                  placeholder="例：杜宜欣 / 0912***616"
                  onChange={(e) => {
                    setMemberKey(e.target.value);
                    setDirectConfirm(false);
                  }}
                />
              </label>

              {playActivity?.gameType === "wheel" ? (
                <div className="grid justify-items-center gap-2 py-2">
                  <div className="text-lg leading-none text-pink-700">▼</div>
                  <div
                    aria-label="轉盤"
                    className="grid h-52 w-52 place-items-center rounded-full border-8 border-pink-700 text-center text-sm font-bold text-stone-900 shadow"
                    style={{
                      transform: `rotate(${wheelRotation}deg)`,
                      transition: playing ? "transform 3s cubic-bezier(0.12, 0.8, 0.08, 1)" : undefined,
                      background: `conic-gradient(${playActivity.prizes
                        .map((prize, index, all) => {
                          const total = all.reduce((sum, item) => sum + item.weight, 0) || 1;
                          const from = all.slice(0, index).reduce((sum, item) => sum + item.weight, 0) / total * 360;
                          const to = from + prize.weight / total * 360;
                          const colors = ["#fbcfe8", "#fde68a", "#bbf7d0", "#bfdbfe", "#e9d5ff", "#fed7aa"];
                          return `${colors[index % colors.length]} ${from}deg ${to}deg`;
                        })
                        .join(", ")})`,
                    }}
                  >
                    <span className="rounded-full bg-white/90 px-3 py-2">
                      {playResult ?? (playing ? "轉動中…" : "轉盤")}
                    </span>
                  </div>
                  <p className="text-xs text-stone-500">
                    {playActivity.prizes.map((prize) => ticketById.get(prize.ticketId)?.name ?? "票券").join(" · ")}
                  </p>
                </div>
              ) : null}

              {playActivity?.gameType === "fortune_board" ? (
                <FortuneBoardPreview
                  key={playActivity.id}
                  prizes={playActivity.prizes.map((prize) => ({
                    name: ticketById.get(prize.ticketId)?.name ?? "獎品票券",
                    weight: prize.weight,
                  }))}
                  specials={playActivity.appearance?.gameStyle.fortuneSpecials ?? null}
                  trial={false}
                  resultPrizeIndex={boardResult?.prizeIndex ?? null}
                  resultJourney={boardResult?.journey ?? null}
                  resultNonce={boardResult?.nonce ?? 0}
                  onAnimationDone={() => boardDoneRef.current?.()}
                  onPositionChange={setBoardPosition}
                  idleStatus="確認付款後按「擲骰子」，結果由系統決定，棋子會走到抽中的格子，連續代抽從上次停留格繼續。"
                />
              ) : null}

              {playActivity?.gameType === "scratch" ? (
                <div className="rounded-2xl border-2 border-dashed border-pink-300 bg-pink-50 p-6 text-center">
                  <p className="text-xs text-stone-500">刮刮樂</p>
                  <p className="mt-2 text-xl font-bold text-pink-700">
                    {scratchRevealed && playResult ? `🎉 ${playResult}` : "？？？"}
                  </p>
                  <p className="mt-1 text-xs text-stone-500">
                    {scratchRevealed ? "已刮開，票券進會員票券包" : "確認付款後，按下面按鈕刮開"}
                  </p>
                </div>
              ) : null}

              {playActivity?.gameType === "direct" ? (
                <>
                  <label className={labelClass}>
                    要發送的票券
                    <select
                      className={inputClass}
                      value={directTicketId}
                      onChange={(e) => {
                        setDirectTicketId(e.target.value);
                        setDirectConfirm(false);
                        setDirectReference("");
                      }}
                    >
                      <option value="">請選票券</option>
                      {playActivity.prizes.map((prize) => (
                        <option key={prize.ticketId} value={prize.ticketId}>
                          {ticketById.get(prize.ticketId)?.name ?? "票券"}
                        </option>
                      ))}
                    </select>
                  </label>
                  {directConfirm ? (
                    <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                      再按一次「確認直接發送」，就會把「{ticketById.get(directTicketId)?.name ?? "票券"}」發給 {memberKey}。
                    </p>
                  ) : null}
                  <button
                    type="button"
                    disabled={playing || !directTicketId}
                    onClick={() => void directSend()}
                    className="rounded-xl bg-pink-700 px-4 py-3 font-bold text-white disabled:opacity-50"
                  >
                    {playing ? "發送中…" : directConfirm ? "確認直接發送" : ticketGameActionLabels.direct}
                  </button>
                </>
              ) : (
                <>
                  <label className={labelClass}>
                    收據編號或付款備註
                    <input
                      className={inputClass}
                      value={paymentReference}
                      placeholder="例：TX-20261211-0001"
                      onChange={(e) => setPaymentReference(e.target.value)}
                    />
                  </label>
                  <label className="flex items-center gap-2 text-sm text-stone-700">
                    <input
                      type="checkbox"
                      checked={paymentConfirmed}
                      onChange={(e) => setPaymentConfirmed(e.target.checked)}
                    />
                    我已確認客人付款完成
                  </label>
                  <button
                    type="button"
                    disabled={playing}
                    onClick={() => void draw()}
                    className="rounded-xl bg-pink-700 px-4 py-3 font-bold text-white disabled:opacity-50"
                  >
                    {playing ? "進行中…" : ticketGameActionLabels[playGameType]}
                  </button>
                </>
              )}
              {playResult && playGameType !== "wheel" && playGameType !== "scratch" && playGameType !== "fortune_board" ? (
                <p className="rounded-xl bg-green-50 px-3 py-2 text-center font-bold text-green-800">
                  🎟 {playResult}
                </p>
              ) : null}
            </div>
          </div>

          <div className="rounded-2xl border border-stone-200 bg-white p-5">
            <h2 className="font-bold text-stone-900">會員票券包（最近發出）</h2>
            {wallet.length === 0 ? (
              <p className="mt-3 text-sm text-stone-500">還沒有發出票券。活動開始、客人抽獎後會出現在這裡。</p>
            ) : (
              <ul className="mt-3 grid gap-2 text-sm">
                {wallet.map((entry) => (
                  <li key={entry.id} className="rounded-lg border border-dashed border-pink-300 bg-pink-50 px-3 py-2">
                    🎟 {ticketById.get(entry.ticket_definition_id)?.name ?? "票券"} · {entry.member_key}
                    <span className="block text-xs text-stone-500">
                      {entry.status === "available" ? "可使用" : entry.status}
                      {entry.remaining_uses != null ? ` · 剩 ${entry.remaining_uses} 次／堂` : ""}
                      {entry.activity_id
                        ? ` · 來源：${ticketGameLabels[activities.find((a) => a.id === entry.activity_id)?.gameType ?? "buy_bag_draw"]}`
                        : ""}
                      {entry.payment_reference && !entry.payment_reference.startsWith("direct:")
                        ? ` · ${entry.payment_reference}`
                        : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-stone-500">
              下一步接結帳核銷：一筆結帳用一張票，退款把票退回票券包。在接好前，不要用新票券算結帳金額。
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}

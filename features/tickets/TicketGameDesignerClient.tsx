"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ticketKindLabels,
  ticketSummary,
  type TicketDefinition,
} from "@/lib/tickets/ticket-definitions";
import {
  prizeProbability,
  ticketGameLabels,
  type TicketGameActivity,
  type TicketGameType,
} from "@/lib/tickets/ticket-game";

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
    startsOn: null,
    endsOn: null,
    prizes: [],
  };
}

export function TicketGameDesignerClient() {
  const [tickets, setTickets] = useState<TicketDefinition[]>([]);
  const [activities, setActivities] = useState<TicketGameActivity[]>([]);
  const [wallet, setWallet] = useState<WalletEntry[]>([]);
  const [setupRequired, setSetupRequired] = useState(false);
  const [draft, setDraft] = useState<TicketGameActivity>(blankActivity);
  const [message, setMessage] = useState("讀取雲端票券中…");
  const [memberKey, setMemberKey] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentConfirmed, setPaymentConfirmed] = useState(false);
  const [drawActivityId, setDrawActivityId] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/staff/tickets", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "讀取失敗");
      setSetupRequired(Boolean(data.setupRequired));
      setTickets(data.tickets ?? []);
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

  async function draw() {
    try {
      const data = await post({
        action: "draw",
        activityId: drawActivityId || draft.id,
        memberKey,
        paymentReference,
        paymentConfirmed,
      });
      setMessage(
        `🎉 ${memberKey} 抽中「${data.ticket.name}」，已經發到會員票券包。結帳核銷下一步接，現在先不要用這張票算錢。`,
      );
      setPaymentConfirmed(false);
      setPaymentReference("");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "抽獎失敗");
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
      <h1 className="text-2xl font-bold text-stone-900">活動遊戲設計區</h1>
      <p className="mt-1 text-sm text-stone-500">
        先在<a className="font-bold text-pink-700 underline" href="/staff/tickets">票券製作器</a>
        做票，再回來設計活動讓客人拿到票券。舊的特殊活動設計還在，不會被換掉。
      </p>
      <p className="mt-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{message}</p>
      {setupRequired ? (
        <p className="mt-2 text-sm text-stone-600">
          雲端表建立前，這頁只能看設計，不能儲存活動或抽獎，也不會改到正在販售的精油／儲值福袋。
        </p>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <h2 className="font-bold text-stone-900">設計一個活動</h2>
          <p className="mt-1 text-xs text-stone-500">用什麼遊戲獲得票券？</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {(Object.keys(ticketGameLabels) as TicketGameType[]).map((gameType) => (
              <button
                key={gameType}
                type="button"
                disabled={gameType !== "buy_bag_draw"}
                onClick={() => setDraft({ ...draft, gameType })}
                className={`rounded-full px-3 py-1.5 text-sm ${
                  draft.gameType === gameType
                    ? "bg-pink-700 font-bold text-white"
                    : "border border-stone-300 text-stone-500 disabled:opacity-50"
                }`}
              >
                {ticketGameLabels[gameType]}
              </button>
            ))}
          </div>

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

          <h3 className="mt-5 font-bold text-stone-900">獎品池（從票券庫選票 + 機率）</h3>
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

          <div className="mt-5 flex flex-wrap gap-2">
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
              儲存並開始活動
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
            。不用再去舊頁面發布、核准、初始化獎池。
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
                          {ticketGameLabels[activity.gameType]} · {activity.participation}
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
            <h2 className="font-bold text-stone-900">客人付款後抽獎</h2>
            <p className="mt-1 text-xs text-stone-500">
              先確認客人真的付款，再抽獎。抽中的票會發到會員票券包，同一筆付款不能重複抽。
            </p>
            <div className="mt-3 grid gap-3">
              <label className={labelClass}>
                活動
                <select
                  className={inputClass}
                  value={drawActivityId}
                  onChange={(e) => setDrawActivityId(e.target.value)}
                >
                  <option value="">請選進行中的活動</option>
                  {activities
                    .filter((activity) => activity.status === "active")
                    .map((activity) => (
                      <option key={activity.id} value={activity.id}>
                        {activity.name}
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
                  onChange={(e) => setMemberKey(e.target.value)}
                />
              </label>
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
                onClick={() => void draw()}
                className="rounded-xl bg-pink-700 px-4 py-3 font-bold text-white"
              >
                馬上抽獎
              </button>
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
                      {entry.payment_reference ? ` · ${entry.payment_reference}` : ""}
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

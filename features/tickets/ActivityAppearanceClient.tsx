"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ticketGameLabels,
  type TicketGameActivity,
  type TicketGameType,
} from "@/lib/tickets/ticket-game";
import {
  appearanceExamples,
  defaultAppearance,
  normalizeAppearance,
  type ActivityAppearance,
} from "@/lib/tickets/ticket-appearance";

const inputClass =
  "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900";
const labelClass = "block text-sm font-medium text-stone-700";
const colorPresets = ["#be123c", "#db2777", "#ea580c", "#15803d", "#0369a1", "#7c3aed", "#886652"];
const emojiPresets = ["🧧", "🎁", "🌸", "🍀", "🎡", "🎟️", "✨", "💝"];

export function ActivityAppearanceClient() {
  const [activities, setActivities] = useState<TicketGameActivity[]>([]);
  const [activityId, setActivityId] = useState("");
  const [appearance, setAppearance] = useState<ActivityAppearance>(() =>
    defaultAppearance("buy_bag_draw"),
  );
  const [setupRequired, setSetupRequired] = useState(false);
  const [appearanceSetupRequired, setAppearanceSetupRequired] = useState(false);
  const [message, setMessage] = useState("讀取活動中…");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  const activity = useMemo(
    () => activities.find((item) => item.id === activityId) ?? null,
    [activities, activityId],
  );
  const gameType: TicketGameType = activity?.gameType ?? "buy_bag_draw";

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/staff/tickets", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "讀取失敗");
      setSetupRequired(Boolean(data.setupRequired));
      setAppearanceSetupRequired(Boolean(data.appearanceSetupRequired));
      const rows: TicketGameActivity[] = data.activities ?? [];
      setActivities(rows);
      setMessage(
        data.setupRequired
          ? data.message
          : data.appearanceSetupRequired
            ? data.appearanceSetupMessage
            : rows.length
              ? "選活動，左邊改、右邊馬上看。改好按儲存外觀。"
              : "還沒有活動。先去活動遊戲設計做一個活動，再回來設計外觀。",
      );
      if (rows.length && !activityId) {
        setActivityId(rows[0].id);
        setAppearance(normalizeAppearance(rows[0].appearance, rows[0].gameType));
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "讀取失敗");
    }
    // 只在第一次載入時自動選第一個活動
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function chooseActivity(id: string) {
    setActivityId(id);
    const next = activities.find((item) => item.id === id);
    if (next) setAppearance(normalizeAppearance(next.appearance, next.gameType));
  }

  function patch(part: Partial<ActivityAppearance>) {
    setAppearance((prev) => ({ ...prev, ...part }));
  }

  function patchStyle(part: Partial<ActivityAppearance["gameStyle"]>) {
    setAppearance((prev) => ({ ...prev, gameStyle: { ...prev.gameStyle, ...part } }));
  }

  async function uploadCover(file: File) {
    if (file.size > 3 * 1024 * 1024) {
      setMessage("封面圖限 3 MB 以內。");
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch("/api/staff/tickets/appearance-media", {
        method: "POST",
        body: form,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "上傳失敗");
      patch({ coverPath: data.path, coverUrl: "" });
      setMessage("封面圖已上傳。按儲存外觀才會存進活動。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "上傳失敗");
    } finally {
      setUploading(false);
    }
  }

  async function save() {
    if (!activity || saving) return;
    setSaving(true);
    try {
      const response = await fetch("/api/staff/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "saveAppearance",
          activityId: activity.id,
          appearance,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (data.appearanceSetupRequired) setAppearanceSetupRequired(true);
        throw new Error(data.error ?? "儲存失敗");
      }
      setActivities((prev) =>
        prev.map((item) => (item.id === data.activity.id ? data.activity : item)),
      );
      setAppearance(normalizeAppearance(data.activity.appearance, data.activity.gameType));
      setMessage(`「${data.activity.name}」外觀已儲存。會員站會用這個外觀顯示。`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "儲存失敗");
    } finally {
      setSaving(false);
    }
  }

  const coverSrc = appearance.coverUrl
    ? appearance.coverUrl
    : appearance.coverPath
      ? `/api/staff/tickets/appearance-media?path=${encodeURIComponent(appearance.coverPath)}`
      : "";

  return (
    <main className="mx-auto max-w-6xl px-4 py-6">
      <h1 className="text-2xl font-bold text-stone-900">外觀設計</h1>
      <p className="mt-1 text-sm text-stone-500">
        第 3 步：選活動設計外觀。活動內容在
        <a className="font-bold text-pink-700 underline" href="/staff/ticket-games">
          活動遊戲設計
        </a>
        。
      </p>
      <p className="mt-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{message}</p>
      {appearanceSetupRequired ? (
        <p className="mt-2 text-sm font-bold text-[#74243a]">
          SQL 未執行前只能預覽，不能儲存外觀。請先在 Finance 執行「活動外觀設計-2026-12-12.sql」。
        </p>
      ) : null}

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="grid gap-4">
            <label className={labelClass}>
              選活動
              <select
                className={inputClass}
                value={activityId}
                onChange={(e) => chooseActivity(e.target.value)}
              >
                <option value="">請選活動</option>
                {activities.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}（{ticketGameLabels[item.gameType]}）
                  </option>
                ))}
              </select>
            </label>

            <div>
              <p className={labelClass}>封面圖</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <label className="cursor-pointer rounded-xl border border-stone-300 px-4 py-2 text-sm font-bold text-stone-700">
                  {uploading ? "上傳中…" : "上傳封面圖"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="sr-only"
                    disabled={uploading || !activity}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadCover(file);
                      e.target.value = "";
                    }}
                  />
                </label>
                {coverSrc ? (
                  <button
                    type="button"
                    className="text-sm text-stone-600 underline"
                    onClick={() => patch({ coverUrl: "", coverPath: "" })}
                  >
                    移除封面圖
                  </button>
                ) : null}
              </div>
              <input
                className={`${inputClass} mt-2`}
                value={appearance.coverUrl}
                placeholder="或貼 https 圖片網址"
                onChange={(e) => patch({ coverUrl: e.target.value, coverPath: "" })}
              />
              <p className="mt-1 text-xs text-stone-500">沒封面圖就顯示下面圖案。</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {emojiPresets.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`封面圖案 ${emoji}`}
                    onClick={() => patch({ coverEmoji: emoji })}
                    className={`rounded-xl px-3 py-2 text-xl ${
                      appearance.coverEmoji === emoji
                        ? "bg-pink-100 ring-2 ring-pink-600"
                        : "border border-stone-200"
                    }`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className={labelClass}>主顏色</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {colorPresets.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`主顏色 ${color}`}
                    onClick={() => patch({ primaryColor: color })}
                    className="h-9 w-9 rounded-full border"
                    style={{ background: color, color: "#fff" }}
                  >
                    {appearance.primaryColor === color ? "✓" : ""}
                  </button>
                ))}
                <input
                  type="color"
                  aria-label="自訂主顏色"
                  value={appearance.primaryColor}
                  onChange={(e) => patch({ primaryColor: e.target.value })}
                />
              </div>
            </div>

            <label className={labelClass}>
              按鈕文字
              <input
                className={inputClass}
                value={appearance.buttonText}
                maxLength={30}
                onChange={(e) => patch({ buttonText: e.target.value })}
              />
            </label>

            <div className="rounded-xl border border-stone-200 p-4">
              <p className="font-bold text-stone-900">
                遊戲樣式（{ticketGameLabels[gameType]}）
              </p>
              {gameType === "buy_bag_draw" ? (
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <label className={labelClass}>
                    福袋圖案
                    <input
                      className={inputClass}
                      value={appearance.gameStyle.bagEmoji}
                      maxLength={8}
                      onChange={(e) => patchStyle({ bagEmoji: e.target.value })}
                    />
                  </label>
                  <label className={labelClass}>
                    福袋底色
                    <input
                      type="color"
                      className="mt-1 block h-10 w-full"
                      value={appearance.gameStyle.bagColor}
                      onChange={(e) => patchStyle({ bagColor: e.target.value })}
                    />
                  </label>
                </div>
              ) : null}
              {gameType === "wheel" ? (
                <div className="mt-3">
                  <p className="text-sm text-stone-600">轉盤顏色（點色塊改色）</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {appearance.gameStyle.wheelColors.map((color, index) => (
                      <input
                        key={index}
                        type="color"
                        aria-label={`轉盤顏色 ${index + 1}`}
                        className="h-10 w-12"
                        value={color}
                        onChange={(e) =>
                          patchStyle({
                            wheelColors: appearance.gameStyle.wheelColors.map((item, i) =>
                              i === index ? e.target.value : item,
                            ),
                          })
                        }
                      />
                    ))}
                  </div>
                </div>
              ) : null}
              {gameType === "scratch" ? (
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <label className={labelClass}>
                    刮刮樂底圖顏色
                    <input
                      type="color"
                      className="mt-1 block h-10 w-full"
                      value={appearance.gameStyle.scratchCoverColor}
                      onChange={(e) => patchStyle({ scratchCoverColor: e.target.value })}
                    />
                  </label>
                  <label className={labelClass}>
                    刮開前文字
                    <input
                      className={inputClass}
                      value={appearance.gameStyle.scratchText}
                      maxLength={20}
                      onChange={(e) => patchStyle({ scratchText: e.target.value })}
                    />
                  </label>
                </div>
              ) : null}
              {gameType === "direct" ? (
                <label className={`${labelClass} mt-3`}>
                  票券圖案
                  <input
                    className={inputClass}
                    value={appearance.gameStyle.directEmoji}
                    maxLength={8}
                    onChange={(e) => patchStyle({ directEmoji: e.target.value })}
                  />
                </label>
              ) : null}
            </div>

            <label className={labelClass}>
              抽中畫面標題
              <input
                className={inputClass}
                value={appearance.winTitle}
                maxLength={40}
                onChange={(e) => patch({ winTitle: e.target.value })}
              />
            </label>
            <label className={labelClass}>
              抽中畫面文字
              <input
                className={inputClass}
                value={appearance.winText}
                maxLength={120}
                onChange={(e) => patch({ winText: e.target.value })}
              />
            </label>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            {appearanceExamples.map((example) => (
              <button
                key={example.id}
                type="button"
                className="rounded-xl border border-stone-300 px-4 py-3 text-sm font-bold text-stone-700"
                onClick={() => {
                  setAppearance({
                    ...example.appearance,
                    coverUrl: appearance.coverUrl,
                    coverPath: appearance.coverPath,
                    buttonText: defaultAppearance(gameType).buttonText,
                  });
                  setMessage(`已套用「${example.title}」，可再改。按儲存外觀才會存。`);
                }}
              >
                套用{example.title}
              </button>
            ))}
            <button
              type="button"
              disabled={!activity || saving || setupRequired || appearanceSetupRequired}
              onClick={() => void save()}
              className="rounded-xl bg-pink-700 px-5 py-3 font-bold text-white disabled:opacity-50"
            >
              {saving ? "儲存中…" : "儲存外觀"}
            </button>
          </div>
          {!activity ? (
            <p className="mt-2 text-xs text-stone-500">先選活動才能儲存外觀。</p>
          ) : null}
        </section>

        <section aria-label="手機即時預覽" className="mx-auto w-full max-w-[360px]">
          <div className="rounded-[36px] border-[8px] border-[#302925] bg-[#fff7ed] p-3 shadow-lg">
            {coverSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={coverSrc}
                alt="活動封面預覽"
                className="aspect-video w-full rounded-t-[27px] object-cover"
              />
            ) : (
              <div
                className="flex aspect-video items-center justify-center rounded-t-[27px] text-6xl"
                style={{ background: appearance.primaryColor }}
              >
                {appearance.coverEmoji}
              </div>
            )}
            <div className="space-y-3 py-3 text-center">
              <h2 className="text-xl font-bold" style={{ color: appearance.primaryColor }}>
                {activity?.name ?? "活動名稱"}
              </h2>
              <p className="px-2 text-sm text-stone-600">
                {activity?.participation ?? "參加方式會顯示在這裡"}
              </p>

              {gameType === "buy_bag_draw" ? (
                <div className="grid grid-cols-3 gap-2 px-1">
                  {Array.from({ length: 9 }, (_, index) => (
                    <div
                      key={index}
                      className="flex aspect-square items-center justify-center rounded-xl text-3xl"
                      style={{ background: appearance.gameStyle.bagColor }}
                    >
                      {appearance.gameStyle.bagEmoji}
                    </div>
                  ))}
                </div>
              ) : null}
              {gameType === "wheel" ? (
                <div
                  aria-label="轉盤預覽"
                  className="mx-auto grid h-52 w-52 place-items-center rounded-full border-8 text-center font-bold"
                  style={{
                    borderColor: appearance.primaryColor,
                    background: `conic-gradient(${appearance.gameStyle.wheelColors
                      .map(
                        (color, index, all) =>
                          `${color} ${(index / all.length) * 360}deg ${((index + 1) / all.length) * 360}deg`,
                      )
                      .join(", ")})`,
                  }}
                >
                  <span className="rounded-full bg-white/90 px-3 py-2">轉盤</span>
                </div>
              ) : null}
              {gameType === "scratch" ? (
                <div
                  className="mx-1 rounded-2xl border-2 border-dashed p-8 text-center font-bold"
                  style={{
                    background: appearance.gameStyle.scratchCoverColor,
                    borderColor: appearance.primaryColor,
                    color: appearance.primaryColor,
                  }}
                >
                  {appearance.gameStyle.scratchText}
                </div>
              ) : null}
              {gameType === "direct" ? (
                <div className="mx-1 rounded-2xl border-2 border-dashed border-pink-300 bg-pink-50 p-6 text-5xl">
                  {appearance.gameStyle.directEmoji}
                </div>
              ) : null}

              <button
                type="button"
                className="w-[calc(100%-8px)] rounded-xl px-4 py-3 font-bold text-white"
                style={{ background: appearance.primaryColor }}
              >
                {appearance.buttonText}
              </button>

              <div className="mx-1 rounded-2xl bg-white p-4">
                <p className="text-xs text-stone-500">抽中畫面預覽</p>
                <p className="mt-1 font-bold" style={{ color: appearance.primaryColor }}>
                  {appearance.winTitle}
                </p>
                <p className="mt-1 text-sm text-stone-600">{appearance.winText}</p>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}

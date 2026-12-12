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
import {
  MAX_LIST_CAROUSEL_SLIDES,
  normalizeListCarousel,
  type ListCarouselSlide,
} from "@/lib/tickets/list-carousel";

const inputClass =
  "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900";
const labelClass = "block text-sm font-medium text-stone-700";
const colorPresets = ["#be123c", "#db2777", "#ea580c", "#15803d", "#0369a1", "#7c3aed", "#886652"];
const emojiPresets = ["🧧", "🎁", "🌸", "🍀", "🎡", "🎟️", "✨", "💝"];
const statusLabels: Record<TicketGameActivity["status"], string> = {
  draft: "草稿",
  active: "進行中",
  paused: "已暫停",
};

/**
 * 活動頁面設計：每個活動自己一頁。
 * 上方 tabs 切換活動，左邊設定、右邊手機即時預覽客人看到的活動頁。
 * 設定存 ticket_game_activities.appearance jsonb；切換活動不丟未存的修改。
 */
export function ActivityAppearanceClient() {
  const [activities, setActivities] = useState<TicketGameActivity[]>([]);
  const [ticketNames, setTicketNames] = useState<Record<string, string>>({});
  const [activityId, setActivityId] = useState("");
  const [drafts, setDrafts] = useState<Record<string, ActivityAppearance>>({});
  const [setupRequired, setSetupRequired] = useState(false);
  const [appearanceSetupRequired, setAppearanceSetupRequired] = useState(false);
  const [message, setMessage] = useState("讀取活動中…");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [carouselSlides, setCarouselSlides] = useState<ListCarouselSlide[]>([]);
  const [carouselSetupRequired, setCarouselSetupRequired] = useState(false);
  const [carouselMessage, setCarouselMessage] = useState("");
  const [carouselSaving, setCarouselSaving] = useState(false);
  const [carouselUploadingId, setCarouselUploadingId] = useState("");

  const activity = useMemo(
    () => activities.find((item) => item.id === activityId) ?? null,
    [activities, activityId],
  );
  const gameType: TicketGameType = activity?.gameType ?? "buy_bag_draw";
  const appearance: ActivityAppearance =
    (activityId ? drafts[activityId] : undefined) ??
    normalizeAppearance(activity?.appearance ?? null, gameType);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/staff/tickets", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "讀取失敗");
      setSetupRequired(Boolean(data.setupRequired));
      setAppearanceSetupRequired(Boolean(data.appearanceSetupRequired));
      setCarouselSetupRequired(Boolean(data.listCarouselSetupRequired));
      setCarouselSlides(normalizeListCarousel(data.listCarousel).slides);
      if (data.listCarouselSetupRequired) setCarouselMessage(data.listCarouselSetupMessage);
      const rows: TicketGameActivity[] = data.activities ?? [];
      setActivities(rows);
      const names: Record<string, string> = {};
      for (const ticket of data.tickets ?? []) {
        if (ticket?.id) names[String(ticket.id)] = String(ticket.name ?? "");
      }
      setTicketNames(names);
      setMessage(
        data.setupRequired
          ? data.message
          : data.appearanceSetupRequired
            ? data.appearanceSetupMessage
            : rows.length
              ? "上方選活動，左邊改、右邊馬上看客人活動頁。改好按儲存活動頁。"
              : "還沒有活動。先去活動遊戲設計做一個活動，再回來設計活動頁。",
      );
      if (rows.length) setActivityId((prev) => prev || rows[0].id);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "讀取失敗");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function setAppearance(next: ActivityAppearance) {
    if (!activityId) return;
    setDrafts((prev) => ({ ...prev, [activityId]: next }));
  }

  function patch(part: Partial<ActivityAppearance>) {
    setAppearance({ ...appearance, ...part });
  }

  function patchStyle(part: Partial<ActivityAppearance["gameStyle"]>) {
    setAppearance({ ...appearance, gameStyle: { ...appearance.gameStyle, ...part } });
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
      setMessage("封面圖已上傳。按儲存活動頁才會存進活動。");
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
      setDrafts((prev) => ({
        ...prev,
        [data.activity.id]: normalizeAppearance(data.activity.appearance, data.activity.gameType),
      }));
      setMessage(`「${data.activity.name}」活動頁已儲存。會員站會用這一頁顯示。`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "儲存失敗");
    } finally {
      setSaving(false);
    }
  }

  function patchSlide(id: string, part: Partial<ListCarouselSlide>) {
    setCarouselSlides((prev) =>
      prev.map((slide) => (slide.id === id ? { ...slide, ...part } : slide)),
    );
  }

  function moveSlide(id: string, direction: -1 | 1) {
    setCarouselSlides((prev) => {
      const index = prev.findIndex((slide) => slide.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  async function uploadSlideImage(slideId: string, file: File) {
    if (file.size > 3 * 1024 * 1024) {
      setCarouselMessage("輪播圖限 3 MB 以內。");
      return;
    }
    setCarouselUploadingId(slideId);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch("/api/staff/tickets/appearance-media", {
        method: "POST",
        body: form,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "上傳失敗");
      patchSlide(slideId, { imagePath: data.path, imageUrl: "" });
      setCarouselMessage("圖片已上傳。按儲存輪播圖才會存。");
    } catch (error) {
      setCarouselMessage(error instanceof Error ? error.message : "上傳失敗");
    } finally {
      setCarouselUploadingId("");
    }
  }

  async function saveCarousel() {
    if (carouselSaving) return;
    setCarouselSaving(true);
    setCarouselMessage("");
    try {
      const response = await fetch("/api/staff/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "saveListCarousel",
          listCarousel: { version: 1, slides: carouselSlides },
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (data.listCarouselSetupRequired) setCarouselSetupRequired(true);
        throw new Error(data.error ?? "儲存失敗");
      }
      setCarouselSlides(normalizeListCarousel(data.listCarousel).slides);
      setCarouselMessage("列表輪播圖已儲存。會員站特殊活動列表上方會顯示。");
    } catch (error) {
      setCarouselMessage(error instanceof Error ? error.message : "儲存失敗");
    } finally {
      setCarouselSaving(false);
    }
  }

  const coverSrc = appearance.coverUrl
    ? appearance.coverUrl
    : appearance.coverPath
      ? `/api/staff/tickets/appearance-media?path=${encodeURIComponent(appearance.coverPath)}`
      : "";
  const prizeNames = (activity?.prizes ?? []).map(
    (prize) => ticketNames[prize.ticketId] || "獎品票券",
  );
  const introText = appearance.introText.trim() || activity?.participation || "活動介紹會顯示在這裡";
  const howToText = appearance.howToText.trim() || activity?.participation || "參加方式會顯示在這裡";

  return (
    <main className="mx-auto max-w-6xl px-4 py-6">
      <h1 className="text-2xl font-bold text-stone-900">活動頁面設計</h1>
      <p className="mt-1 text-sm text-stone-500">
        第 3 步：每個活動自己一頁。活動內容在
        <a className="font-bold text-pink-700 underline" href="/staff/ticket-games">
          活動遊戲設計
        </a>
        。
      </p>
      <p className="mt-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{message}</p>
      {appearanceSetupRequired ? (
        <p className="mt-2 text-sm font-bold text-[#74243a]">
          SQL 未執行前只能預覽，不能儲存活動頁。請先在 Finance 執行「活動外觀設計-2026-12-12.sql」。
        </p>
      ) : null}

      <section className="mt-4 rounded-2xl border border-stone-200 bg-white p-5" aria-label="列表輪播圖">
        <h2 className="text-lg font-bold text-stone-900">列表輪播圖</h2>
        <p className="mt-1 text-sm text-stone-500">
          會員站特殊活動列表最上方的輪播圖。建議尺寸 1200 × 675（16:9），最多 {MAX_LIST_CAROUSEL_SLIDES} 張。
          沒設定時，會員站自動用進行中活動封面輪播。
        </p>
        {carouselSetupRequired ? (
          <p className="mt-2 text-sm font-bold text-[#74243a]">
            SQL 未執行：輪播圖不能儲存，會員站先用活動封面輪播。請先在 Finance 執行「活動列表輪播圖-2026-12-12.sql」。
          </p>
        ) : null}
        <div className="mt-3 grid gap-3">
          {carouselSlides.map((slide, index) => {
            const src = slide.imageUrl
              ? slide.imageUrl
              : slide.imagePath
                ? `/api/staff/tickets/appearance-media?path=${encodeURIComponent(slide.imagePath)}`
                : "";
            return (
              <div key={slide.id} className="rounded-xl border border-stone-200 p-3">
                <div className="flex flex-wrap items-start gap-3">
                  {src ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={src}
                      alt={`第 ${index + 1} 張輪播圖預覽`}
                      className="aspect-[16/9] w-40 rounded-lg object-cover object-center"
                    />
                  ) : (
                    <div className="flex aspect-[16/9] w-40 items-center justify-center rounded-lg bg-stone-100 text-sm text-stone-500">
                      還沒選圖
                    </div>
                  )}
                  <div className="min-w-[220px] flex-1">
                    <p className="text-sm font-bold text-stone-800">第 {index + 1} 張</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <label className="cursor-pointer rounded-xl border border-stone-300 px-3 py-2 text-sm font-bold text-stone-700">
                        {carouselUploadingId === slide.id ? "上傳中…" : "上傳圖片"}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="sr-only"
                          disabled={carouselUploadingId === slide.id}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) void uploadSlideImage(slide.id, file);
                            e.target.value = "";
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="rounded-xl border border-stone-300 px-3 py-2 text-sm font-bold text-stone-700 disabled:opacity-40"
                        disabled={index === 0}
                        onClick={() => moveSlide(slide.id, -1)}
                      >
                        上移
                      </button>
                      <button
                        type="button"
                        className="rounded-xl border border-stone-300 px-3 py-2 text-sm font-bold text-stone-700 disabled:opacity-40"
                        disabled={index === carouselSlides.length - 1}
                        onClick={() => moveSlide(slide.id, 1)}
                      >
                        下移
                      </button>
                      <button
                        type="button"
                        className="rounded-xl border border-red-200 px-3 py-2 text-sm font-bold text-red-700"
                        onClick={() =>
                          setCarouselSlides((prev) => prev.filter((item) => item.id !== slide.id))
                        }
                      >
                        刪除
                      </button>
                    </div>
                    <input
                      className={`${inputClass} mt-2`}
                      value={slide.imageUrl}
                      placeholder="或貼 https 圖片網址（建議 1200 × 675）"
                      onChange={(e) => patchSlide(slide.id, { imageUrl: e.target.value, imagePath: "" })}
                    />
                    <label className={`${labelClass} mt-2`}>
                      點圖連結活動
                      <select
                        className={inputClass}
                        value={slide.activityId ?? ""}
                        onChange={(e) =>
                          patchSlide(slide.id, { activityId: e.target.value || null })
                        }
                      >
                        <option value="">不連結</option>
                        {activities
                          .filter((item) => item.status === "active" || item.id === slide.activityId)
                          .map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                              {item.status !== "active" ? `（${statusLabels[item.status]}）` : ""}
                            </option>
                          ))}
                      </select>
                    </label>
                  </div>
                </div>
              </div>
            );
          })}
          {carouselSlides.length === 0 ? (
            <p className="text-sm text-stone-500">還沒有輪播圖。會員站先用進行中活動封面輪播。</p>
          ) : null}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="rounded-xl border border-stone-300 px-4 py-3 text-sm font-bold text-stone-700 disabled:opacity-40"
            disabled={carouselSlides.length >= MAX_LIST_CAROUSEL_SLIDES}
            onClick={() =>
              setCarouselSlides((prev) => [
                ...prev,
                {
                  id: crypto.randomUUID(),
                  imageUrl: "",
                  imagePath: "",
                  activityId: null,
                },
              ])
            }
          >
            新增輪播圖
          </button>
          <button
            type="button"
            disabled={carouselSaving || setupRequired || carouselSetupRequired}
            onClick={() => void saveCarousel()}
            className="rounded-xl bg-pink-700 px-5 py-3 font-bold text-white disabled:opacity-50"
          >
            {carouselSaving ? "儲存中…" : "儲存輪播圖"}
          </button>
          <p className="text-sm text-stone-600" aria-live="polite">
            {carouselSetupRequired
              ? "SQL 未執行：不能儲存輪播圖。"
              : carouselMessage}
          </p>
        </div>
      </section>

      {activities.length ? (
        <div className="mt-4 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="選活動">
          {activities.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === activityId}
              onClick={() => setActivityId(item.id)}
              className={`shrink-0 rounded-xl px-4 py-2 text-left text-sm font-bold ${
                item.id === activityId
                  ? "bg-pink-700 text-white"
                  : "border border-stone-300 bg-white text-stone-700"
              }`}
            >
              {item.name}
              <span className={`block text-xs font-normal ${item.id === activityId ? "text-pink-100" : "text-stone-500"}`}>
                {ticketGameLabels[item.gameType]}・{statusLabels[item.status]}
                {drafts[item.id] ? "・未儲存" : ""}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="mt-4 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="grid gap-4">
            <div>
              <p className={labelClass}>封面圖</p>
              <p className="mt-1 text-xs text-stone-500">
                建議尺寸 1200 × 675（16:9），比例不對會自動裁切填滿。
              </p>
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
              活動介紹
              <textarea
                className={inputClass}
                value={appearance.introText}
                maxLength={300}
                rows={3}
                placeholder="例：買福袋抽好禮，票券結帳就能用。留空顯示參加方式。"
                onChange={(e) => patch({ introText: e.target.value })}
              />
            </label>
            <label className={labelClass}>
              怎麼參加
              <textarea
                className={inputClass}
                value={appearance.howToText}
                maxLength={300}
                rows={3}
                placeholder="例：到店買福袋，資格會進會員站，再回來抽。留空顯示參加方式。"
                onChange={(e) => patch({ howToText: e.target.value })}
              />
            </label>

            <div>
              <p className={labelClass}>獎品展示</p>
              <div className="mt-1 flex gap-2">
                {(
                  [
                    ["tag", "標籤式"],
                    ["card", "卡片式"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={appearance.prizeDisplay === value}
                    onClick={() => patch({ prizeDisplay: value })}
                    className={`rounded-xl px-4 py-2 text-sm font-bold ${
                      appearance.prizeDisplay === value
                        ? "bg-pink-100 text-pink-800 ring-2 ring-pink-600"
                        : "border border-stone-300 text-stone-700"
                    }`}
                  >
                    {label}
                  </button>
                ))}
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
                <div className="mt-3 grid gap-3">
                  <div className="grid grid-cols-2 gap-3">
                    <label className={labelClass}>
                      刮刮樂底色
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
                  <label className={labelClass}>
                    刮刮樂底圖網址
                    <input
                      className={inputClass}
                      value={appearance.gameStyle.scratchImageUrl}
                      placeholder="貼 https 圖片網址，留空用底色"
                      onChange={(e) => patchStyle({ scratchImageUrl: e.target.value })}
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
                    introText: appearance.introText,
                    howToText: appearance.howToText,
                    buttonText: defaultAppearance(gameType).buttonText,
                  });
                  setMessage(`已套用「${example.title}」，介紹與怎麼參加保留原本文字，可再改。按儲存活動頁才會存。`);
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
              {saving ? "儲存中…" : "儲存活動頁"}
            </button>
          </div>
          <p className="mt-2 text-sm text-stone-600" aria-live="polite">
            {activity
              ? appearanceSetupRequired
                ? "SQL 未執行：只能預覽，不能儲存活動頁。活動設計與結帳不受影響。"
                : message
              : "先選活動才能儲存活動頁。"}
          </p>
        </section>

        <section aria-label="手機即時預覽" className="mx-auto w-full max-w-[360px]">
          <div className="rounded-[36px] border-[8px] border-[#302925] bg-[#fff7ed] p-3 shadow-lg">
            {coverSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={coverSrc}
                alt="活動封面預覽"
                className="aspect-[16/9] w-full rounded-t-[27px] object-cover object-center"
              />
            ) : (
              <div
                className="flex aspect-[16/9] w-full items-center justify-center rounded-t-[27px] text-6xl"
                style={{ background: appearance.primaryColor }}
              >
                {appearance.coverEmoji}
              </div>
            )}
            <div className="space-y-3 py-3 text-center">
              <h2 className="text-xl font-bold" style={{ color: appearance.primaryColor }}>
                {activity?.name ?? "活動名稱"}
              </h2>
              <p className="whitespace-pre-line px-2 text-sm text-stone-600">{introText}</p>

              <div className="px-1 text-left">
                <p className="text-sm font-bold" style={{ color: appearance.primaryColor }}>
                  獎品
                </p>
                {prizeNames.length ? (
                  appearance.prizeDisplay === "card" ? (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {prizeNames.map((name, index) => (
                        <div
                          key={`${name}-${index}`}
                          className="rounded-xl border bg-white p-3 text-center"
                          style={{ borderColor: appearance.primaryColor }}
                        >
                          <p className="text-2xl">🎟️</p>
                          <p className="mt-1 text-sm font-bold text-stone-800">{name}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {prizeNames.map((name, index) => (
                        <span
                          key={`${name}-${index}`}
                          className="rounded-full border bg-white px-3 py-1 text-sm font-bold"
                          style={{ borderColor: appearance.primaryColor, color: appearance.primaryColor }}
                        >
                          {name}
                        </span>
                      ))}
                    </div>
                  )
                ) : (
                  <p className="mt-1 text-sm text-stone-500">獎品會顯示在這裡</p>
                )}
              </div>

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
                  className="mx-1 rounded-2xl border-2 border-dashed bg-cover bg-center p-8 text-center font-bold"
                  style={{
                    backgroundColor: appearance.gameStyle.scratchCoverColor,
                    backgroundImage: appearance.gameStyle.scratchImageUrl
                      ? `url(${appearance.gameStyle.scratchImageUrl})`
                      : undefined,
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

              <p className="text-sm font-bold text-stone-700">你還有 1 次機會（示意）</p>
              <button
                type="button"
                className="w-[calc(100%-8px)] rounded-xl px-4 py-3 font-bold text-white"
                style={{ background: appearance.primaryColor }}
              >
                {appearance.buttonText}
              </button>

              <div className="mx-1 rounded-2xl bg-white p-4 text-left">
                <p className="text-sm font-bold" style={{ color: appearance.primaryColor }}>
                  怎麼參加
                </p>
                <p className="mt-1 whitespace-pre-line text-sm text-stone-600">{howToText}</p>
              </div>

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

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  switchableGameTypes,
  type TicketGameActivity,
  type TicketGameType,
} from "@/lib/tickets/ticket-game";
import {
  appearanceExamples,
  defaultAppearance,
  GAME_BACKGROUND_ACCEPT,
  gameBackgroundMediaKind,
  isKnownDefaultButton,
  normalizeAppearance,
  resolveAppearanceUpload,
  wheelLabelLayout,
  type ActivityAppearance,
} from "@/lib/tickets/ticket-appearance";
import { FortuneBoardPreview } from "./FortuneBoardPreview";
import {
  WHEEL_DIAMETER_RATIO,
  WHEEL_FRAME_CENTER_LEFT,
  WHEEL_FRAME_CENTER_TOP,
  WHEEL_FRAME_IMAGE,
} from "./wheel-frame-asset";
import {
  nextWheelRotation,
  pickWheelTrialIndex,
  wheelSegmentIcon,
} from "@/lib/tickets/wheel-preview";
import {
  assignFortuneTiles,
  estimateFortuneSpecialRates,
  FORTUNE_SPECIAL_PRESENTATION,
  type FortuneSpecialsConfig,
  type FortuneSpecialTileConfig,
} from "@/lib/tickets/fortune-board";
import {
  MAX_LIST_CAROUSEL_SLIDES,
  normalizeListCarousel,
  type ListCarouselSlide,
} from "@/lib/tickets/list-carousel";

const inputClass =
  "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900";
const labelClass = "block text-sm font-medium text-stone-700";
const colorPresets = ["#be123c", "#db2777", "#ea580c", "#15803d", "#0369a1", "#7c3aed", "#886652"];
const emojiPresets = ["🧧", "🎁", "🌸", "🍀", "🎡", "🎟️", "🎲", "✨", "💝"];
const gameSwitchLabels: Record<TicketGameType, string> = {
  buy_bag_draw: "買福袋抽獎",
  wheel: "幸運轉盤",
  scratch: "刮刮樂",
  fortune_board: "好運環遊（大富翁）",
  direct: "直接發送",
};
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
  const [gameDrafts, setGameDrafts] = useState<Record<string, TicketGameType>>({});
  const [setupRequired, setSetupRequired] = useState(false);
  const [appearanceSetupRequired, setAppearanceSetupRequired] = useState(false);
  const [message, setMessage] = useState("讀取活動中…");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadingGameBackground, setUploadingGameBackground] = useState(false);
  const [uploadingWheelBackground, setUploadingWheelBackground] = useState(false);
  const [carouselSlides, setCarouselSlides] = useState<ListCarouselSlide[]>([]);
  const [carouselSetupRequired, setCarouselSetupRequired] = useState(false);
  const [carouselMessage, setCarouselMessage] = useState("");
  const [carouselSaving, setCarouselSaving] = useState(false);
  const [carouselUploadingId, setCarouselUploadingId] = useState("");
  // 遊戲區背景媒體讀不到（網址失效／影片格式不支援）時退回預設卡片底色，不留破圖。
  const [failedGameBackgroundSrc, setFailedGameBackgroundSrc] = useState("");

  const activity = useMemo(
    () => activities.find((item) => item.id === activityId) ?? null,
    [activities, activityId],
  );
  // 遊戲樣式以未儲存的切換草稿為準，右邊預覽即時變；儲存才寫回活動。
  const gameType: TicketGameType =
    (activityId ? gameDrafts[activityId] : undefined) ??
    activity?.gameType ??
    "buy_bag_draw";
  const gameChanged = Boolean(activity && gameType !== activity.gameType);
  // 儲值活動也能切換遊戲樣式；只有直接發送維持原玩法。
  const canSwitchGame = Boolean(activity && activity.gameType !== "direct");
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

  function patchSpecials(part: Partial<FortuneSpecialsConfig>) {
    patchStyle({
      fortuneSpecials: { ...appearance.gameStyle.fortuneSpecials, ...part },
    });
  }

  function patchSpecialTile(
    type: FortuneSpecialTileConfig["type"],
    part: Partial<FortuneSpecialTileConfig>,
  ) {
    const specials = appearance.gameStyle.fortuneSpecials;
    patchSpecials({
      tiles: specials.tiles.map((tile) => {
        if (tile.type !== type) return tile;
        const next = { ...tile, ...part };
        // 步數改了、標籤／橫幅還是舊的預設寫法時，自動跟著改，
        // 店家自訂過的文字不動。
        if (part.steps != null && part.steps !== tile.steps) {
          if (type === "forward" || type === "back") {
            const verb = type === "forward" ? "前進" : "後退";
            const arrow = type === "forward" ? "➡️" : "⬅️";
            if (tile.label === `${verb}${tile.steps}格`) next.label = `${verb}${part.steps}格`;
            if (tile.banner === `${arrow} ${verb} ${tile.steps} 格！`)
              next.banner = `${arrow} ${verb} ${part.steps} 格！`;
          }
          if (type === "plane" && tile.banner === `✈️ 搭飛機往前 ${tile.steps} 格！`)
            next.banner = `✈️ 搭飛機往前 ${part.steps} 格！`;
        }
        return next;
      }),
    });
  }

  function switchGame(next: TicketGameType) {
    if (!activity || next === gameType) return;
    setGameDrafts((prev) => ({ ...prev, [activity.id]: next }));
    // 舊遊戲的預設按鈕文字跟著換新遊戲；店家自訂文字保留。
    // 福袋圖案／轉盤顏色／刮刮底圖都留在 gameStyle，切回來還在。
    if (isKnownDefaultButton(appearance.buttonText)) {
      setAppearance({ ...appearance, buttonText: defaultAppearance(next).buttonText });
    }
    setMessage(
      activity.status === "active"
        ? `已切換成「${gameSwitchLabels[next]}」（未儲存）。活動進行中：儲存後，已發未抽的資格會改用新遊戲抽同一獎品池，資格不會不見，也不會重複抽。${activity.topUpAmount ? "儲值級距與已收款金額不變。" : ""}`
        : `已切換成「${gameSwitchLabels[next]}」（未儲存），右邊預覽已更新。按儲存活動頁才會存。${activity.topUpAmount ? "儲值購買後用這個遊戲抽獎。" : ""}`,
    );
  }

  async function uploadAppearanceImage(
    file: File,
    kind: "cover" | "gameBackground" | "wheelBackground",
  ) {
    const label =
      kind === "cover" ? "封面圖" : kind === "gameBackground" ? "遊戲區背景圖" : "輪盤背景圖";
    if (kind === "gameBackground") {
      // 遊戲區背景支援動態媒體：影片 mp4/webm 10 MB、gif/webp 5 MB、png/jpg 3 MB。
      const resolved = resolveAppearanceUpload({ type: file.type, name: file.name }, true);
      if (!resolved) {
        setMessage("遊戲區背景圖限 png／jpg／webp／gif／mp4／webm。");
        return;
      }
      if (file.size > resolved.maxBytes) {
        setMessage(
          "遊戲區背景圖太大：影片限 10 MB、gif／webp 限 5 MB、png／jpg 限 3 MB 以內。",
        );
        return;
      }
      setUploadingGameBackground(true);
      try {
        // 先跟後台拿 signed upload URL，再直傳 Supabase Storage：
        // 10 MB 影片經 Vercel 函式轉傳會被平台 body 上限（約 4.5 MB）擋下。
        const signResponse = await fetch("/api/staff/tickets/appearance-media", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "gameBackground",
            fileName: file.name,
            mimeType: file.type,
            size: file.size,
          }),
        });
        const signData = await signResponse.json();
        if (!signResponse.ok) throw new Error(signData.error ?? "上傳失敗");
        const uploadForm = new FormData();
        uploadForm.append("cacheControl", "3600");
        // 部分手機選影片時 file.type 是空的，補上後台解析的 mime，storage 才存對種類。
        uploadForm.append(
          "",
          file.type === signData.mimeType
            ? file
            : new File([file], file.name, { type: signData.mimeType }),
        );
        const uploadResponse = await fetch(signData.signedUrl, {
          method: "PUT",
          headers: { "x-upsert": "false" },
          body: uploadForm,
        });
        if (!uploadResponse.ok) {
          const detail = await uploadResponse
            .json()
            .then((data) => data?.message ?? data?.error ?? "")
            .catch(() => "");
          throw new Error(
            detail
              ? `上傳失敗（${detail}）。先用圖片／影片網址，儲存外觀不受影響。`
              : "上傳失敗。先用圖片／影片網址，儲存外觀不受影響。",
          );
        }
        patch({ gameBackgroundPath: signData.path, gameBackgroundUrl: "" });
        setMessage(`${label}已上傳，右邊預覽已更新。按儲存活動頁才會存進活動。`);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "上傳失敗");
      } finally {
        setUploadingGameBackground(false);
      }
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setMessage(`${label}限 3 MB 以內。`);
      return;
    }
    if (kind === "cover") setUploading(true);
    else setUploadingWheelBackground(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch("/api/staff/tickets/appearance-media", {
        method: "POST",
        body: form,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "上傳失敗");
      if (kind === "cover") patch({ coverPath: data.path, coverUrl: "" });
      else patch({ wheelBackgroundPath: data.path, wheelBackgroundUrl: "" });
      setMessage(`${label}已上傳，右邊預覽已更新。按儲存活動頁才會存進活動。`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "上傳失敗");
    } finally {
      if (kind === "cover") setUploading(false);
      else setUploadingWheelBackground(false);
    }
  }

  async function save() {
    if (!activity || saving) return;
    if (gameChanged && activity.status === "active") {
      const ok = window.confirm(
        `活動進行中，要把遊戲樣式換成「${gameSwitchLabels[gameType]}」嗎？\n\n已發未抽的資格會改用新遊戲抽同一獎品池，資格不會不見，也不會重複抽。${activity.topUpAmount ? "\n儲值級距、已收款金額與折扣票餘額都不變。" : ""}`,
      );
      if (!ok) return;
    }
    setSaving(true);
    try {
      // 全頁背景圖已移除設定介面與預覽套用；appearance 仍帶著已儲存的
      // backgroundUrl／backgroundPath 原值一起送回，不刪除舊資料，
      // 也不清空封面、顏色、遊戲區／輪盤背景等其他欄位。
      const response = await fetch("/api/staff/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "saveAppearance",
          activityId: activity.id,
          appearance,
          gameType,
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
      setGameDrafts((prev) => {
        const next = { ...prev };
        delete next[data.activity.id];
        return next;
      });
      setMessage(
        `「${data.activity.name}」活動頁已儲存，會員站會用「${gameSwitchLabels[data.activity.gameType as TicketGameType]}」顯示。已發未抽的資格用新遊戲抽同一獎品池。`,
      );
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
  const gameBackgroundSrc = appearance.gameBackgroundUrl
    ? appearance.gameBackgroundUrl
    : appearance.gameBackgroundPath
      ? `/api/staff/tickets/appearance-media?path=${encodeURIComponent(appearance.gameBackgroundPath)}`
      : "";
  const gameBackgroundKind = gameBackgroundMediaKind(gameBackgroundSrc);
  const showGameBackground =
    Boolean(gameBackgroundSrc) && failedGameBackgroundSrc !== gameBackgroundSrc;
  const wheelBackgroundSrc = appearance.wheelBackgroundUrl
    ? appearance.wheelBackgroundUrl
    : appearance.wheelBackgroundPath
      ? `/api/staff/tickets/appearance-media?path=${encodeURIComponent(appearance.wheelBackgroundPath)}`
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
                {gameSwitchLabels[gameDrafts[item.id] ?? item.gameType]}・{statusLabels[item.status]}
                {drafts[item.id] ||
                (gameDrafts[item.id] && gameDrafts[item.id] !== item.gameType)
                  ? "・未儲存"
                  : ""}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="mt-4 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="grid gap-4">
            <div className="rounded-xl border border-stone-200 p-4">
              <p className="font-bold text-stone-900">遊戲樣式</p>
              {canSwitchGame ? (
                <>
                  <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="切換遊戲樣式">
                    {switchableGameTypes.map((value) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={gameType === value}
                        onClick={() => switchGame(value)}
                        className={`max-w-full whitespace-normal break-words rounded-xl px-4 py-2 text-center text-sm font-bold ${
                          gameType === value
                            ? "bg-pink-100 text-pink-800 ring-2 ring-pink-600"
                            : "border border-stone-300 text-stone-700"
                        }`}
                      >
                        {gameSwitchLabels[value]}
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-sm text-stone-600">
                    切換後右邊預覽馬上變，獎品池不變。儲存後會員站顯示新遊戲；
                    已發未抽的資格改用新遊戲抽同一獎品池，資格不會不見。
                    {activity?.topUpAmount
                      ? `這是儲值活動（儲值 NT$${activity.topUpAmount.toLocaleString("zh-TW")}）：客人儲值購買後，用選定的遊戲抽獎；儲值金額與獎品池不變。`
                      : ""}
                  </p>
                  {gameChanged && activity?.status === "active" ? (
                    <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm font-bold text-amber-900">
                      活動進行中：儲存時會再確認一次。
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="mt-2 text-sm text-stone-600">
                  {activity?.gameType === "direct"
                    ? "直接發送活動維持原玩法，不能切換遊戲樣式。"
                    : "先選活動才能切換遊戲樣式。"}
                </p>
              )}
            </div>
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
                      if (file) void uploadAppearanceImage(file, "cover");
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
              <p className={labelClass}>遊戲區背景圖（遊戲大區塊底圖）</p>
              <p className="mt-1 text-xs text-stone-500">
                鋪滿轉盤／福袋／刮刮樂／好運環遊棋盤所在那一整塊的底圖，跟下面輪盤背景圖不同，
                兩張分開設定、互不影響。建議尺寸 1080 × 1080（正方形），會裁切填滿遊戲區，
                上面加半透明遮罩確保文字清楚。沒設定就用預設卡片底色。
                可上傳動態背景：gif／動態 webp（5 MB 以內）、mp4／webm 影片（10 MB 以內，
                建議短片循環、無聲）；靜態 png／jpg 限 3 MB。
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <label className="cursor-pointer rounded-xl border border-stone-300 px-4 py-2 text-sm font-bold text-stone-700">
                  {uploadingGameBackground ? "上傳中…" : "上傳遊戲區背景圖"}
                  <input
                    type="file"
                    accept={GAME_BACKGROUND_ACCEPT}
                    className="sr-only"
                    disabled={uploadingGameBackground || !activity}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadAppearanceImage(file, "gameBackground");
                      e.target.value = "";
                    }}
                  />
                </label>
                {gameBackgroundSrc ? (
                  <>
                    {gameBackgroundKind === "video" ? (
                      <video
                        src={gameBackgroundSrc}
                        muted
                        loop
                        autoPlay
                        playsInline
                        aria-label="遊戲區背景影片預覽"
                        className="h-12 w-12 rounded-lg object-cover"
                      />
                    ) : (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={gameBackgroundSrc}
                        alt="遊戲區背景圖預覽"
                        className="h-12 w-12 rounded-lg object-cover"
                      />
                    )}
                    <button
                      type="button"
                      className="text-sm text-stone-600 underline"
                      onClick={() => patch({ gameBackgroundUrl: "", gameBackgroundPath: "" })}
                    >
                      移除遊戲區背景圖
                    </button>
                  </>
                ) : null}
              </div>
              <input
                className={`${inputClass} mt-2`}
                value={appearance.gameBackgroundUrl}
                placeholder="或貼 https 網址：圖片／gif／webp／mp4／webm（建議 1080 × 1080）"
                onChange={(e) =>
                  patch({ gameBackgroundUrl: e.target.value, gameBackgroundPath: "" })
                }
              />
            </div>

            {gameType === "wheel" ? (
              <div>
                <p className={labelClass}>輪盤背景圖（轉盤圓形內底圖）</p>
                <p className="mt-1 text-xs text-stone-500">
                  只顯示在轉盤圓形裡面，跟上面遊戲區背景圖不同，兩張分開設定、互不影響。
                  建議尺寸 1024 × 1024（正方形），
                  會裁成圓形；獎品格粉彩半透明疊在上面，獎品文字保持清楚。
                  沒設定就用粉彩獎品格。切換其他遊戲時這張圖會保留，切回轉盤還在。
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <label className="cursor-pointer rounded-xl border border-stone-300 px-4 py-2 text-sm font-bold text-stone-700">
                    {uploadingWheelBackground ? "上傳中…" : "上傳輪盤背景圖"}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="sr-only"
                      disabled={uploadingWheelBackground || !activity}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void uploadAppearanceImage(file, "wheelBackground");
                        e.target.value = "";
                      }}
                    />
                  </label>
                  {wheelBackgroundSrc ? (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={wheelBackgroundSrc}
                        alt="輪盤背景圖預覽"
                        className="h-12 w-12 rounded-full object-cover"
                      />
                      <button
                        type="button"
                        className="text-sm text-stone-600 underline"
                        onClick={() => patch({ wheelBackgroundUrl: "", wheelBackgroundPath: "" })}
                      >
                        移除輪盤背景圖
                      </button>
                    </>
                  ) : null}
                </div>
                <input
                  className={`${inputClass} mt-2`}
                  value={appearance.wheelBackgroundUrl}
                  placeholder="或貼 https 圖片網址（建議 1024 × 1024）"
                  onChange={(e) =>
                    patch({ wheelBackgroundUrl: e.target.value, wheelBackgroundPath: "" })
                  }
                />
              </div>
            ) : null}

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
                {gameSwitchLabels[gameType]}樣式
              </p>
              {gameType === "wheel" ? (
                <p className="mt-2 text-sm text-stone-600">
                  幸運轉盤是森林木框轉盤：藤蔓木框、葉子指針在正上方、粉彩獎品格，
                  格數、獎品名稱與顏色依獎品池與上方設定。右邊手機預覽可以按
                  「開始轉盤」試玩，試玩不會真的抽獎、不扣資格；遊戲區、輪盤兩種
                  背景圖在上方分別上傳。
                </p>
              ) : null}
              {gameType === "fortune_board" ? (
                <div className="mt-2 grid gap-3">
                  <p className="text-sm text-stone-600">
                    療癒森林好運環遊：正方形 20 格棋盤，格子依獎品池自動排（常見獎品多格、
                    最稀有獎品是金色大獎格），客人擲兩顆骰子走棋，停在哪格抽中哪格；
                    停在機會／命運格會翻牌揭曉。右邊手機預覽可以按「擲骰子」試玩，
                    試玩不會真的抽獎。按鈕文字在上方改，預設「擲骰子」。
                  </p>
                  {(() => {
                    const specials = appearance.gameStyle.fortuneSpecials;
                    const boardTiles = assignFortuneTiles(
                      (activity?.prizes ?? []).map((prize) => ({
                        name: ticketNames[prize.ticketId] || "獎品票券",
                        weight: prize.weight,
                      })),
                    );
                    const goldIndex = boardTiles.findIndex((tile) => tile.isGrandPrize);
                    const prizeNameAt = (index: number) => {
                      const tile = boardTiles[index];
                      if (!tile || tile.prizeIndex == null) return "角落格";
                      return prizeNames[tile.prizeIndex] || "獎品票券";
                    };
                    const enabledIndices = specials.tiles
                      .filter((tile) => tile.enabled)
                      .map((tile) => tile.index);
                    const rates = estimateFortuneSpecialRates({
                      tiles: boardTiles,
                      prizes: (activity?.prizes ?? []).map((prize) => ({
                        name: ticketNames[prize.ticketId] || "獎品票券",
                        weight: prize.weight,
                      })),
                      specials,
                    });
                    const duplicateIndex = enabledIndices.some(
                      (index, i) => enabledIndices.indexOf(index) !== i,
                    );
                    return (
                      <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-3">
                        <label className="flex items-start gap-2 text-sm font-bold text-stone-900">
                          <input
                            type="checkbox"
                            className="mt-0.5 h-4 w-4"
                            checked={specials.enabled}
                            onChange={(e) => patchSpecials({ enabled: e.target.checked })}
                          />
                          <span>
                            開啟特殊格（前進／搭飛機／獎勵x2／後退／終點大獎）
                            <span className="block text-xs font-normal text-stone-600">
                              每個活動自己開關，預設關閉。開啟後客人擲骰子停到特殊格會跳橫幅並連鎖移動，
                              最後停的格子就是抽中的獎品，位置跨抽保留、不回起點。獎品機率與資格不變。
                            </span>
                          </span>
                        </label>
                        {specials.enabled ? (
                          <div className="mt-3 grid gap-3">
                            <label className={labelClass}>
                              連鎖上限（最多連續觸發幾次特殊格，1–6）
                              <input
                                type="number"
                                min={1}
                                max={6}
                                className={inputClass}
                                value={specials.chainLimit}
                                onChange={(e) =>
                                  patchSpecials({ chainLimit: Number(e.target.value) || 6 })
                                }
                              />
                            </label>
                            {specials.tiles.map((tile) => (
                              <div
                                key={tile.type}
                                className="rounded-lg border border-stone-200 bg-white p-3"
                              >
                                <label className="flex items-center gap-2 text-sm font-bold text-stone-900">
                                  <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={tile.enabled}
                                    onChange={(e) =>
                                      patchSpecialTile(tile.type, { enabled: e.target.checked })
                                    }
                                  />
                                  {FORTUNE_SPECIAL_PRESENTATION[tile.type].emoji} {tile.label}
                                  <span className="text-xs font-normal text-stone-500">
                                    第 {tile.index} 格，底下獎品：{prizeNameAt(tile.index)}
                                    {tile.index === goldIndex
                                      ? "（注意：這格同時是金色大獎格，抽中大獎時以終點大獎為準）"
                                      : ""}
                                  </span>
                                </label>
                                {tile.enabled ? (
                                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                                    <label className={labelClass}>
                                      格號（1–19，不可放角落 0、5、10、15）
                                      <input
                                        type="number"
                                        min={1}
                                        max={19}
                                        className={inputClass}
                                        value={tile.index}
                                        onChange={(e) =>
                                          patchSpecialTile(tile.type, {
                                            index: Number(e.target.value) || tile.index,
                                          })
                                        }
                                      />
                                    </label>
                                    {tile.type !== "double" ? (
                                      <label className={labelClass}>
                                        移動步數（1–12）
                                        <input
                                          type="number"
                                          min={1}
                                          max={12}
                                          className={inputClass}
                                          value={tile.steps}
                                          onChange={(e) =>
                                            patchSpecialTile(tile.type, {
                                              steps: Number(e.target.value) || tile.steps,
                                            })
                                          }
                                        />
                                      </label>
                                    ) : (
                                      <p className="text-xs leading-5 text-stone-600">
                                        停到或連鎖到這格，抽中的票券發兩份（同一個資格、庫存扣 2 張；
                                        庫存只剩 1 張時不會觸發 x2）。
                                        {activity?.topUpAmount
                                          ? "這是儲值活動：x2 不會觸發，儲值本金不會變兩倍，建議關閉獎勵x2。"
                                          : ""}
                                      </p>
                                    )}
                                    <label className={labelClass}>
                                      格子標籤
                                      <input
                                        className={inputClass}
                                        maxLength={12}
                                        value={tile.label}
                                        onChange={(e) =>
                                          patchSpecialTile(tile.type, { label: e.target.value })
                                        }
                                      />
                                    </label>
                                    <label className={labelClass}>
                                      橫幅文字
                                      <input
                                        className={inputClass}
                                        maxLength={30}
                                        value={tile.banner}
                                        onChange={(e) =>
                                          patchSpecialTile(tile.type, { banner: e.target.value })
                                        }
                                      />
                                    </label>
                                  </div>
                                ) : null}
                              </div>
                            ))}
                            <div className="rounded-lg border border-stone-200 bg-white p-3">
                              <label className="flex items-center gap-2 text-sm font-bold text-stone-900">
                                <input
                                  type="checkbox"
                                  className="h-4 w-4"
                                  checked={specials.grand.enabled}
                                  onChange={(e) =>
                                    patchSpecials({
                                      grand: { ...specials.grand, enabled: e.target.checked },
                                    })
                                  }
                                />
                                👑 {specials.grand.label}
                                <span className="text-xs font-normal text-stone-500">
                                  最稀有獎品的金色大獎格（目前第 {goldIndex} 格，底下獎品：
                                  {prizeNameAt(goldIndex)}），抽中大獎停在金格時跳橫幅
                                </span>
                              </label>
                              {specials.grand.enabled ? (
                                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                                  <label className={labelClass}>
                                    格子標籤
                                    <input
                                      className={inputClass}
                                      maxLength={12}
                                      value={specials.grand.label}
                                      onChange={(e) =>
                                        patchSpecials({
                                          grand: { ...specials.grand, label: e.target.value },
                                        })
                                      }
                                    />
                                  </label>
                                  <label className={labelClass}>
                                    橫幅文字
                                    <input
                                      className={inputClass}
                                      maxLength={30}
                                      value={specials.grand.banner}
                                      onChange={(e) =>
                                        patchSpecials({
                                          grand: { ...specials.grand, banner: e.target.value },
                                        })
                                      }
                                    />
                                  </label>
                                </div>
                              ) : null}
                            </div>
                            {duplicateIndex ? (
                              <p className="text-sm font-bold text-red-700">
                                有兩個特殊格放在同一格，請改格號再儲存。
                              </p>
                            ) : null}
                            <p className="text-xs leading-5 text-stone-600">
                              估算觸發率（依目前獎品池）：約 {Math.round(rates.anySpecialRate * 100)}%
                              抽獎會觸發特殊格，其中約 {Math.round(rates.doubleRate * 100)}%
                              會獎勵 x2 發兩份票。實際比例依客人停留位置與庫存略有不同。
                            </p>
                            <p className="text-xs leading-5 text-stone-600">
                              右邊預覽下方有「試玩特殊格」按鈕，點了直接踩到該格看連鎖。
                              預設格號會連鎖：前進第 3 格 → 搭飛機第 6 格 → 終點大獎金格。
                              改完按下方「儲存活動頁」才會存到這個活動。
                            </p>
                          </div>
                        ) : null}
                      </div>
                    );
                  })()}
                </div>
              ) : null}
              {gameType === "buy_bag_draw" ? (
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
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
                      className="mt-1 block h-10 w-16"
                      value={appearance.gameStyle.bagColor}
                      onChange={(e) => patchStyle({ bagColor: e.target.value })}
                    />
                  </label>
                </div>
              ) : null}
              {gameType === "scratch" ? (
                <div className="mt-2 grid gap-3">
                  <label className={labelClass}>
                    刮刮樂文字
                    <input
                      className={inputClass}
                      value={appearance.gameStyle.scratchText}
                      maxLength={20}
                      onChange={(e) => patchStyle({ scratchText: e.target.value })}
                    />
                  </label>
                  <label className={labelClass}>
                    刮刮樂底圖網址（https，留空用底色）
                    <input
                      className={inputClass}
                      value={appearance.gameStyle.scratchImageUrl}
                      placeholder="https://…"
                      onChange={(e) => patchStyle({ scratchImageUrl: e.target.value })}
                    />
                  </label>
                  <label className={labelClass}>
                    刮刮樂底色
                    <input
                      type="color"
                      className="mt-1 block h-10 w-16"
                      value={appearance.gameStyle.scratchCoverColor}
                      onChange={(e) => patchStyle({ scratchCoverColor: e.target.value })}
                    />
                  </label>
                </div>
              ) : null}
              {gameType === "direct" ? (
                <label className={`${labelClass} mt-2`}>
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
                    backgroundUrl: appearance.backgroundUrl,
                    backgroundPath: appearance.backgroundPath,
                    gameBackgroundUrl: appearance.gameBackgroundUrl,
                    gameBackgroundPath: appearance.gameBackgroundPath,
                    wheelBackgroundUrl: appearance.wheelBackgroundUrl,
                    wheelBackgroundPath: appearance.wheelBackgroundPath,
                    introText: appearance.introText,
                    howToText: appearance.howToText,
                    gameStyle: {
                      ...example.appearance.gameStyle,
                      fortuneSpecials: appearance.gameStyle.fortuneSpecials,
                    },
                    buttonText: defaultAppearance(gameType).buttonText,
                  });
                  setMessage(`已套用「${example.title}」，封面、遊戲區與輪盤背景圖、介紹與怎麼參加保留原本設定。按儲存活動頁才會存。`);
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
          <p className="mb-2 text-center text-sm font-bold text-stone-600">
            手機即時預覽（客人看到的活動頁）
          </p>
          <div className="overflow-hidden rounded-[36px] border-[8px] border-[#302925] shadow-lg">
            <div
              className="bg-cover bg-center p-3"
              style={{
                backgroundImage:
                  "linear-gradient(180deg, #fdf6ec 0%, #f3f7ec 55%, #faf5ed 100%)",
              }}
            >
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
                  style={{ background: appearance.gameStyle.bagColor }}
                >
                  {appearance.coverEmoji}
                </div>
              )}
              <div className="space-y-3 rounded-b-[27px] bg-white/85 py-3 text-center backdrop-blur">
                <h2 className="px-2 text-xl font-bold" style={{ color: appearance.primaryColor }}>
                  {activity?.name ?? "活動名稱"}
                </h2>
                <p className="whitespace-pre-line px-3 text-sm text-stone-600">{introText}</p>

                <div className="px-3 text-left">
                  <p className="text-sm font-bold" style={{ color: appearance.primaryColor }}>
                    可能抽中的票券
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

                <div
                  className="relative mx-3 overflow-hidden rounded-3xl px-3 py-4"
                  style={{
                    backgroundColor: showGameBackground
                      ? undefined
                      : "rgba(255,255,255,.55)",
                  }}
                  aria-label="遊戲區預覽"
                >
                {/* 遊戲區背景：mp4/webm 用影片（靜音循環自動播）、gif/webp/靜態圖用 img；
                    讀不到就退回預設卡片底色。半透明遮罩確保文字清楚。 */}
                {showGameBackground && gameBackgroundKind === "video" ? (
                  <video
                    key={gameBackgroundSrc}
                    src={gameBackgroundSrc}
                    muted
                    loop
                    autoPlay
                    playsInline
                    aria-hidden="true"
                    onError={() => setFailedGameBackgroundSrc(gameBackgroundSrc)}
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                ) : showGameBackground ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    key={gameBackgroundSrc}
                    src={gameBackgroundSrc}
                    alt=""
                    aria-hidden="true"
                    onError={() => setFailedGameBackgroundSrc(gameBackgroundSrc)}
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                ) : null}
                {showGameBackground ? (
                  <div
                    aria-hidden="true"
                    className="absolute inset-0"
                    style={{
                      background:
                        "linear-gradient(180deg, rgba(255,251,243,.55), rgba(250,245,237,.68))",
                    }}
                  />
                ) : null}
                <div className="relative space-y-3">
                <p
                  className="mx-auto w-fit rounded-full px-5 py-1.5 text-sm font-bold text-white"
                  style={{
                    background:
                      gameType === "wheel"
                        ? "linear-gradient(90deg,#b91c1c,#dc2626,#b91c1c)"
                        : gameType === "fortune_board"
                          ? "#1e4a3a"
                          : appearance.primaryColor,
                    border:
                      gameType === "wheel" || gameType === "fortune_board"
                        ? "2px solid #fbbf24"
                        : undefined,
                  }}
                >
                  你有 1 次機會（示意）
                </p>

                {gameType === "buy_bag_draw" ? (
                  <div
                    className="mx-auto flex h-44 w-40 items-center justify-center text-7xl"
                    style={{
                      background: appearance.gameStyle.bagColor,
                      borderRadius: "46% 46% 52% 52% / 38% 38% 58% 58%",
                    }}
                    aria-label="福袋預覽"
                  >
                    {appearance.gameStyle.bagEmoji}
                  </div>
                ) : null}
                {gameType === "wheel" ? (
                  <ForestWheelPreview
                    // 切換活動就重新掛載：試玩轉盤回到起點，不帶著上一個
                    // 活動停留的角度；同一活動內連續試玩則從上次停格繼續轉。
                    key={activityId || "wheel-preview"}
                    prizeNames={prizeNames.length ? prizeNames : ["獎品一", "獎品二", "獎品三", "獎品四", "獎品五", "獎品六", "獎品七", "獎品八"]}
                    prizeWeights={
                      prizeNames.length
                        ? (activity?.prizes ?? []).map((prize) => prize.weight)
                        : []
                    }
                    colors={appearance.gameStyle.wheelColors}
                    backgroundSrc={wheelBackgroundSrc}
                    buttonText={appearance.buttonText}
                    winTitle={appearance.winTitle}
                    winText={appearance.winText}
                  />
                ) : null}
                {gameType === "fortune_board" ? (
                  <FortuneBoardPreview
                    // 切換活動就重新掛載：試玩精靈回到起點，不帶著上一個
                    // 活動停留的格子；同一活動內連續試玩則從上次停留格繼續。
                    key={activityId || "fortune-board-preview"}
                    prizes={(activity?.prizes ?? []).map((prize) => ({
                      name: ticketNames[prize.ticketId] || "獎品票券",
                      weight: prize.weight,
                    }))}
                    buttonText={appearance.buttonText}
                    specials={appearance.gameStyle.fortuneSpecials}
                  />
                ) : null}
                {gameType === "scratch" ? (
                  <div
                    className="rounded-2xl border-2 border-dashed bg-cover bg-center p-8 text-center font-bold"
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
                  <div className="rounded-2xl border-2 border-dashed border-pink-300 bg-pink-50 p-6 text-5xl">
                    {appearance.gameStyle.directEmoji}
                  </div>
                ) : null}

                {/* 好運環遊／幸運轉盤的按鈕在遊戲區裡（可試玩），下方不再重複一顆。 */}
                {gameType === "fortune_board" || gameType === "wheel" ? null : (
                <button
                  type="button"
                  className="w-full rounded-full px-4 py-3.5 font-bold text-white"
                  style={{
                    background:
                      gameType === "wheel"
                        ? "linear-gradient(180deg,#ef4444,#b91c1c)"
                        : appearance.primaryColor,
                    border: gameType === "wheel" ? "2px solid #fbbf24" : undefined,
                  }}
                >
                  {appearance.buttonText}
                </button>
                )}
                </div>
                </div>

                <div className="mx-3 rounded-2xl bg-white/90 p-4 text-left">
                  <p className="text-sm font-bold" style={{ color: appearance.primaryColor }}>
                    怎麼參加
                  </p>
                  <p className="mt-1 whitespace-pre-line text-sm text-stone-600">{howToText}</p>
                </div>
                <div className="mx-3 rounded-2xl bg-white/90 p-4">
                  <p className="text-xs text-stone-500">抽中畫面預覽</p>
                  <p className="mt-1 font-bold" style={{ color: appearance.primaryColor }}>
                    {appearance.winTitle}
                  </p>
                  <p className="mt-1 text-sm text-stone-600">{appearance.winText}</p>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}

/**
 * 後台預覽用幸運轉盤（Jun 核准 demo：森林木框＋葉子指針＋粉彩獎品格）。
 * 框圖對齊定案：圓心 49.16% / 47.79%、轉盤直徑 = 框寬 68.8%，
 * 葉子指針尖端正對圓心正上方，停格時中獎格中心停在指針下。
 *
 * 格數／名稱／圖示／顏色依真實獎品池與外觀設定即時顯示；
 * 按中心「抽獎」或下方按鈕立刻開始試玩轉動（依獎品池權重模擬停格），
 * 結果卡停住不自動消失，按「確認」關掉後才能再轉。試玩只演動畫：
 * 不打任何 API、不真的抽獎、不發票、不扣資格，獎品池與資格邏輯不動。
 */
function ForestWheelPreview({
  prizeNames,
  prizeWeights,
  colors,
  backgroundSrc,
  buttonText,
  winTitle,
  winText,
}: {
  prizeNames: string[];
  prizeWeights: number[];
  colors: string[];
  backgroundSrc: string;
  buttonText: string;
  winTitle: string;
  winText: string;
}) {
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [winName, setWinName] = useState("");
  const [confettiSeed, setConfettiSeed] = useState(0);
  const [status, setStatus] = useState("點抽獎開始試玩");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const awaitingConfirm = Boolean(winName);
  const segment = 360 / prizeNames.length;
  // 獎品池被編輯（格數／名稱／權重變了）就回起點，不帶著舊停格對新格子。
  const poolSignature = `${prizeNames.join("\u0001")}|${prizeWeights.join(",")}`;
  const lastPoolSignature = useRef(poolSignature);
  useEffect(() => {
    if (lastPoolSignature.current === poolSignature) return;
    lastPoolSignature.current = poolSignature;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setRotation(0);
    setSpinning(false);
    setWinName("");
    setStatus("點抽獎開始試玩");
  }, [poolSignature]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  // 有輪盤背景圖：獎品格改粉彩半透明疊在圖上；沒設定維持原本粉彩格。
  const segmentColor = (color: string) => {
    if (!backgroundSrc) return color;
    const hex = color.replace("#", "");
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return color;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return `rgba(${r}, ${g}, ${b}, 0.55)`;
  };
  const spin = () => {
    if (spinning || awaitingConfirm || !prizeNames.length) return;
    // 按下去立刻轉：先切狀態與角度，停格計算只是純函式不卡畫面。
    const winIndex = pickWheelTrialIndex(prizeWeights);
    setSpinning(true);
    setStatus("轉盤轉動中…");
    setRotation((current) =>
      nextWheelRotation(current, winIndex, prizeNames.length),
    );
    timer.current = setTimeout(() => {
      timer.current = null;
      setSpinning(false);
      setWinName(prizeNames[winIndex] ?? "獎品票券");
      setStatus(`停在「${prizeNames[winIndex] ?? "獎品票券"}」`);
      setConfettiSeed((seed) => seed + 1);
    }, 5350);
  };
  const confirmWin = () => {
    setWinName("");
    setStatus("還可以再試玩一次");
  };
  // 轉盤直徑佔舞台寬的比例（cqw 以舞台寬為 100），字級／距離都跟著縮放。
  const wheelCqw = WHEEL_DIAMETER_RATIO * 100;
  return (
    <div aria-label="幸運轉盤預覽">
      <style>{`
        @keyframes wheel-preview-pop { from { transform: scale(.7); opacity: 0; } }
        @keyframes wheel-preview-confetti {
          to { transform: translateY(340px) rotate(720deg); opacity: .2; }
        }
      `}</style>
      <div
        className="relative mx-auto w-full max-w-[340px]"
        style={{ containerType: "inline-size" }}
      >
        <div className="relative aspect-square w-full">
          <div
            className="absolute rounded-full"
            style={{
              left: WHEEL_FRAME_CENTER_LEFT,
              top: WHEEL_FRAME_CENTER_TOP,
              width: `${wheelCqw}%`,
              height: `${wheelCqw}%`,
              transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
              transition: spinning
                ? "transform 5.2s cubic-bezier(.12,.8,.08,1)"
                : undefined,
              willChange: "transform",
              boxShadow:
                "inset 0 0 0 4px rgba(255,255,255,.65), 0 6px 24px rgba(0,0,0,.25)",
              backgroundImage: backgroundSrc
                ? `conic-gradient(${prizeNames
                    .map(
                      (_, index) =>
                        `${segmentColor(colors[index % colors.length])} ${index * segment}deg ${(index + 1) * segment}deg`,
                    )
                    .join(", ")}), url("${backgroundSrc.replace(/["\\]/g, "")}")`
                : `conic-gradient(${prizeNames
                    .map(
                      (_, index) =>
                        `${colors[index % colors.length]} ${index * segment}deg ${(index + 1) * segment}deg`,
                    )
                    .join(", ")})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
          >
            {prizeNames.map((name, index) => {
              // 文字中心落在格中心線上、距圓心每格相同，長名均衡換行／縮字級，
              // 白暈確保背景圖上可讀；圖示在文字外側近框緣（格太多就不放圖示）。
              const layout = wheelLabelLayout(name, index, prizeNames.length);
              return (
                <span key={`${name}-${index}`}>
                  {prizeNames.length <= 12 ? (
                    <span
                      aria-hidden="true"
                      className="absolute left-1/2 top-1/2 text-center"
                      style={{
                        fontSize: `${wheelCqw * 0.052}cqw`,
                        lineHeight: 1,
                        transform: `translate(-50%, -50%) rotate(${layout.angleDeg}deg) translateY(${-wheelCqw * 0.442}cqw)`,
                      }}
                    >
                      {wheelSegmentIcon(index)}
                    </span>
                  ) : null}
                  <span
                    className="absolute left-1/2 top-1/2 text-center font-extrabold text-stone-800"
                    style={{
                      width: `${wheelCqw * layout.widthRatio}cqw`,
                      fontSize: `${wheelCqw * layout.fontSizeRatio}cqw`,
                      letterSpacing: ".02em",
                      lineHeight: 1.3,
                      textShadow:
                        "0 1px 0 rgba(255,255,255,.9), 0 -1px 0 rgba(255,255,255,.9), 1px 0 0 rgba(255,255,255,.9), -1px 0 0 rgba(255,255,255,.9), 0 0 6px rgba(255,255,255,.85)",
                      transform: `translate(-50%, -50%) rotate(${layout.angleDeg}deg) translateY(${-wheelCqw * layout.radiusRatio}cqw)`,
                    }}
                  >
                    {layout.lines.map((line, lineIndex) => (
                      <span key={lineIndex} className="block whitespace-nowrap">
                        {line}
                      </span>
                    ))}
                  </span>
                </span>
              );
            })}
          </div>
          {/* Jun 的森林木框疊在轉盤上：葉子指針在正上方，框不擋點擊。 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={WHEEL_FRAME_IMAGE}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{ filter: "drop-shadow(0 10px 18px rgba(40,25,5,.35))" }}
          />
          <button
            type="button"
            onClick={spin}
            disabled={spinning || awaitingConfirm}
            aria-label="試玩轉盤"
            className="absolute z-10 grid aspect-square w-[23%] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-4 border-[#e8bd63] font-black tracking-[2px] text-[#7a3d12] disabled:opacity-70"
            style={{
              left: WHEEL_FRAME_CENTER_LEFT,
              top: WHEEL_FRAME_CENTER_TOP,
              fontSize: "5.2cqw",
              background:
                "radial-gradient(circle at 35% 30%, #fff6d8, #f3cf7a 55%, #d99a35)",
              boxShadow:
                "0 6px 16px rgba(80,50,5,.4), inset 0 2px 6px #fff",
            }}
          >
            抽獎
          </button>
          {confettiSeed && awaitingConfirm ? (
            <div
              key={confettiSeed}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-[15] overflow-hidden"
            >
              {Array.from({ length: 48 }, (_, i) => (
                <i
                  key={i}
                  className="absolute top-[-20px] block h-[14px] w-[9px]"
                  style={{
                    left: `${(i * 37) % 100}%`,
                    background: ["#ff7d9c", "#f3cf7a", "#8fce7a", "#7ab8e8", "#c99ae8"][i % 5],
                    animation: `wheel-preview-confetti 2.6s ease-in ${(i % 10) * 0.05}s forwards`,
                  }}
                />
              ))}
            </div>
          ) : null}
          {awaitingConfirm ? (
            <div className="absolute inset-0 z-20 grid place-items-center bg-[rgba(35,45,30,.55)] p-5">
              <div
                className="w-full max-w-[300px] rounded-3xl bg-[#fffaf0] px-6 py-6 text-center text-[#5b3a1a] shadow-2xl"
                style={{ animation: "wheel-preview-pop .35s cubic-bezier(.2,1.6,.4,1)" }}
                role="dialog"
                aria-label="試玩結果"
              >
                <p className="text-5xl" aria-hidden="true">🎁</p>
                <p className="mt-2 text-lg font-black">{winTitle || "恭喜中獎！"}</p>
                <p className="mt-3 rounded-2xl border-2 border-dashed border-[#d9a84e] bg-[#fff3f6] px-3 py-3 text-xl font-black text-[#a33b5e]">
                  🎟️ {winName}
                </p>
                <p className="mt-3 text-sm text-stone-600">
                  {winText || "票券已放進我的票券"}
                </p>
                <p className="mt-1 text-xs text-stone-500">
                  試玩結果，不會真的發票或扣資格。
                </p>
                <button
                  type="button"
                  onClick={confirmWin}
                  className="mt-4 w-full rounded-full px-4 py-3 font-black text-white"
                  style={{ background: "linear-gradient(#ff7d9c,#e83e6b)" }}
                >
                  確認
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <button
        type="button"
        onClick={spin}
        disabled={spinning || awaitingConfirm}
        className="mt-2 w-full rounded-full px-4 py-3.5 font-black tracking-[4px] text-white disabled:opacity-55"
        style={{
          background: "linear-gradient(#ff7d9c,#e83e6b)",
          boxShadow: "0 8px 20px rgba(160,30,70,.45)",
        }}
      >
        {spinning ? "轉動中…" : awaitingConfirm ? "先確認結果" : buttonText || "開始轉盤"}
      </button>
      <p className="mt-2 min-h-6 text-center text-sm font-bold text-stone-700" aria-live="polite">
        {status}
      </p>
      <p className="text-center text-xs text-stone-500">
        試玩預覽：按了只會演動畫，不會真的抽獎、不會發票、也不扣資格。
      </p>
    </div>
  );
}

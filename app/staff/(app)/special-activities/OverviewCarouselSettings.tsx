"use client";

import { useEffect, useRef, useState } from "react";
import ActivityCoverCarousel from "./ActivityCoverCarousel";
import CoverSlidesEditor from "./CoverSlidesEditor";
import styles from "./activity-cover-carousel.module.css";

type Slide = { path: string; activityId: string | null };
type Settings = { draft: { slides: Slide[]; seconds: number }; revision: string | null; published_at: string | null };
const endpoint = "/api/staff/special-activities/overview-carousel";
const mediaUrl = (path: string) => "/api/staff/special-activities/media?path=" + encodeURIComponent(path);

export default function OverviewCarouselSettings({ activities }: {
  activities: { id: string; title: string; status: string }[];
}) {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [slides, setSlides] = useState<Slide[]>([]);
  const [seconds, setSeconds] = useState(5);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState(false);
  const lock = useRef(false);
  const available = activities.filter(activity => activity.status === "published");

  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        if (controller.signal.aborted) return;
        setSaved(result);
        setSlides(result.draft.slides);
        setSeconds(result.draft.seconds);
      })
      .catch(() => { if (!controller.signal.aborted) setNotice("無法讀取總覽輪播，請重新整理。"); });
    return () => controller.abort();
  }, []);

  async function save(action: "save" | "publish") {
    if (!saved || lock.current || uploading) return;
    lock.current = true;
    setSaving(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slides, seconds, revision: saved.revision, action }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "輪播設定儲存失敗");
      setSaved(result);
      setNotice(action === "publish" ? "總覽輪播已發布。" : "草稿已儲存，會員頁仍顯示已發布版本。");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "輪播設定儲存失敗");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  return (
    <details className="space-y-3 rounded-2xl border border-[#dfd1c5] bg-[#faf5ed] p-4">
      <summary className="cursor-pointer font-semibold text-[#81152f]">總覽頁輪播設定</summary>
      {saved ? <>
        <CoverSlidesEditor overview images={slides.map(slide => slide.path)} seconds={seconds} cover="" disabled={saving || uploading}
          mediaUrl={mediaUrl} onSeconds={setSeconds} onNotice={setNotice} onUploading={setUploading}
          onImages={(paths, replacement) => setSlides(current => paths.map(path => ({
            path, activityId: current.find(slide => slide.path === (replacement?.to === path ? replacement.from : path))?.activityId ?? null,
          })))}
          renderTarget={(path, index) => {
            const target = slides[index].activityId;
            return <label className="flex basis-full flex-wrap items-center gap-2 text-xs">
              第 {index + 1} 張連結
              <select aria-label={`第 ${index + 1} 張活動連結`} className="min-w-0 max-w-full rounded-lg border bg-white p-2" value={target ?? ""}
                onChange={event => {
                  const activityId = event.target.value || null;
                  setSlides(current => current.map(slide => slide.path === path ? { ...slide, activityId } : slide));
                }}>
                <option value="">無連結</option>
                {target && !available.some(activity => activity.id === target) && <option value={target} disabled>連結已不可用，請改選</option>}
                {available.map(activity => <option key={activity.id} value={activity.id}>{activity.title}</option>)}
              </select>
            </label>;
          }}
        />
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-lg border px-3 py-2" onClick={() => setPreview(!preview)}>{preview ? "收起手機預覽" : "手機預覽總覽輪播"}</button>
          <button type="button" className="rounded-lg border px-3 py-2 disabled:opacity-50" disabled={saving || uploading} onClick={() => void save("save")}>儲存總覽草稿</button>
          <button type="button" className="rounded-lg bg-[#81152f] px-3 py-2 text-white disabled:opacity-50" disabled={saving || uploading} onClick={() => void save("publish")}>發布總覽輪播</button>
        </div>
        {preview && <div className="mx-auto max-w-[390px] overflow-hidden rounded-2xl border-4 border-[#40202a] bg-[#faf5ed]">
          {slides.length ? <div className={styles.overviewPreview}><ActivityCoverCarousel key={slides.map(slide => slide.path).join(",")}
            images={slides.map(slide => mediaUrl(slide.path))} seconds={seconds > 0 && seconds <= 60 ? seconds : 5} label="總覽輪播手機預覽" /></div>
            : <p className="p-4 text-sm">沒有圖片時，會員總覽不顯示輪播。</p>}
        </div>}
        <p className="text-xs">{saved.published_at ? `最近發布 ${new Date(saved.published_at).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })}` : "尚未發布"}</p>
      </> : !notice && <p role="status">讀取中…</p>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
    </details>
  );
}

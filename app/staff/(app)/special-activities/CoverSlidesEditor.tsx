"use client";

import { useRef, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Upload } from "lucide-react";

const limit = 10;
const imageTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"];

async function uploadImage(file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch("/api/staff/special-activities/media", { method: "POST", body: form });
  const result = await response.json();
  if (!response.ok || typeof result.path !== "string") throw new Error(result.error || "圖片上傳失敗");
  return result.path as string;
}

export default function CoverSlidesEditor({ images, seconds, cover, disabled, mediaUrl,
  onImages, onSeconds, onNotice, onUploading, overview = false, renderTarget }: {
  images: string[];
  seconds: number;
  cover: string;
  disabled: boolean;
  mediaUrl: (path: string) => string;
  onImages: (images: string[], replacement?: { from: string; to: string }) => void;
  overview?: boolean;
  renderTarget?: (path: string, index: number) => ReactNode;
  onSeconds: (seconds: number) => void;
  onNotice: (notice: string) => void;
  onUploading: (uploading: boolean) => void;
}) {
  const uploading = useRef(false);
  const atLimit = images.length >= limit;

  async function upload(files: File[], replace?: number) {
    if (disabled || uploading.current || !files.length) return;
    if (replace === undefined && images.length + files.length > limit) {
      onNotice("輪播最多可放 10 張圖片。");
      return;
    }
    if (files.some(file => !imageTypes.includes(file.type) || file.size < 1 || file.size > 3 * 1024 * 1024)) {
      onNotice("請選擇 PNG、JPG、WebP 或 GIF，每張不得超過 3 MB。");
      return;
    }
    uploading.current = true;
    onUploading(true);
    const next = [...images];
    try {
      for (const file of files) {
        const path = await uploadImage(file);
        if (replace === undefined) next.push(path);
        else next[replace] = path;
      }
      onImages(next, replace === undefined ? undefined : { from: images[replace], to: next[replace] });
      onNotice("輪播圖片已上傳，儲存並發布後會同步到會員頁。");
    } catch (error) {
      if (replace === undefined && next.length > images.length) onImages(next);
      onNotice(error instanceof Error ? error.message : "圖片上傳失敗，請重試。");
    } finally {
      uploading.current = false;
      onUploading(false);
    }
  }

  function move(index: number, delta: number) {
    const next = [...images];
    const adjacent = index + delta;
    [next[index], next[adjacent]] = [next[adjacent], next[index]];
    onImages(next);
  }

  return (
    <fieldset className="space-y-3 rounded-xl border border-[#dfd1c5] p-3" disabled={disabled}>
      <legend className="px-1 font-semibold">{overview ? "總覽圖片" : "封面輪播圖片"}</legend>
      <p className="text-xs">{images.length} / 10 張 · 每張最多 3 MB。{overview ? "建議使用 16:9 圖片。" : "未設定輪播時會顯示原封面。"}</p>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        自動切換秒數
        <input type="number" min={1} max={60} step={1} value={seconds || ""} onChange={e => onSeconds(Number(e.target.value))}
          className="w-20 rounded-lg border border-[#dfd1c5] bg-white px-2 py-1" />
      </label>
      <ol className="space-y-2">
        {images.map((path, index) => (
          <li key={path} className="flex flex-wrap items-center gap-2 rounded-lg border border-[#dfd1c5] p-2">
            <img src={mediaUrl(path)} alt={`輪播第 ${index + 1} 張`} className="h-14 w-20 rounded object-cover" />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button type="button" disabled={index === 0} onClick={() => move(index, -1)}
                className="rounded border p-2 disabled:opacity-40" aria-label={`上移第 ${index + 1} 張`}><ArrowUp size={14} /></button>
              <button type="button" disabled={index === images.length - 1} onClick={() => move(index, 1)}
                className="rounded border p-2 disabled:opacity-40" aria-label={`下移第 ${index + 1} 張`}><ArrowDown size={14} /></button>
              <label className="cursor-pointer rounded border p-2 focus-within:outline">更換
                <input aria-label={`更換第 ${index + 1} 張`} className="sr-only" type="file" accept={imageTypes.join(",")} onChange={e => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void upload([file], index);
                }} />
              </label>
              <button type="button" onClick={() => onImages(images.filter((_, i) => i !== index))}
                aria-label={`移除第 ${index + 1} 張`} className="rounded border p-2">移除</button>
            </div>
            {renderTarget?.(path, index)}
          </li>
        ))}
      </ol>
      {!atLimit && (
        <div className="flex flex-wrap gap-2 text-sm">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border p-2 focus-within:outline">
            <Upload size={16} /> 新增圖片
            <input aria-label="新增輪播圖片" className="sr-only" type="file" multiple accept={imageTypes.join(",")} onChange={e => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void upload(files);
            }} />
          </label>
          {cover && !images.includes(cover) && (
            <button type="button" className="rounded-lg border p-2" onClick={() => onImages([...images, cover])}>加入原封面</button>
          )}
        </div>
      )}
    </fieldset>
  );
}

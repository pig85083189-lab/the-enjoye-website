"use client";

import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from "react";

type Entry = {
  revision: string;
  draft_title: string;
  draft_html: string;
  published_draft_revision: string | null;
  published_at: string | null;
};
type Media = { id: string; url: string; content_type: string; alt_text: string };
type Mode = "visual" | "html" | "mobile" | "desktop";

const panel = "min-w-0 space-y-3 rounded-2xl border border-[#C9AA70] bg-[#FAF5ED] p-4 text-[#4f362f]";
const button = "min-h-11 rounded-lg border border-[#C9AA70] bg-white px-3 text-sm font-medium text-[#81152F] disabled:opacity-50";
const primary = "min-h-11 rounded-lg bg-[#81152F] px-4 text-sm font-semibold text-white disabled:opacity-50";
const field = "w-full rounded-lg border border-[#C9AA70] bg-white p-2";
const imageTypes = "image/jpeg,image/png,image/webp,image/gif";
const mediaApi = "/api/staff/course-cms/media";

const frameHead = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https://bfzquejrtgqzzarhkiya.supabase.co; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<style>body{margin:16px;color:#4f362f;background:#fffaf2;font:16px/1.7 sans-serif;overflow-wrap:anywhere}
img{display:block;max-width:100%;height:auto;margin-block:12px}a{color:#81152F}h1,h2,h3{color:#81152F}</style></head><body>`;
const frameSource = (html: string) => frameHead + html + "</body></html>";

async function json(url: string, init?: RequestInit) {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (response.status === 413) throw Error("檔案過大，請縮小後再上傳。");
  const payload = await response.json();
  if (!response.ok) throw Error(payload.error || "暫時無法完成，請重試。");
  return payload;
}

function imageNode(src: string, alt: string) {
  const image = document.createElement("img");
  image.src = src;
  image.alt = alt;
  image.loading = "lazy";
  return image;
}

function imageTemplate(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template;
}

export default function ActivityIntroductionEditor({ activityId }: { activityId: string }) {
  const endpoint = "/api/staff/special-activities/introduction?activity=" + encodeURIComponent(activityId);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [title, setTitle] = useState("");
  const [html, setHtml] = useState("");
  const [mode, setMode] = useState<Mode>("html");
  const [frame, setFrame] = useState("");
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [media, setMedia] = useState<Media[] | null>(null);
  const [replacement, setReplacement] = useState<number | null>(null);
  const editor = useRef<HTMLIFrameElement>(null);
  const source = useRef<HTMLTextAreaElement>(null);
  const selected = useRef<Range | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const dirty = title !== (entry?.draft_title ?? "") || html !== (entry?.draft_html ?? "");
  const isPreview = mode === "mobile" || mode === "desktop";
  const images = typeof document !== "undefined" ? [...imageTemplate(html).content.querySelectorAll("img")] : [];

  useEffect(() => {
    const abort = new AbortController();
    void json(endpoint, { signal: abort.signal }).then(({ entry: stored }) => {
      if (abort.signal.aborted) return;
      setEntry(stored);
      setTitle(stored?.draft_title ?? "");
      setHtml(stored?.draft_html ?? "");
      setLoaded(true);
    }).catch(failure => {
      if (!abort.signal.aborted) setError(String(failure.message ?? failure));
    }).finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [endpoint]);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "暫時無法完成，請重試。");
    } finally {
      setBusy(false);
    }
  }

  function post(body: object) {
    return json(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }

  async function switchMode(next: Mode) {
    if (next === mode) return;
    if (next === "html") { setMode(next); return; }
    if (isPreview && next !== "visual") { setMode(next); return; }
    await run(async () => {
      const safe = await post({ action: "preview", html });
      setFrame(safe.html);
      selected.current = null;
      setMode(next);
    });
  }

  async function save(action: "save" | "publish") {
    await run(async () => {
      const result = await post({ action, revision: entry?.revision ?? null, title, html });
      setEntry(result.entry);
      setTitle(result.entry.draft_title);
      setHtml(result.entry.draft_html);
      if (action === "save") {
        setMode("html");
        setNotice("已儲存活動介紹草稿。");
      } else {
        setNotice("活動介紹已發布。");
      }
    });
  }

  function command(name: string, value?: string) {
    const doc = editor.current?.contentDocument;
    if (!doc) return;
    editor.current?.contentWindow?.focus();
    if (selected.current && doc.body.contains(selected.current.commonAncestorContainer)) {
      const selection = doc.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(selected.current);
    }
    doc.execCommand(name, false, value);
    setHtml(doc.body.innerHTML);
  }

  function applyImage(url: string, alt: string) {
    const image = imageNode(url, alt);
    if (replacement !== null) {
      const template = imageTemplate(html);
      template.content.querySelectorAll("img")[replacement]?.replaceWith(image);
      setHtml(template.innerHTML);
      setMode("html");
      setReplacement(null);
    } else if (mode === "visual") {
      command("insertHTML", image.outerHTML);
    } else {
      const start = source.current?.selectionStart ?? html.length;
      const end = source.current?.selectionEnd ?? html.length;
      setHtml(html.slice(0, start) + image.outerHTML + html.slice(end));
      setMode("html");
    }
  }

  async function uploadImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await run(async () => {
      if (!imageTypes.split(",").includes(file.type)) throw Error("請選擇 JPEG、PNG、WebP 或 GIF 圖片。");
      if (file.size > 4 * 1024 * 1024) throw Error("請將圖片縮小至 4 MB 以內再上傳。");
      const payload = new FormData();
      payload.set("file", file);
      payload.set("alt", file.name);
      const result = await json(mediaApi, { method: "POST", body: payload });
      applyImage(result.url, result.alt ?? "");
      setNotice("已將圖片加入文章。");
    });
  }

  const status = !entry?.published_at ? (entry ? "草稿 · 尚未發布" : "尚未設定")
    : entry.published_draft_revision !== entry.revision ? "已發布 · 另有待發布草稿" : "已發布";
  const visualCommands = [
    ["H1", "formatBlock", "h1"], ["H2", "formatBlock", "h2"], ["段落", "formatBlock", "p"],
    ["粗體", "bold"], ["靠左", "justifyLeft"], ["置中", "justifyCenter"], ["靠右", "justifyRight"],
    ["項目符號", "insertUnorderedList"], ["編號清單", "insertOrderedList"],
  ];

  return <section className={panel} aria-label="活動介紹設定">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-xl font-semibold text-[#81152F]">活動介紹設定</h2>
      <span className="rounded-full bg-[#EBDBB8] px-3 py-1 text-sm text-[#81152F]">{loaded ? status : "讀取中"}</span>
    </div>
    {entry?.published_at && <p className="text-sm">上次發布 {new Date(entry.published_at).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })}</p>}
    {loaded && <fieldset disabled={busy} className="min-w-0 space-y-3">
      <label className="block text-sm">介紹區塊標題
        <input className={field} value={title} maxLength={120} onChange={event => setTitle(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        {([["html","HTML 原始碼"],["visual","視覺化編輯"],["mobile","手機預覽"],["desktop","桌機預覽"]] as const)
          .map(([key,label]) => <button type="button" key={key} className={mode === key ? primary : button}
            aria-pressed={mode === key} onClick={() => void switchMode(key)}>{label}</button>)}
      </div>
      {!isPreview && <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => { setReplacement(null); upload.current?.click(); }}>上傳並插入圖片</button>
        <input ref={upload} type="file" className="sr-only" aria-label="上傳活動介紹圖片" accept={imageTypes}
          onChange={event => void uploadImage(event)} />
        <button type="button" className={button} aria-expanded={Boolean(media)} onClick={() => {
          setReplacement(null);
          if (media) setMedia(null);
          else void run(async () => setMedia((await json(mediaApi)).media.filter((item: Media) => imageTypes.split(",").includes(item.content_type))));
        }}>{media ? "收合素材庫" : "開啟課程 CMS 素材庫"}</button>
      </div>}
      {!isPreview && media && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {media.map(item => <button type="button" key={item.id} className={button} onClick={() => applyImage(item.url, item.alt_text)}>
          <img src={item.url} alt={item.alt_text || "素材圖片"} className="h-20 w-full object-contain" />插入圖片
        </button>)}
        {media.length === 0 && <p>素材庫目前沒有圖片。</p>}
      </div>}
      {!isPreview && images.length > 0 && <details className="rounded-lg border border-[#C9AA70] p-2">
        <summary className="cursor-pointer text-sm">管理文章圖片（{images.length} 張）</summary>
        {images.map((image, index) => <div key={index} className="flex flex-wrap items-center gap-2 p-1">
          <span className="min-w-0 break-all text-sm">{image.alt || "圖片 " + (index + 1)}</span>
          <button type="button" className={button} onClick={() => { setReplacement(index); upload.current?.click(); }}>更換第 {index + 1} 張</button>
          <button type="button" className={button} onClick={() => {
            const template = imageTemplate(html);
            template.content.querySelectorAll("img")[index]?.remove();
            setHtml(template.innerHTML);
            setMode("html");
          }}>移除第 {index + 1} 張</button>
        </div>)}
      </details>}
      {mode === "html" && <label className="block text-sm">文章 HTML
        <textarea ref={source} className={field + " font-mono"} rows={12} spellCheck={false}
          value={html} maxLength={150000} onChange={event => setHtml(event.target.value)} />
      </label>}
      {mode === "visual" && <>
        <div className="flex flex-wrap items-center gap-2">
          {visualCommands.map(([label, op, value]) => <button key={label} type="button" className={button}
            onMouseDown={event => event.preventDefault()} onClick={() => command(op, value)}>{label}</button>)}
          <label className="text-sm">文字大小 <select className={button} defaultValue="3"
            onChange={event => command("fontSize", event.target.value)}>
            <option value="1">12 px</option><option value="3">16 px</option><option value="5">24 px</option><option value="6">32 px</option><option value="7">48 px</option>
          </select></label>
          <label className="text-sm">文字顏色 <input type="color" defaultValue="#81152F"
            onChange={event => command("foreColor", event.target.value)} /></label>
          <button type="button" className={button} onMouseDown={event => event.preventDefault()} onClick={() => {
            const address = window.prompt("輸入 HTTPS 連結");
            if (address && /^https:\/\//i.test(address)) command("createLink", address);
          }}>插入超連結</button>
        </div>
        <iframe ref={editor} title="活動介紹視覺化編輯" sandbox="allow-same-origin" className="h-80 w-full rounded-lg border border-[#C9AA70]"
          srcDoc={frameSource(frame)} onLoad={() => {
            const doc = editor.current?.contentDocument;
            if (!doc) return;
            doc.designMode = "on";
            doc.addEventListener("input", () => setHtml(doc.body.innerHTML));
            doc.addEventListener("selectionchange", () => {
              const selection = doc.getSelection();
              if (selection?.rangeCount) selected.current = selection.getRangeAt(0).cloneRange();
            });
            doc.addEventListener("click", event => {
              if ((event.target as Element | null)?.closest?.("a")) event.preventDefault();
            });
          }} />
      </>}
      {isPreview && <div style={{ "--preview-width": mode === "mobile" ? "390px" : "100%" } as CSSProperties}
        className="mx-auto w-full max-w-[var(--preview-width)] rounded-lg border border-[#C9AA70] bg-white p-2">
        <h3 className="p-2 font-semibold text-[#81152F]">{title || "活動介紹"}</h3>
        <iframe title={mode === "mobile" ? "活動介紹手機預覽" : "活動介紹桌機預覽"} sandbox=""
          className="h-80 w-full rounded-lg" srcDoc={frameSource(frame)} />
      </div>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!dirty} onClick={() => void save("save")}>儲存介紹草稿</button>
        <button type="button" className={primary} disabled={!entry || dirty || !entry.draft_title || !entry.draft_html ||
          entry.published_draft_revision === entry.revision} onClick={() => void save("publish")}>發布活動介紹</button>
        {dirty && <p className="self-center text-sm">請先儲存變更，再發布介紹。</p>}
      </div>
    </fieldset>}
    {busy && <p role="status">處理中…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="text-[#81152F]">{error}</p>}
  </section>;
}

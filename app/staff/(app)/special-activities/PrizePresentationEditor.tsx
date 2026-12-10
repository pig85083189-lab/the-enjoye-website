"use client";

import { useEffect, useState } from "react";
import PrizeCards from "@/components/special-activities/PrizeCards";
import { colors, defaultCardSettings, defaultPrizeSettings, type PrizeSettings, type PrizeTier } from "@/lib/special-activities/prize-presentation";

type Media = { id: string; url: string; alt_text: string; content_type: string };
const field = "mt-1 block w-full min-w-0 rounded-lg border border-[#d9c3a2] bg-white p-2";
const button = "min-h-11 rounded-lg border border-[#d9c3a2] bg-white px-3 disabled:opacity-50";
const mediaApi = "/api/staff/course-cms/media";

async function json(url: string, init?: RequestInit) {
  const response = await fetch(url, { cache: "no-store", ...init });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "操作未完成，請重試。");
  return data;
}

export default function PrizePresentationEditor({ activity }: { activity: string }) {
  const endpoint = "/api/staff/special-activities/prize-presentation?activity=" + encodeURIComponent(activity);
  const [revision, setRevision] = useState<string | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [tiers, setTiers] = useState<PrizeTier[]>([]);
  const [settings, setSettings] = useState<PrizeSettings>(defaultPrizeSettings);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [media, setMedia] = useState<Media[]>([]);
  const [picker, setPicker] = useState<string | null>(null);
  const [preview, setPreview] = useState<"mobile" | "desktop" | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    void json(endpoint, { signal: abort.signal }).then(data => {
      if (abort.signal.aborted) return;
      setRevision(data.revision); setVersion(data.version); setTiers(data.tiers); setSettings(data.settings);
    }).catch(error => { if (!abort.signal.aborted) setNotice(error.message); });
    return () => abort.abort();
  }, [endpoint]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setNotice("");
    try { await action(); }
    catch (error) { setNotice(error instanceof Error ? error.message : "操作未完成。"); }
    finally { setBusy(false); }
  }

  function patch(id: string, changes: Partial<typeof defaultCardSettings>) {
    setSettings(previous => ({ ...previous, cards: {
      ...previous.cards, [id]: { ...(previous.cards[id] ?? defaultCardSettings), ...changes },
    } }));
  }

  return <div className="space-y-3 text-sm">
    <p>展示設定獨立套用至會員端。正式金額、折數及中獎權益取自已發布版本。</p>
    {!version && !notice && <p role="status">正在讀取正式版本…</p>}
    {version && <fieldset disabled={busy} className="min-w-0 space-y-3">
      <p>正式版本 {version}</p>
      <label className="block">區塊標題<input className={field} maxLength={60} value={settings.title}
        onChange={event => setSettings({ ...settings, title: event.target.value })} /></label>
      <label className="block">副標題<input className={field} maxLength={140} value={settings.subtitle}
        onChange={event => setSettings({ ...settings, subtitle: event.target.value })} /></label>
      <div className="flex flex-wrap gap-3">
        <label><input type="checkbox" checked={settings.showAmount} onChange={event => setSettings({ ...settings, showAmount: event.target.checked })} /> 顯示儲值金額</label>
        <label><input type="checkbox" checked={settings.showPrice} onChange={event => setSettings({ ...settings, showPrice: event.target.checked })} /> 顯示福袋售價</label>
      </div>
      {tiers.map((tier, index) => {
        const card = settings.cards[tier.id] ?? defaultCardSettings;
        return <details key={tier.id} className="space-y-3 rounded-xl border border-[#d9c3a2] p-3">
          <summary className="cursor-pointer font-semibold">{tier.name}</summary>
          <label className="block">級距展示名稱<input className={field} maxLength={40} value={card.name} placeholder={tier.name}
            onChange={event => patch(tier.id, { name: event.target.value })} /></label>
          <div className="flex flex-wrap gap-3">
            <label>卡片背景色 <input type="color" value={card.color || colors[index % colors.length]} onChange={event => patch(tier.id, { color: event.target.value })} /></label>
            <label><input type="checkbox" checked={Boolean(card.gradient)} onChange={event => patch(tier.id, { gradient: event.target.checked ? "#c6a879" : "" })} /> 啟用漸層</label>
            {card.gradient && <label>漸層終點色 <input type="color" value={card.gradient} onChange={event => patch(tier.id, { gradient: event.target.value })} /></label>}
          </div>
          {["保底好禮", "進階好禮", "最大獎"].map((label, position) => <label className="block" key={label}>{label}展示名稱
            <input className={field} maxLength={36} placeholder={label} value={card.labels[position]}
              onChange={event => patch(tier.id, { labels: card.labels.map((value, i) => i === position ? event.target.value : value) })} />
          </label>)}
          {card.image && <img src={card.image} alt="目前獎項展示圖片" className="h-24 rounded-lg object-cover" />}
          <div className="flex flex-wrap gap-2">
            <button className={button} type="button" onClick={() => {
              if (picker === tier.id) { setPicker(null); return; }
              void run(async () => {
                const data = await json(mediaApi);
                setMedia(data.media.filter((item: Media) => /^image\/(jpeg|png|webp|gif)$/.test(item.content_type)));
                setPicker(tier.id);
              });
            }}>選擇 CMS 素材</button>
            {card.image && <button type="button" className={button} onClick={() => patch(tier.id, { image: "" })}>移除展示圖片</button>}
          </div>
          {picker === tier.id && <div className="grid grid-cols-2 gap-2">
            {media.map(image => <button aria-label={image.alt_text || "選擇素材圖片"} type="button" key={image.id} className={button}
              onClick={() => { patch(tier.id, { image: image.url }); setPicker(null); }}>
              <img src={image.url} alt="" className="h-16 w-full object-contain" />
            </button>)}
            {!media.length && <p>素材庫目前沒有圖片。</p>}
          </div>}
        </details>;
      })}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} aria-pressed={preview === "mobile"} onClick={() => setPreview("mobile")}>手機預覽獎項</button>
        <button type="button" className={button} aria-pressed={preview === "desktop"} onClick={() => setPreview("desktop")}>桌機預覽獎項</button>
        <button type="button" className="min-h-11 rounded-lg bg-[#81152f] px-3 text-white" onClick={() => void run(async () => {
          const data = await json(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision, settings, version }) });
          setRevision(data.revision); setSettings(data.settings); setNotice("活動獎項展示已儲存。");
        })}>儲存展示設定</button>
      </div>
      {preview && <dialog open aria-label="活動獎項預覽" className="fixed inset-x-0 top-[7vh] z-50 mx-auto max-h-[86vh] w-[calc(100%-24px)] overflow-auto rounded-2xl border border-[#d9c3a2] bg-[#fffaf2] p-4 shadow-xl"
        style={{ maxWidth: preview === "mobile" ? 390 : 760 }}>
        <button type="button" className={button + " mb-3"} onClick={() => setPreview(null)}>關閉獎項預覽</button>
        <PrizeCards tiers={tiers} settings={settings} />
      </dialog>}
    </fieldset>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}

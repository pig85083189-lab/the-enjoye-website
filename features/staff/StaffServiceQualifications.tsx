"use client";

import { useEffect, useState } from "react";

type Service = { id: string; name: string; category: string | null };

export function StaffServiceQualifications({ staffId, locationId }: { staffId: string; locationId: string }) {
  const [services, setServices] = useState<Service[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [revision, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/staff/service-qualifications?" + new URLSearchParams({ staffId, locationId }), {
      cache: "no-store", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data.services) || !Array.isArray(data.serviceIds)) throw new Error();
      if (!controller.signal.aborted) {
        setServices(data.services);
        setSelected(data.services.filter((course: Service) => data.serviceIds.includes(course.id)).map((course: Service) => course.id));
      }
    }).catch(() => {
      if (!controller.signal.aborted) setMessage("無法讀取服務課程設定，請重試。");
    });
    return () => controller.abort();
  }, [staffId, locationId, revision]);

  async function save() {
    if (!services || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/staff/service-qualifications", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ staffId, locationId, serviceIds: selected }),
      });
      if (!response.ok) throw new Error();
      setMessage("服務課程設定已儲存。");
    } catch {
      setMessage("儲存失敗，請重試。");
    } finally {
      setBusy(false);
    }
  }

  const categories = new Map<string, Service[]>();
  for (const service of services ?? []) {
    const category = service.category?.trim() || "未分類";
    const group = categories.get(category) ?? [];
    group.push(service);
    categories.set(category, group);
  }
  const keyword = query.trim().toLocaleLowerCase("zh-TW");
  const selectedSet = new Set(selected);
  const optionClass = "min-h-9 rounded-lg border border-[#EBDBB8] bg-white px-2 text-xs font-medium text-[#81152F] disabled:opacity-50";

  return <section className="space-y-3 rounded-2xl border border-[#EBDBB8] bg-[#FAF5ED] p-4" aria-label="服務課程設定">
    {services ? <>
      <p className="text-sm">勾選此美容師在目前分店可提供的課程。</p>
      <label className="block text-sm">搜尋課程
        <input type="search" value={query} onChange={event => setQuery(event.target.value)}
          className="mt-1 w-full rounded-xl border border-[#EBDBB8] bg-white px-3 py-2" />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} className={optionClass} onClick={() => setSelected(services.map(s => s.id))}>全部勾選</button>
        <button type="button" disabled={busy} className={optionClass} onClick={() => setSelected([])}>全部取消勾選</button>
        <span className="text-sm" aria-live="polite">已勾選 {selected.length} 項</span>
      </div>
      <div className="max-h-72 space-y-2 overflow-y-auto">
        {[...categories].map(([category, group]) => {
          const visible = group.filter(service => `${category} ${service.name}`.toLocaleLowerCase("zh-TW").includes(keyword));
          if (!visible.length) return null;
          const allSelected = group.every(service => selectedSet.has(service.id));
          return <fieldset key={category} className="rounded-xl border border-[#EBDBB8] bg-white p-2">
            <legend className="px-1 text-sm font-semibold">{category}</legend>
            <button type="button" disabled={busy} className={optionClass} onClick={() => {
              const ids = new Set(group.map(service => service.id));
              setSelected(current => allSelected ? current.filter(id => !ids.has(id)) : [...new Set([...current, ...ids])]);
            }}>{allSelected ? "取消此分類" : "勾選此分類"}</button>
            {visible.map(service => <label key={service.id} className="flex min-h-10 items-center gap-2 text-sm">
              <input type="checkbox" disabled={busy} checked={selectedSet.has(service.id)}
                onChange={event => {
                  const checked = event.target.checked;
                  setSelected(current => checked ? [...current, service.id] : current.filter(id => id !== service.id));
                }} />
              {service.name}
            </label>)}
          </fieldset>;
        })}
        {!services.some(service => `${service.category ?? "未分類"} ${service.name}`.toLocaleLowerCase("zh-TW").includes(keyword))
          ? <p className="text-sm">找不到符合的課程。</p> : null}
      </div>
      <button type="button" className="rounded-xl bg-[#81152F] px-4 py-2 text-white disabled:opacity-50" disabled={busy}
        onClick={() => void save()}>{busy ? "儲存中…" : "儲存設定"}</button>
    </> : message ? <button type="button" className={optionClass} onClick={() => { setMessage(""); reload(value => value + 1); }}>重新載入</button>
      : <p role="status">讀取中…</p>}
    <p role="status" className="text-sm">{message}</p>
  </section>;
}

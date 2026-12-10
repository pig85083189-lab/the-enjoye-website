"use client";

import { useState } from "react";
import type { AwardItem } from "@/lib/special-activities/award-policy";

type Option = AwardItem & { category?: string };
const labels: Record<AwardItem["kind"], string> = { product: "商品", service: "主課程", addon: "加購課程", package: "套票" };
const key = (item: AwardItem) => item.kind + ":" + item.id;

export default function AwardItemsPicker({ options, selected, onChange }: {
  options: Option[]; selected: AwardItem[]; onChange: (items: AwardItem[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const selectedKeys = new Set(selected.map(key));
  const categories = [...new Set(options.filter(item => item.kind === "product" && item.category).map(item => item.category!))];
  const matched = options.filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase()) &&
    (!category || (item.kind === "product" && item.category === category)));
  const matchedKeys = new Set(matched.map(key));
  const append = (items: AwardItem[]) => onChange([...selected, ...items.filter(item => !selectedKeys.has(key(item)))]);
  const remove = (item: AwardItem) => onChange(selected.filter(row => key(row) !== key(item)));
  return <section className="min-w-0 space-y-2 rounded-xl border border-[#e8d8c6] bg-white p-3" aria-label="適用品項">
    <h4 className="font-semibold">適用品項 <span className="text-sm">已選 {selected.length} 項</span></h4>
    <div className="grid gap-2 sm:grid-cols-2">
      <input type="search" aria-label="搜尋適用品項" placeholder="搜尋品項名稱" value={query}
        onChange={event => setQuery(event.target.value)} className="min-h-11 min-w-0 rounded-lg border px-2" />
      {categories.length > 0 && <select aria-label="商品分類" className="min-h-11 min-w-0 rounded-lg border px-2" value={category}
        onChange={event => setCategory(event.target.value)}>
        <option value="">所有分類</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}
      </select>}
    </div>
    <div className="flex flex-wrap gap-2 text-sm">
      <button type="button" className="min-h-10 rounded-lg border px-2" disabled={!matched.some(item => !selectedKeys.has(key(item)))}
        onClick={() => append(matched)}>全選搜尋結果</button>
      <button type="button" className="min-h-10 rounded-lg border px-2" disabled={!selected.some(item => matchedKeys.has(key(item)))}
        onClick={() => onChange(selected.filter(item => !matchedKeys.has(key(item))))}>取消全選搜尋結果</button>
    </div>
    <div className="max-h-64 space-y-3 overflow-y-auto">
      {Object.entries(labels).map(([kind, label]) => {
        const matches = matched.filter(item => item.kind === kind);
        return matches.length > 0 && <fieldset key={kind} className="min-w-0">
          <legend className="text-sm font-semibold">{label}</legend>
          {matches.map(item => <label key={key(item)} className="flex min-h-10 items-center gap-2 break-words py-1">
            <input type="checkbox" className="shrink-0 accent-[#81152f]" checked={selectedKeys.has(key(item))}
              onChange={event => event.target.checked ? append([item]) : remove(item)} />
            <span className="min-w-0">{item.name}</span>
          </label>)}
        </fieldset>;
      })}
      {!matched.length && <p className="text-sm">沒有符合的品項。</p>}
    </div>
    {selected.length > 0 && <details>
      <summary className="cursor-pointer text-sm font-semibold">已選品項（{selected.length}）</summary>
      <ul>{selected.map(item => <li key={key(item)} className="flex min-w-0 items-center justify-between gap-2 border-t py-1 text-sm">
        <span className="min-w-0 break-words">{labels[item.kind]} · {item.name}</span>
        <button type="button" aria-label={"移除" + item.name} className="min-h-10 shrink-0 underline" onClick={() => remove(item)}>移除</button>
      </li>)}</ul>
    </details>}
  </section>;
}

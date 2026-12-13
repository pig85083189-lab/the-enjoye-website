"use client";

import { useId, useState } from "react";
import { ChevronUp, Plus, Search, X } from "lucide-react";
import { formatTwd } from "@/lib/commerce/money";

type Course = {
  id: string;
  name: string;
  category?: string | null;
  durationMinutes: number;
  priceMinor?: number;
};

const categoryOf = (course: Course) => course.category?.trim() || "未分類";

export function AdditionalCoursePicker({ courses, selected, onToggle, disabled = false }: {
  courses: Course[];
  selected: string[];
  onToggle: (id: string) => void;
  disabled?: boolean;
}) {
  const pickerId = useId();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState("");
  const [query, setQuery] = useState("");
  const choices = courses.filter(course => !selected.includes(course.id));
  const categories = [...new Set(courses.map(categoryOf))].sort((a, b) => a.localeCompare(b, "zh-TW"));
  const results = choices.filter(course =>
    (!category || categoryOf(course) === category) &&
    course.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const atLimit = selected.length >= 11;

  return (
    <fieldset className="w-full max-w-full min-w-0 space-y-3 overflow-x-clip">
      <legend className="mb-3 text-[15px] font-semibold leading-snug text-[#6b5540]">其他主課程</legend>
      {selected.map(id => {
        const course = courses.find(item => item.id === id);
        if (!course) return null;
        return (
          <div key={id} className="box-border flex min-h-[68px] w-full max-w-full min-w-0 items-center gap-3 rounded-3xl border-2 border-[#d8c3a5] bg-[#fffaf2] px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="break-words text-[15px] font-medium leading-snug text-[#5b4636]">{course.name}</p>
              <p className="mt-1 break-words text-[13px] leading-snug text-secondary-text">{course.durationMinutes} 分鐘 · {course.priceMinor === undefined ? "價格未設定" : formatTwd(course.priceMinor)}</p>
            </div>
            <button type="button" aria-label={`移除 ${course.name}`} disabled={disabled} onClick={() => onToggle(id)}
              className="grid size-12 shrink-0 place-items-center rounded-2xl border-2 border-[#d8c3a5] bg-white text-[#8a6a4a] disabled:opacity-50">
              <X size={17} aria-hidden />
            </button>
          </div>
        );
      })}
      {!disabled && (
        <button type="button" aria-expanded={open} aria-controls={pickerId} disabled={atLimit && !open}
          onClick={() => { setOpen(!open); setCategory(""); setQuery(""); }}
          className="box-border flex min-h-14 w-full max-w-full min-w-0 items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#b08968] bg-[#fffaf2] px-4 text-base font-semibold text-[#8a6a4a] disabled:opacity-50">
          {open ? <ChevronUp size={16} aria-hidden /> : <Plus size={16} aria-hidden />}
          {open ? "收合課程選擇器" : "新增其他主課程"}
        </button>
      )}
      {open && !disabled && (
        <div id={pickerId} className="box-border w-full max-w-full min-w-0 space-y-3 overflow-x-clip rounded-3xl border-2 border-[#d8c3a5] bg-[#fffaf2] p-3">
          <div className="grid w-full max-w-full min-w-0 gap-3 sm:grid-cols-2">
            <select aria-label="課程分類" value={category} onChange={event => setCategory(event.target.value)}
              className="box-border h-14 min-h-14 w-full max-w-full min-w-0 rounded-2xl border-2 border-[#d8c3a5] bg-white px-4 text-base leading-normal text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15">
              <option value="">所有分類</option>
              {categories.map(name => <option key={name}>{name}</option>)}
            </select>
            <div className="relative w-full max-w-full min-w-0">
              <Search size={16} aria-hidden className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-secondary-text" />
              <input type="search" aria-label="搜尋課程名稱" placeholder="搜尋課程名稱" value={query} onChange={event => setQuery(event.target.value)}
                className="box-border h-14 min-h-14 w-full max-w-full min-w-0 rounded-2xl border-2 border-[#d8c3a5] bg-white pl-11 pr-4 text-base leading-normal text-[#5b4636] outline-none focus:border-[#b08968] focus:ring-4 focus:ring-[#b08968]/15" />
            </div>
          </div>
          <ul className="max-h-64 w-full max-w-full min-w-0 space-y-2 overflow-x-clip overflow-y-auto overscroll-contain [touch-action:pan-y]">
            {results.map(course => (
              <li key={course.id}>
                <button type="button" disabled={atLimit} onClick={() => onToggle(course.id)}
                  aria-label={`新增 ${course.name}`} className="box-border flex min-h-[60px] w-full max-w-full min-w-0 items-center justify-between gap-3 rounded-2xl border-2 border-[#e8dcc8] bg-white px-4 py-3 text-left disabled:opacity-50">
                  <span className="min-w-0 break-words">
                    <span className="block break-words text-[15px] font-medium leading-snug text-[#5b4636]">{course.name}</span>
                    <span className="mt-1 block break-words text-[13px] leading-snug text-secondary-text">{course.durationMinutes} 分鐘 · {course.priceMinor === undefined ? "價格未設定" : formatTwd(course.priceMinor)}</span>
                  </span>
                  <Plus size={17} aria-hidden className="shrink-0 text-primary" />
                </button>
              </li>
            ))}
          </ul>
          {!results.length && <p className="break-words px-2 py-2 text-[13px] leading-relaxed text-secondary-text">沒有符合條件的課程</p>}
        </div>
      )}
    </fieldset>
  );
}

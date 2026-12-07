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
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium text-text">其他主課程</legend>
      {selected.map(id => {
        const course = courses.find(item => item.id === id);
        if (!course) return null;
        return (
          <div key={id} className="flex min-w-0 items-center gap-2 rounded-2xl border border-border bg-[#FAF7F4] py-1 pl-3 pr-1">
            <div className="min-w-0 flex-1 py-1">
              <p className="break-words font-medium text-text">{course.name}</p>
              <p className="text-xs text-secondary-text">{course.durationMinutes} 分鐘 · {course.priceMinor === undefined ? "價格未設定" : formatTwd(course.priceMinor)}</p>
            </div>
            <button type="button" aria-label={`移除 ${course.name}`} disabled={disabled} onClick={() => onToggle(id)}
              className="grid size-11 shrink-0 place-items-center rounded-xl text-secondary-text hover:bg-primary-light/50 disabled:opacity-50">
              <X size={17} aria-hidden />
            </button>
          </div>
        );
      })}
      {!disabled && (
        <button type="button" aria-expanded={open} aria-controls={pickerId} disabled={atLimit && !open}
          onClick={() => { setOpen(!open); setCategory(""); setQuery(""); }}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-primary/50 px-3 font-medium text-primary hover:bg-primary-light/40 disabled:opacity-50">
          {open ? <ChevronUp size={16} aria-hidden /> : <Plus size={16} aria-hidden />}
          {open ? "收合課程選擇器" : "新增其他主課程"}
        </button>
      )}
      {open && !disabled && (
        <div id={pickerId} className="space-y-2 rounded-2xl border border-border bg-surface p-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <select aria-label="課程分類" value={category} onChange={event => setCategory(event.target.value)}
              className="min-h-11 w-full min-w-0 rounded-xl border border-border bg-surface px-2">
              <option value="">所有分類</option>
              {categories.map(name => <option key={name}>{name}</option>)}
            </select>
            <div className="relative min-w-0">
              <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-3.5 text-secondary-text" />
              <input type="search" aria-label="搜尋課程名稱" placeholder="搜尋課程名稱" value={query} onChange={event => setQuery(event.target.value)}
                className="min-h-11 w-full rounded-xl border border-border bg-surface pl-9 pr-2" />
            </div>
          </div>
          <ul className="max-h-52 space-y-1 overflow-y-auto">
            {results.map(course => (
              <li key={course.id}>
                <button type="button" disabled={atLimit} onClick={() => onToggle(course.id)}
                  aria-label={`新增 ${course.name}`} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-2 py-1 text-left hover:bg-primary-light/40 disabled:opacity-50">
                  <span className="min-w-0 break-words">
                    <span className="block font-medium">{course.name}</span>
                    <span className="block text-xs text-secondary-text">{course.durationMinutes} 分鐘 · {course.priceMinor === undefined ? "價格未設定" : formatTwd(course.priceMinor)}</span>
                  </span>
                  <Plus size={17} aria-hidden className="shrink-0 text-primary" />
                </button>
              </li>
            ))}
          </ul>
          {!results.length && <p className="px-2 py-1 text-xs text-secondary-text">沒有符合條件的課程</p>}
        </div>
      )}
    </fieldset>
  );
}

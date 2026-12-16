"use client";

import { useEffect, useMemo, useState } from "react";
import {
  exampleTickets,
  ticketKindHints,
  ticketKindLabels,
  ticketSummary,
  validateTicket,
  type TicketDefinition,
  type TicketKind,
} from "@/lib/tickets/ticket-definitions";
import { ticketTemplateSets } from "@/lib/tickets/ticket-templates";

const STORAGE_KEY = "ticket-maker-v1";
const kinds: TicketKind[] = ["stored_value", "product", "course"];
const productPresets = ["精油全部", "保養品", "指定商品"];
/** 適用全部課程的舊寫法（儲值券預設）；勾特定課程時會被清掉。 */
const courseWildcards = ["課程", "全部", "全部適用"];

type CourseOption = {
  id: string;
  name: string;
  durationMinutes: number | null;
  priceMinor: number | null;
};

function blankTicket(kind: TicketKind): TicketDefinition {
  return {
    id: `ticket-${Date.now()}`,
    kind,
    name: "",
    payRate: kind === "course" ? null : 85,
    sessionPrice: kind === "course" ? 1240 : null,
    appliesTo: kind === "stored_value" ? ["課程"] : [],
    usageLimit: kind === "course" ? 1 : null,
    maxPurchaseQuantity: kind === "course" ? 20 : null,
    expiresOn: null,
    stock: 20,
  };
}

const inputClass =
  "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900";
const labelClass = "block text-sm font-medium text-stone-700";

export function TicketMakerClient() {
  const [tickets, setTickets] = useState<TicketDefinition[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState<TicketKind | "all">("all");
  const [draft, setDraft] = useState<TicketDefinition>(() => blankTicket("stored_value"));
  const [message, setMessage] = useState("");
  const [cloudReady, setCloudReady] = useState(false);
  const [cloudStatus, setCloudStatus] = useState(
    "正在讀取雲端票券庫，讀好後就可以套用範例。",
  );
  const [exampleMessage, setExampleMessage] = useState("");
  const [applyingSetId, setApplyingSetId] = useState<string | null>(null);
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [coursesState, setCoursesState] = useState<"loading" | "ready" | "error">("loading");
  const [coursesMessage, setCoursesMessage] = useState("正在讀取現有課程…");
  const [courseQuery, setCourseQuery] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch("/api/staff/tickets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "listCourses" }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !Array.isArray(data.courses)) {
          setCoursesState("error");
          setCoursesMessage(
            data.error ?? "課程清單讀取失敗。可以先手動輸入適用課程，或重新整理這一頁再試。",
          );
          return;
        }
        setCourses(data.courses as CourseOption[]);
        setCoursesState("ready");
        setCoursesMessage(
          data.courses.length
            ? `共 ${data.courses.length} 堂現有課程，勾選這張票適用的課程。`
            : "目前還沒有啟用中的課程。可以先手動輸入適用課程。",
        );
      } catch {
        setCoursesState("error");
        setCoursesMessage("課程清單讀取失敗。可以先手動輸入適用課程，或重新整理這一頁再試。");
      }
    })();
  }, []);

  useEffect(() => {
    let local: TicketDefinition[] = [];
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) local = JSON.parse(raw) as TicketDefinition[];
    } catch {
      // 讀不到就從空白開始，不影響舊系統
    }
    setTickets(local);
    void (async () => {
      try {
        const response = await fetch("/api/staff/tickets", { cache: "no-store" });
        const data = await response.json();
        if (response.ok && !data.setupRequired) {
          setCloudReady(true);
          setCloudStatus("雲端票券庫已讀好，可以套用下方範例。");
          setTickets(data.tickets ?? []);
          setMessage("票券已存在雲端，換一台電腦也看得到。下一步去活動遊戲設計區選獎品票。");
        } else if (data.setupRequired) {
          setCloudStatus(
            data.message ??
              "雲端票券表還沒建立。請先在 Finance SQL Editor 執行票券串接 SQL，再重新整理這一頁。",
          );
          setMessage(data.message);
        } else if (response.status === 403) {
          setCloudStatus(
            "目前帳號沒有套用範例的權限。請用 OWNER 或 MANAGER 帳號登入，再重新整理這一頁。",
          );
        } else {
          setCloudStatus(
            `雲端票券庫讀取失敗（${data.error ?? "請稍後再試"}）。請重新整理這一頁再套用範例。`,
          );
        }
      } catch {
        setCloudStatus("雲端票券庫讀取失敗。請檢查網路，重新整理這一頁再套用範例。");
      }
      setLoaded(true);
    })();
  }, []);

  useEffect(() => {
    if (loaded && !cloudReady) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tickets));
  }, [tickets, loaded, cloudReady]);

  const visible = useMemo(
    () => tickets.filter((t) => filter === "all" || t.kind === filter),
    [tickets, filter],
  );

  async function save() {
    const error = validateTicket(draft);
    if (error) {
      setMessage(error);
      return;
    }
    const clean = { ...draft, name: draft.name.trim(), isExample: undefined };
    if (cloudReady) {
      try {
        const response = await fetch("/api/staff/tickets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "saveTicket", ticket: clean }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "儲存失敗");
        const saved = data.ticket as TicketDefinition;
        setTickets((prev) => {
          const index = prev.findIndex((t) => t.id === saved.id);
          if (index >= 0) return prev.map((t) => (t.id === saved.id ? saved : t));
          return [saved, ...prev];
        });
        setMessage(
          data.setupRequired
            ? `已儲存「${saved.name}」，但${data.message}`
            : `已儲存「${saved.name}」到雲端票券庫。再去活動遊戲設計區選這張票當獎品。`,
        );
        setDraft(blankTicket(clean.kind));
        return;
      } catch (saveError) {
        setMessage(saveError instanceof Error ? saveError.message : "儲存失敗");
        return;
      }
    }
    setTickets((prev) => {
      const index = prev.findIndex((t) => t.id === clean.id);
      if (index >= 0) return prev.map((t) => (t.id === clean.id ? clean : t));
      return [clean, ...prev];
    });
    setMessage(`已儲存「${clean.name}」到這台裝置預覽。雲端表建立後會改存雲端，不會改到正式活動。`);
    setDraft(blankTicket(clean.kind));
  }

  async function remove(ticket: TicketDefinition) {
    if (cloudReady) {
      try {
        const response = await fetch("/api/staff/tickets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "deleteTicket", id: ticket.id }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "刪除失敗");
      } catch (deleteError) {
        setMessage(deleteError instanceof Error ? deleteError.message : "刪除失敗");
        return;
      }
    }
    setTickets((prev) => prev.filter((t) => t.id !== ticket.id));
  }

  function copyExample(ticket: TicketDefinition) {
    setDraft({ ...ticket, id: `ticket-${Date.now()}`, isExample: undefined });
    setMessage("已複製範例到左邊表單，改成你們店的數字再按儲存票券。");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function applyExamples(setId: string, title: string) {
    if (applyingSetId) return;
    setApplyingSetId(setId);
    setExampleMessage(`正在套用${title}，請稍等，不要重複按。`);
    try {
      // 不用前端的 cloudReady 先擋下：頁面剛打開、雲端還在讀取時按下去，
      // 也要讓伺服器決定，並把成功或失敗原因直接顯示在範例按鈕旁邊。
      const response = await fetch("/api/staff/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "applyExamples", setId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (data.setupRequired) {
          setCloudReady(false);
          setCloudStatus(
            "雲端票券表還沒建立。請先在 Finance SQL Editor 執行票券串接 SQL，再重新整理這一頁。",
          );
        }
        throw new Error(
          response.status === 403
            ? "目前帳號沒有套用範例的權限。請用 OWNER 或 MANAGER 帳號登入，再按一次。"
            : (data.error ?? "套用範例失敗，請重新整理這一頁再按一次。"),
        );
      }
      setCloudReady(true);
      setCloudStatus("雲端票券庫已讀好，可以套用下方範例。");
      const done = data.message ?? `已套用${title}`;
      setExampleMessage(done);
      setMessage(done);
      const reload = await fetch("/api/staff/tickets", { cache: "no-store" });
      const fresh = await reload.json().catch(() => ({}));
      if (reload.ok && !fresh.setupRequired) setTickets(fresh.tickets ?? []);
    } catch (error) {
      const text =
        error instanceof Error
          ? error.message
          : "套用範例失敗，請檢查網路，重新整理這一頁再按一次。";
      setExampleMessage(text);
      setMessage(text);
    } finally {
      setApplyingSetId(null);
    }
  }

  const isCourseFixed = draft.kind === "course";
  const isAllCourses =
    draft.kind !== "product" &&
    (draft.appliesTo.length === 0 || draft.appliesTo.some((x) => courseWildcards.includes(x)));
  const selectedCourses = draft.appliesTo.filter((x) => !courseWildcards.includes(x));
  const legacyScopes = selectedCourses.filter(
    (x) => coursesState === "ready" && !courses.some((course) => course.name === x),
  );
  const visibleCourses = courses.filter((course) =>
    course.name.toLowerCase().includes(courseQuery.trim().toLowerCase()),
  );

  function toggleCourse(name: string) {
    const base = draft.appliesTo.filter((x) => !courseWildcards.includes(x));
    setDraft({
      ...draft,
      appliesTo: base.includes(name) ? base.filter((x) => x !== name) : [...base, name],
    });
  }

  function setAllCourses() {
    setDraft({ ...draft, appliesTo: draft.kind === "stored_value" ? ["課程"] : [] });
  }

  return (
    <main className="mx-auto max-w-6xl px-4 py-6">
      <h1 className="text-2xl font-bold text-stone-900">票券製作器</h1>
      <p className="mt-1 text-sm text-stone-500">
        先做票券，再設計活動讓客人拿到票券，結帳時在票券結帳核銷使用。這是唯一的活動系統。
      </p>
      <p className="mt-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
        票券會存到雲端票券庫（雲端表還沒建立時先存在這台裝置預覽）。
        做好票之後，去<a className="font-bold underline" href="/staff/ticket-games">活動遊戲設計區</a>
        選獎品票設計活動。也可以先套用下方範例，一次建立整組票券與活動草稿。
      </p>

      <section className="mt-6 rounded-2xl border border-pink-200 bg-pink-50 p-5">
        <h2 className="font-bold text-stone-900">一鍵套用範例（可編輯）</h2>
        <p className="mt-1 text-sm text-stone-600">
          按下去會建立整組票券和活動草稿，數字都可以改；不會自動開始販售。
          檢查後去活動遊戲設計區按儲存並開始活動。
        </p>
        <p
          role="status"
          aria-live="polite"
          className="mt-3 rounded-xl bg-white px-4 py-3 text-sm font-medium text-stone-800"
        >
          {exampleMessage || cloudStatus}
        </p>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          {ticketTemplateSets.map((set) => (
            <div key={set.id} className="rounded-xl bg-white p-4">
              <p className="font-bold text-stone-900">{set.title}</p>
              <p className="mt-1 text-xs text-stone-500">{set.description}</p>
              <button
                type="button"
                disabled={applyingSetId !== null}
                onClick={() => void applyExamples(set.id, set.title)}
                className="mt-3 w-full rounded-xl bg-pink-700 px-3 py-2 text-sm font-bold text-white disabled:cursor-wait disabled:opacity-60"
              >
                {applyingSetId === set.id ? `正在套用${set.title}…` : `套用${set.title}`}
              </button>
            </div>
          ))}
        </div>
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <h2 className="font-bold text-stone-900">做一張票</h2>
          <p className="mt-1 text-xs text-stone-500">這張票是什麼功能？</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {kinds.map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => setDraft(blankTicket(kind))}
                className={`rounded-full px-3 py-1.5 text-sm ${
                  draft.kind === kind
                    ? "bg-pink-700 font-bold text-white"
                    : "border border-stone-300 text-stone-700"
                }`}
              >
                {ticketKindLabels[kind]}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-stone-500">{ticketKindHints[draft.kind]}</p>

          <div className="mt-4 grid gap-4">
            <label className={labelClass}>
              票券名稱
              <input
                className={inputClass}
                value={draft.name}
                placeholder={
                  draft.kind === "stored_value"
                    ? "例：儲值 8 折券"
                    : draft.kind === "product"
                      ? "例：精油 7 折券"
                      : "例：課程單堂 $1,240 券"
                }
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>

            {isCourseFixed ? (
              <div className="grid grid-cols-2 gap-3">
                <label className={labelClass}>
                  單堂價格（NT$）
                  <input
                    className={inputClass}
                    type="number"
                    value={draft.sessionPrice ?? ""}
                    onChange={(e) =>
                      setDraft({ ...draft, sessionPrice: e.target.value ? Number(e.target.value) : null })
                    }
                  />
                </label>
                <label className={labelClass}>
                  一張票可以用幾堂（預設 1 堂）
                  <input
                    className={inputClass}
                    type="number"
                    value={draft.usageLimit ?? ""}
                    placeholder="不限"
                    onChange={(e) =>
                      setDraft({ ...draft, usageLimit: e.target.value ? Number(e.target.value) : null })
                    }
                  />
                </label>
                <label className={labelClass}>
                  最多可以買幾堂（預設 20 堂）
                  <input
                    className={inputClass}
                    type="number"
                    min={1}
                    max={999}
                    value={draft.maxPurchaseQuantity ?? ""}
                    placeholder="20"
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        maxPurchaseQuantity: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                  />
                  <span className="mt-1 block text-xs font-normal text-stone-500">
                    客人抽到這張票後，結帳時選要買幾堂，付單堂價 × 堂數；買到的堂數之後一堂一堂扣。
                  </span>
                </label>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <label className={labelClass}>
                  折扣（實付 %，85 = 85 折）
                  <input
                    className={inputClass}
                    type="number"
                    value={draft.payRate ?? ""}
                    onChange={(e) =>
                      setDraft({ ...draft, payRate: e.target.value ? Number(e.target.value) : null })
                    }
                  />
                </label>
                <label className={labelClass}>
                  使用上限（次，空白 = 不限）
                  <input
                    className={inputClass}
                    type="number"
                    value={draft.usageLimit ?? ""}
                    placeholder="不限"
                    onChange={(e) =>
                      setDraft({ ...draft, usageLimit: e.target.value ? Number(e.target.value) : null })
                    }
                  />
                </label>
              </div>
            )}

            {draft.kind === "product" ? (
              <div>
                <span className={labelClass}>適用產品（可複選，店家自己選）</span>
                <div className="mt-2 flex flex-wrap gap-2">
                  {productPresets.map((item) => {
                    const active = draft.appliesTo.includes(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            appliesTo: active
                              ? draft.appliesTo.filter((x) => x !== item)
                              : [...draft.appliesTo, item],
                          })
                        }
                        className={`rounded-full px-3 py-1 text-xs ${
                          active ? "bg-pink-100 font-bold text-pink-900" : "border border-stone-300 text-stone-600"
                        }`}
                      >
                        {item}
                        {active ? " ✓" : ""}
                      </button>
                    );
                  })}
                </div>
                <input
                  className={`${inputClass} mt-2`}
                  value={draft.appliesTo.join("、")}
                  placeholder="也可以自己打，用、分隔；空白 = 全部適用"
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      appliesTo: e.target.value.split(/[、,]/).map((x) => x.trim()).filter(Boolean),
                    })
                  }
                />
              </div>
            ) : (
              <div>
                <span className={labelClass}>適用課程（勾選現有課程，可複選）</span>
                <p className="mt-1 text-xs text-stone-500" role="status" aria-live="polite">
                  {coursesMessage}
                  {isAllCourses
                    ? " 目前是全部課程都適用；勾任一堂，就改成只適用勾選的課程。"
                    : ` 目前已勾 ${selectedCourses.length} 堂。`}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={setAllCourses}
                    className={`min-h-11 rounded-full px-4 text-sm ${
                      isAllCourses
                        ? "bg-pink-700 font-bold text-white"
                        : "border border-stone-300 text-stone-700"
                    }`}
                  >
                    全部課程都適用{isAllCourses ? " ✓" : ""}
                  </button>
                  {selectedCourses.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, appliesTo: [] })}
                      className="min-h-11 rounded-full border border-stone-300 px-4 text-sm text-stone-700"
                    >
                      清除勾選（改全部適用）
                    </button>
                  ) : null}
                </div>
                {coursesState === "ready" && courses.length > 0 ? (
                  <>
                    <input
                      className={`${inputClass} mt-2`}
                      value={courseQuery}
                      placeholder="搜尋課程名稱"
                      onChange={(e) => setCourseQuery(e.target.value)}
                    />
                    <div className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-stone-200">
                      {visibleCourses.length === 0 ? (
                        <p className="px-3 py-4 text-sm text-stone-500">找不到符合的課程，換個關鍵字試試。</p>
                      ) : (
                        visibleCourses.map((course) => {
                          const checked = selectedCourses.includes(course.name);
                          return (
                            <label
                              key={course.id}
                              className={`flex min-h-11 cursor-pointer items-center gap-3 border-b border-stone-100 px-3 py-2 text-sm last:border-b-0 ${
                                checked ? "bg-pink-50 font-bold text-pink-900" : "text-stone-700"
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="h-5 w-5 shrink-0 accent-pink-700"
                                checked={checked}
                                onChange={() => toggleCourse(course.name)}
                              />
                              <span className="min-w-0 flex-1">{course.name}</span>
                              <span className="shrink-0 text-xs font-normal text-stone-500">
                                {course.durationMinutes ? `${course.durationMinutes} 分鐘` : ""}
                                {course.priceMinor != null
                                  ? ` · NT$${course.priceMinor.toLocaleString()}`
                                  : ""}
                              </span>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </>
                ) : null}
                {legacyScopes.length > 0 ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-stone-500">已選但不在課程清單：</span>
                    {legacyScopes.map((item) => (
                      <button
                        key={item}
                        type="button"
                        onClick={() => toggleCourse(item)}
                        className="min-h-11 rounded-full bg-pink-100 px-3 text-xs font-bold text-pink-900"
                      >
                        {item} ✕
                      </button>
                    ))}
                  </div>
                ) : null}
                <input
                  className={`${inputClass} mt-2`}
                  value={draft.appliesTo.join("、")}
                  placeholder="找不到課程時也可以自己打，用、分隔；空白 = 全部適用"
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      appliesTo: e.target.value.split(/[、,]/).map((x) => x.trim()).filter(Boolean),
                    })
                  }
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <label className={labelClass}>
                到期日（空白 = 無期限）
                <input
                  className={inputClass}
                  type="date"
                  value={draft.expiresOn ?? ""}
                  onChange={(e) => setDraft({ ...draft, expiresOn: e.target.value || null })}
                />
              </label>
              <label className={labelClass}>
                庫存（可發行張數）
                <input
                  className={inputClass}
                  type="number"
                  value={draft.stock}
                  onChange={(e) => setDraft({ ...draft, stock: Number(e.target.value) })}
                />
              </label>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void save()}
            className="mt-5 w-full rounded-xl bg-pink-700 px-4 py-3 font-bold text-white"
          >
            儲存票券
          </button>
          {message ? <p className="mt-3 text-sm text-stone-600">{message}</p> : null}
        </section>

        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold text-stone-900">我的票券</h2>
            <div className="flex gap-1 text-xs">
              {(["all", ...kinds] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setFilter(kind)}
                  className={`rounded-full px-2.5 py-1 ${
                    filter === kind ? "bg-stone-900 font-bold text-white" : "border border-stone-300"
                  }`}
                >
                  {kind === "all" ? "全部" : ticketKindLabels[kind]}
                </button>
              ))}
            </div>
          </div>

          {visible.length === 0 ? (
            <p className="mt-4 text-sm text-stone-500">
              還沒有票券。左邊做一張，或從下面範例複製一張來改。
            </p>
          ) : (
            <ul className="mt-4 grid gap-3">
              {visible.map((ticket) => (
                <li key={ticket.id} className="rounded-xl border border-dashed border-pink-300 bg-pink-50 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-stone-900">🎟 {ticket.name}</p>
                      <p className="mt-1 text-xs text-stone-500">
                        {ticketKindLabels[ticket.kind]} · {ticketSummary(ticket)}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2 text-xs">
                      <button type="button" className="underline" onClick={() => setDraft(ticket)}>
                        編輯
                      </button>
                      <button
                        type="button"
                        className="underline"
                        onClick={() => void remove(ticket)}
                      >
                        刪除
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 font-bold text-stone-900">範例票券（可複製修改）</h3>
          <p className="mt-1 text-xs text-stone-500">
            這些只是範例，金額與折扣都可以改成你們店的數字，不會寫入正式活動或獎池。
          </p>
          <ul className="mt-3 grid gap-2">
            {exampleTickets
              .filter((t) => filter === "all" || t.kind === filter)
              .map((ticket) => (
                <li
                  key={ticket.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 px-3 py-2 text-sm"
                >
                  <span>
                    🎟 {ticket.name}
                    <span className="block text-xs text-stone-500">{ticketSummary(ticket)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => copyExample(ticket)}
                    className="shrink-0 rounded-lg border border-pink-700 px-3 py-1.5 text-xs font-bold text-pink-700"
                  >
                    複製來改
                  </button>
                </li>
              ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

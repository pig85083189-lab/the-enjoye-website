"use client";

import { useEffect, useId, useRef, useState } from "react";
import styles from "./course-bag-award-draft.module.css";

const endpoint = "/api/staff/special-activities/course-bag-award-editor";

type Course = { id: string; name: string };
type Award = {
  awardId: string;
  name: string;
  coursePrice: number;
  initialStock: number;
  purchaseRule: { limit: number; mode: "once" | "cumulative" };
  courses: Course[];
};
type Settings = { title: string; subtitle: string; drawDays: number; awards: Award[] };
type Editor = {
  settings: Settings | null;
  revision: string | null;
  candidateId: string | null;
  releaseId: string | null;
  selling: boolean;
  availableStock: number;
  courses: Course[];
  canApprove: boolean;
};
const empty: Settings = { title: "福袋優惠設定", subtitle: "", drawDays: 30, awards: [] };

async function request(init: RequestInit): Promise<Editor> {
  const response = await fetch(endpoint, init);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "暫時無法完成");
  return result;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : "暫時無法完成";

export default function CourseBagAwardDraft() {
  const headingId = useId();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [settings, setSettings] = useState<Settings>(empty);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const pending = useRef(false);
  const total = settings.awards.reduce((sum, award) => sum + award.initialStock, 0);
  const approved = Boolean(editor?.candidateId && editor.candidateId === editor.releaseId);

  useEffect(() => {
    const abort = new AbortController();
    void request({ cache: "no-store", signal: abort.signal }).then(data => {
      if (abort.signal.aborted) return;
      setEditor(data);
      setSettings(data.settings ?? empty);
    }).catch(error => {
      if (!abort.signal.aborted) setFailure(errorText(error));
    }).finally(() => {
      if (!abort.signal.aborted) setBusy(false);
    });
    return () => abort.abort();
  }, []);

  function update(next: Settings) {
    setSettings(next);
    setDirty(true);
    setConfirmed(false);
  }

  function changeAward(index: number, award: Award) {
    update({ ...settings, awards: settings.awards.map((existing, position) => position === index ? award : existing) });
  }

  function moveAward(index: number, delta: number) {
    const awards = [...settings.awards];
    [awards[index], awards[index + delta]] = [awards[index + delta], awards[index]];
    update({ ...settings, awards });
  }

  async function write(action: "save" | "lock" | "approve") {
    if (!editor || busy || pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailure("");
    setNotice("");
    try {
      const result = await request({
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, revision: editor.revision, settings, confirmed }),
      });
      setEditor({ ...editor, ...result });
      setSettings(result.settings ?? empty);
      setDirty(false);
      setConfirmed(false);
      setNotice({
        save: "已儲存優惠草稿。",
        lock: "已鎖定待審版本。",
        approve: "新版已核准並同步至會員端。販售仍暫停。",
      }[action]);
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby={headingId}>
      <header className={styles.header}>
        <div>
          <h2 id={headingId}>{settings.title || "福袋優惠設定"}</h2>
          {settings.subtitle && <p>{settings.subtitle}</p>}
        </div>
        {editor && <button type="button" className={styles.secondary} disabled={busy}
          onClick={() => setEditing(!editing)}>{editing ? "預覽優惠" : "編輯優惠"}</button>}
      </header>

      {busy && !editor && <p role="status">讀取優惠設定中…</p>}
      {editor && <>
        <p>目前可發行 {editor.availableStock} 份 · 新版獎池 {total} 份</p>
        <fieldset disabled={busy} className={styles.priceFieldset}>
          <legend>指定課程優惠</legend>
          {editing && <div className={styles.cardFields + " " + styles.headingFields}>
            <label>優惠區塊標題 <input value={settings.title} maxLength={120}
              onChange={event => update({ ...settings, title: event.target.value })} /></label>
            <label>優惠區塊副標題 <input value={settings.subtitle} maxLength={240}
              onChange={event => update({ ...settings, subtitle: event.target.value })} /></label>
          </div>}
          <div className={styles.cards}>
            {settings.awards.map((award, index) => (
              <article key={award.awardId} className={styles.card}>
                {editing ? <>
                  <div className={styles.cardFields}>
                    <label>優惠名稱 <input value={award.name} maxLength={120}
                      onChange={event => changeAward(index, { ...award, name: event.target.value })} /></label>
                    <label>單堂價格 <input type="number" min={1} max={999999} value={award.coursePrice || ""}
                      onChange={event => changeAward(index, { ...award, coursePrice: Number(event.target.value) })} /></label>
                    <label>起始庫存 <input type="number" min={0} max={100} value={award.initialStock}
                      onChange={event => changeAward(index, { ...award, initialStock: Number(event.target.value) })} /></label>
                    <label>購買上限 <input type="number" min={1} max={999999999} value={award.purchaseRule.limit || ""}
                      onChange={event => changeAward(index, { ...award, purchaseRule: { ...award.purchaseRule, limit: Number(event.target.value) } })} /></label>
                    <label>購買方式 <select value={award.purchaseRule.mode}
                      onChange={event => changeAward(index, { ...award, purchaseRule: { ...award.purchaseRule, mode: event.target.value === "once" ? "once" : "cumulative" } })}>
                      <option value="cumulative">分次累積</option>
                      <option value="once">一次購買</option>
                    </select></label>
                  </div>
                  <details className={styles.coursePicker}>
                    <summary>編輯適用課程（{award.courses.length}）</summary>
                    <div className={styles.courses}>
                      {[...editor.courses, ...award.courses.filter(course => !editor.courses.some(active => active.id===course.id))].map(course =>
                        <label key={course.id}>
                          <input type="checkbox" checked={award.courses.some(selected => selected.id === course.id)}
                            onChange={event => changeAward(index, {
                              ...award, courses: event.target.checked ? [...award.courses, course] : award.courses.filter(selected => selected.id !== course.id),
                            })} />
                          {course.name}{!editor.courses.some(active => active.id===course.id) && "（已停用）"}
                        </label>,
                      )}
                    </div>
                  </details>
                  <div className={styles.cardActions}>
                    <button type="button" aria-label={award.name + " 往前移"} disabled={index === 0} onClick={() => moveAward(index, -1)}>↑</button>
                    <button type="button" aria-label={award.name + " 往後移"} disabled={index === settings.awards.length - 1} onClick={() => moveAward(index, 1)}>↓</button>
                    <button type="button" aria-label={"刪除 " + award.name}
                      onClick={() => update({ ...settings, awards: settings.awards.filter(item => item.awardId !== award.awardId) })}>刪除</button>
                  </div>
                </> : <>
                  <h3>{award.name || "未命名優惠"}</h3>
                  <p className={styles.price}><strong>NT$ {award.coursePrice.toLocaleString("zh-TW")}</strong>／堂</p>
                  <p>{award.initialStock} 份 · 上限 {award.purchaseRule.limit} 堂 · {award.purchaseRule.mode === "once" ? "一次購買" : "分次累積"}</p>
                  <ul className={styles.previewCourses}>{award.courses.map(course => <li key={course.id}>{course.name}</li>)}</ul>
                </>}
              </article>
            ))}
          </div>
          {editing && <button type="button" className={styles.secondary} disabled={settings.awards.length >= 12} onClick={() =>
            update({ ...settings, awards: [...settings.awards, {
              awardId: crypto.randomUUID(), name: "", coursePrice: 0, initialStock: 0,
              purchaseRule: { limit: 20, mode: "cumulative" }, courses: [],
            }] })}>＋ 新增優惠</button>}
        </fieldset>

        <section className={styles.usage}>
          <h3>使用規則</h3>
          {editing ? <label className={styles.ruleField}>購買後抽獎期限
            <input disabled={busy} type="number" min={1} max={30} value={settings.drawDays || ""}
              onChange={event => update({ ...settings, drawDays: Number(event.target.value) })} />天
          </label> : <p>購買後 {settings.drawDays} 天內可抽獎。</p>}
          <ul>
            <li>加購另計，每門課程限使用一份優惠。</li>
            <li>限會員本人使用，不可與其他優惠併用。</li>
            <li>中獎優惠無使用期限。</li>
          </ul>
        </section>

        <div className={styles.saveRow}>
          <button type="button" className={styles.primary} disabled={busy || !dirty}
            onClick={() => void write("save")}>儲存優惠設定</button>
          <p>{dirty ? "有未儲存的變更" : approved ? "目前草稿已成為正式版本" : "儲存只更新草稿"}</p>
        </div>

        <details className={styles.advanced}>
          <summary>進階設定</summary>
          <div className={styles.advancedBody}>
            <div className={styles.stage}>
              <h3>草稿與待審版本</h3>
              <button type="button" className={styles.secondary} disabled={busy || dirty || !editor.revision || Boolean(editor.candidateId)}
                onClick={() => void write("lock")}>鎖定已儲存草稿</button>
              {editor.candidateId && <p className={styles.versions}>{approved ? "已核准版本" : "待審版本"} {editor.candidateId}</p>}
            </div>
            <div className={styles.stage}>
              <h3>正式生效</h3>
              {editor.releaseId && <p className={styles.versions}>目前正式版本 {editor.releaseId}</p>}
              <p>{editor.selling ? "販售中。暫停販售後才能核准新版。" : "核准後同步至會員端。開賣請至活動總覽操作。"}</p>
              {editor.canApprove && editor.candidateId && !approved && <>
                <label><input type="checkbox" checked={confirmed} disabled={busy || dirty || editor.selling}
                  onChange={event => setConfirmed(event.target.checked)} /> 我已確認獎池與活動規則</label>
                <button type="button" className={styles.primary}
                  disabled={busy || dirty || editor.selling || !confirmed || total > editor.availableStock} onClick={() => void write("approve")}>
                  核准正式版本
                </button>
              </>}
            </div>
          </div>
        </details>
      </>}

      {notice && <p role="status" className={styles.notice}>{notice}</p>}
      {failure && <p role="alert" className={styles.failure}>{failure}</p>}
    </section>
  );
}

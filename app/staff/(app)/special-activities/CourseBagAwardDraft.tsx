"use client";

import { useEffect, useId, useRef, useState } from "react";
import styles from "./course-bag-award-draft.module.css";

const awardUrl = "/api/staff/special-activities/course-bag-award";
const saleUrl = "/api/staff/special-activities/course-bag-sale";
const defaultPrices = [1440, 1340, 1240, 1140];
const defaultRules: PurchaseRules = Object.fromEntries(defaultPrices.map(price => [price, { limit: 20, mode: "cumulative" }]));

type PurchaseRules = Record<number, { limit: number; mode: "once" | "cumulative" }>;
type Course = { id: string; name: string };
type Draft = { choices: Course[]; selected: Course[]; purchaseRules: PurchaseRules | null };
type Candidate = { id: string; ruleVersion: number; preparedAt?: string };
type Sale = { state: "closed" | "open" | "paused"; releaseId: string | null };

async function readJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "暫時無法完成");
  return result;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : "暫時無法完成";
const saleLabel = {
  closed: "尚未正式開賣",
  open: "販售中",
  paused: "已暫停販售",
};

export default function CourseBagAwardDraft() {
  const headingId = useId();
  const courseListId = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [purchaseRules, setPurchaseRules] = useState<PurchaseRules>(defaultRules);
  const [sale, setSale] = useState<Sale | null>(null);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [savedAfterLock, setSavedAfterLock] = useState(false);
  const [task, setTask] = useState<"load" | "save" | "prepare" | null>("load");
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const lock = useRef(false);
  const busy = task !== null;
  const prices = Object.keys(purchaseRules).map(Number).filter(Number.isSafeInteger).sort((a, b) => b - a);
  const validRules = prices.length === defaultPrices.length && defaultPrices.every(price => {
    const limit = purchaseRules[price]?.limit;
    return Number.isInteger(limit) && limit >= 1 && limit <= 999999999;
  });

  function applyDraft(data: Draft) {
    setDraft(data);
    setSelected(data.selected.map(course => course.id));
    setPurchaseRules(data.purchaseRules ?? defaultRules);
    setDirty(false);
  }

  useEffect(() => {
    const abort = new AbortController();
    const init = { cache: "no-store", signal: abort.signal } as const;
    void readJson<Draft>(awardUrl, init)
      .then(data => { if (!abort.signal.aborted) applyDraft(data); })
      .catch(error => { if (!abort.signal.aborted) setFailure(errorText(error)); })
      .finally(() => { if (!abort.signal.aborted) setTask(null); });
    void readJson<Sale>(saleUrl, init)
      .then(data => { if (!abort.signal.aborted) setSale(data); })
      .catch(() => {});
    return () => abort.abort();
  }, []);

  async function editCourses() {
    if (busy || lock.current) return;
    if (draft) { setEditing(!editing); return; }
    lock.current = true;
    setTask("load");
    setFailure("");
    try {
      applyDraft(await readJson<Draft>(awardUrl, { cache: "no-store" }));
      setEditing(true);
    } catch (error) { setFailure(errorText(error)); }
    finally { lock.current = false; setTask(null); }
  }

  async function write(action: "save" | "prepare") {
    if (busy || lock.current || !draft || !selected.length || !validRules || (action === "prepare" && dirty)) return;
    lock.current = true;
    setTask(action);
    setFailure("");
    setNotice("");
    const prepare = action === "prepare";
    try {
      const result = await readJson<{ candidate: Candidate }>(awardUrl, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prepare ? { action: "prepare" } : { courseIds: selected, purchaseRules }),
      });
      if (prepare) {
        setCandidate(result.candidate);
        setSavedAfterLock(false);
        setNotice("已鎖定待審版本，正式設定未變更。");
      } else {
        setDirty(false);
        if (candidate) setSavedAfterLock(true);
        setNotice("優惠設定已儲存為草稿，正式設定未變更。");
      }
    } catch (error) { setFailure(errorText(error)); }
    finally { lock.current = false; setTask(null); }
  }

  return (
    <section className={styles.panel} aria-labelledby={headingId}>
      <header className={styles.header}>
        <h2 id={headingId}>福袋優惠設定</h2>
        <span className={styles.badge}>{dirty ? "草稿有未儲存變更" : "優惠草稿"}</span>
      </header>

      {task === "load" && <p role="status">讀取優惠設定中…</p>}

      {draft && <fieldset className={styles.priceFieldset} disabled={busy}>
        <legend>指定課程優惠價</legend>
        <div className={styles.cards}>
          {prices.map(price => <div key={price} className={styles.card}>
            <p className={styles.price}><strong>NT$ {price.toLocaleString("zh-TW")}</strong><span>／堂</span></p>
            <div className={styles.cardFields}>
              <label>購買上限 <input aria-label={`NT$ ${price} 購買上限`} type="number" min={1} max={999999999} step={1}
                value={purchaseRules[price]?.limit || ""} onChange={event => {
                  setPurchaseRules(old => ({ ...old, [price]: { ...old[price], limit: Number(event.target.value) } }));
                  setDirty(true);
                }} /><small>堂</small></label>
              <label>購買方式 <select aria-label={`NT$ ${price} 購買方式`} value={purchaseRules[price]?.mode}
                onChange={event => {
                  const mode = event.target.value === "once" ? "once" : "cumulative";
                  setPurchaseRules(old => ({ ...old, [price]: { ...old[price], mode } }));
                  setDirty(true);
                }}>
                <option value="cumulative">分次累積</option>
                <option value="once">一次購買</option>
              </select></label>
            </div>
          </div>)}
        </div>
      </fieldset>}

      <div className={styles.courseSection}>
        <div className={styles.courseHeader}>
          <div><h3>適用課程</h3>{draft && <p>已選 {selected.length} 門課程</p>}</div>
          <button type="button" className={styles.secondary} disabled={busy}
            aria-expanded={editing} aria-controls={courseListId} onClick={() => void editCourses()}>
            {editing ? "收合適用課程" : "編輯適用課程"}
          </button>
        </div>
        <div id={courseListId} hidden={!editing}>
          {editing && draft && <fieldset className={styles.courses} disabled={busy}>
            <legend className="sr-only">適用課程複選</legend>
            {draft.choices.length === 0 && <p>目前沒有可選課程。</p>}
            {draft.choices.map(course => <label key={course.id}>
              <input type="checkbox" checked={selected.includes(course.id)} onChange={event => {
                const checked = event.target.checked;
                setSelected(old => checked ? [...old, course.id] : old.filter(id => id !== course.id));
                setDirty(true);
              }} />
              <span>{course.name}</span>
            </label>)}
          </fieldset>}
        </div>
      </div>

      <section className={styles.usage}>
        <h3>使用規則</h3>
        <ul>
          <li>加購項目另計。</li>
          <li>每門課程限使用一份優惠。</li>
          <li>限會員本人使用。</li>
          <li>不得與其他優惠併用。</li>
          <li>無使用期限。</li>
        </ul>
      </section>

      <div className={styles.saveRow}>
        <button type="button" className={styles.primary} disabled={!draft || busy || !selected.length || !validRules}
          onClick={() => void write("save")}>{task === "save" ? "儲存中…" : "儲存優惠設定"}</button>
        <p>儲存只更新草稿。</p>
      </div>

      <details className={styles.advanced}>
        <summary>進階設定</summary>
        <div className={styles.advancedBody}>
          <div className={styles.stage}>
            <h3>草稿與待審版本</h3>
            <p>鎖定會保留已儲存的課程、獎項與使用規則，交由既有流程核准。</p>
            <button type="button" className={styles.secondary} disabled={!draft || busy || dirty || !selected.length || !validRules}
              onClick={() => void write("prepare")}>{task === "prepare" ? "鎖定中…" : "鎖定已儲存草稿為待審版本"}</button>
            {dirty && <p>請先儲存變更，再鎖定待審版本。</p>}
            {candidate && <dl className={styles.versions}>
              <div><dt>本次鎖定的資格規則</dt><dd>V{candidate.ruleVersion}</dd></div>
              <div><dt>待審版本編號</dt><dd>{candidate.id}</dd></div>
              {candidate.preparedAt && <div><dt>鎖定時間</dt><dd>{new Date(candidate.preparedAt).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })}</dd></div>}
            </dl>}
            {savedAfterLock && <p>草稿已有較新的儲存內容。上方待審版本仍保留當時設定。</p>}
          </div>
          <div className={styles.stage}>
            <h3>正式生效</h3>
            <p>正式版本須另行核准。以下顯示目前販售狀態。</p>
            <dl className={styles.versions}>
              <div><dt>販售狀態</dt><dd>{sale ? saleLabel[sale.state] : "未取得販售狀態"}</dd></div>
              {sale?.releaseId && <div><dt>正式版本編號</dt><dd>{sale.releaseId}</dd></div>}
            </dl>
          </div>
        </div>
      </details>

      {notice && <p role="status" className={styles.notice}>{notice}</p>}
      {failure && <p role="alert" className={styles.failure}>{failure}</p>}
    </section>
  );
}

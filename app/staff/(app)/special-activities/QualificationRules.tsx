"use client";
import { useState, type ReactNode } from "react";
import { catalogKinds, draftRule, ruleKinds, type Catalog, type CatalogKind, type Kind, type Rule } from "@/lib/special-activities/qualification";
const url = "/api/staff/special-activities/rules";
const field = "min-h-11 min-w-0 w-full rounded-lg border border-[#d8c6b9] bg-white px-3 py-2 text-[#472931] focus-visible:outline-2 focus-visible:outline-[#792d45] disabled:opacity-50";
const card = "space-y-3 rounded-xl border border-[#e5d6cb] bg-[#fffaf5] p-4";
const heading = "font-semibold text-[#742d43]";
const modes = { manual: "手動", automatic: "自動", mixed: "混合" };
const titles = { perGrant: "每次贈送次數", activityCap: "活動期間每人上限", dailyCap: "每日每人上限", monthlyCap: "每月每人上限", validDays: "資格有效天數" };
const primaryKinds: Kind[] = ["line_member", "product", "single_spend", "service", "package", "member"];
const unavailable = new Set<Kind>(["top_up", "check_in", "group"]);
const checkoutKinds = new Set<Kind>(["line_member", "product", "package", "single_spend", "member", "manual"]);

export default function QualificationRules({ activity, diagnostics }: { activity: string; diagnostics?: ReactNode }) {
  const [draft,setDraft]=useState<Rule>(draftRule);
  const [version,setVersion]=useState<number|null>(null);
  const [options,setOptions]=useState<Catalog>({});
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [matches,setMatches]=useState<Record<number,string>>({});
  const [transaction,setTransaction]=useState("");
  async function run(action:"load"|"save"|"preview"|"checkout") {
    if(busy)return;
    setBusy(true);setNotice("");
    try {
      const response=action==="load"?await fetch(url+"?activity="+encodeURIComponent(activity),{cache:"no-store"}):
        await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action,id:activity,version,configuration:draft,transactionId:transaction,
            matches:draft.conditions.map((_,index)=>matches[index]==="yes"?true:matches[index]==="no"?false:null)})});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||"操作未完成");
      if(action==="load"){setDraft(data.configuration??draftRule);setVersion(data.version);setOptions(data.options);setMatches({});}
      if(action==="save"){setVersion(data.version);setNotice("資格規則版本 "+data.version+" 已儲存。");}
      if(action==="preview"||action==="checkout")setNotice(data.matched===null?"資料不足，無法判定。":data.matched?"符合規則。":"未符合規則。");
    }catch(error){setNotice(error instanceof Error?error.message:"操作暫時無法完成");}
    finally{setBusy(false);}
  }
  function patchCondition(index: number, kind: Kind, value: string) {
    setDraft(previous => ({
      ...previous,
      conditions: previous.conditions.map((row, position) => position === index ? {kind, value} : row),
    }));
    setMatches({});
  }

  function limit(name: keyof typeof titles) {
    return <label className="grid gap-1">
      {titles[name]}
      <input type="number" min={1} max={name === "validDays" ? 3650 : 100} step={1}
        className={field} value={draft[name] || ""}
        onChange={e => setDraft({...draft, [name]: Number(e.target.value)})}/>
    </label>;
  }

  function conditionEditor(index: number) {
    const condition = draft.conditions[index];
    const optionsForKind = catalogKinds.includes(condition.kind as CatalogKind)
      ? options[condition.kind as CatalogKind] ?? [] : undefined;
    const needsValue = ["single_spend", "total_spend", "treatment_count"].includes(condition.kind);
    const kinds = primaryKinds.includes(condition.kind)
      ? primaryKinds : [...primaryKinds, condition.kind];
    return <div key={index} className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
      <select aria-label={"資格條件 " + (index + 1)} className={field} value={condition.kind}
        onChange={e => patchCondition(index, e.target.value as Kind, "")}>
        {kinds.map(kind => <option key={kind} value={kind} disabled={unavailable.has(kind)}>{ruleKinds[kind]}</option>)}
      </select>
      {optionsForKind && <select aria-label={ruleKinds[condition.kind]} className={field} value={condition.value}
        onChange={e => patchCondition(index, condition.kind, e.target.value)}>
        <option value="">{optionsForKind.length ? "請選擇" : "目前無有效正式項目"}</option>
        {condition.value && !optionsForKind.some(item => item.id === condition.value) && <option value={condition.value} disabled>原選項已失效</option>}
        {optionsForKind.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}
      {needsValue && <input aria-label={ruleKinds[condition.kind]} placeholder={ruleKinds[condition.kind]}
        className={field} inputMode="decimal" value={condition.value}
        onChange={e => patchCondition(index, condition.kind, e.target.value)}/>}
      <button type="button" className={field + " sm:col-start-3"} disabled={draft.conditions.length === 1}
        onClick={() => {
          setDraft({...draft, conditions: draft.conditions.filter((_, position) => position !== index)});
          setMatches({});
        }}>移除此條件</button>
    </div>;
  }

  const checkoutAllowed = draft.mode !== "manual" && draft.conditions.every(condition => checkoutKinds.has(condition.kind));
  const limitsValid = Number.isInteger(draft.perGrant) && Number.isInteger(draft.activityCap) &&
    draft.perGrant >= 1 && draft.activityCap <= 100 &&
    draft.perGrant <= draft.dailyCap && draft.dailyCap <= draft.monthlyCap && draft.monthlyCap <= draft.activityCap;
  const conditionsText = draft.conditions.map(({kind, value}) => {
    if (catalogKinds.includes(kind as CatalogKind)) {
      const name = options[kind as CatalogKind]?.find(item => item.id === value)?.name;
      return ruleKinds[kind] + "「" + (name ?? "待選擇") + "」";
    }
    return ruleKinds[kind] + (value ? " " + value : "");
  }).join(draft.logic === "AND" ? "，且" : "，或");

  return <section className="space-y-4 border-t border-[#e5d6cb] pt-4 text-sm text-[#472931]">
    <h3 className={heading + " text-lg"}>活動資格設定</h3>
    {version === null ? <button type="button" className={field + " sm:w-auto"} disabled={busy}
      onClick={() => void run("load")}>{busy ? "讀取中…" : "開啟資格設定"}</button> :
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <fieldset className={card}>
          <legend className={heading}>1. 如何發放資格</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {Object.entries(modes).map(([mode, label]) => <label key={mode}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-[#d8c6b9] bg-white px-3 py-2 has-checked:border-[#792d45] has-checked:bg-[#f4e5e9]">
              <input type="radio" name={"qualification-mode-" + activity} value={mode} className="accent-[#792d45]"
                checked={draft.mode === mode} onChange={() => setDraft({...draft, mode: mode as Rule["mode"]})}/>
              {label}
            </label>)}
          </div>
        </fieldset>
        <fieldset className={card}>
          <legend className={heading}>2. 顧客如何取得資格</legend>
          {draft.conditions.map((_, index) => conditionEditor(index))}
        </fieldset>
        <fieldset className={card}>
          <legend className={heading}>3. 贈送次數與上限</legend>
          <div className="grid gap-3 sm:grid-cols-2">{limit("perGrant")}{limit("activityCap")}</div>
        </fieldset>
        <details className={card}>
          <summary className={heading + " cursor-pointer py-2"}>進階設定</summary>
          <label className="grid gap-1">多個條件如何判斷
            <select className={field} value={draft.logic} onChange={e => setDraft({...draft, logic: e.target.value as Rule["logic"]})}>
              <option value="AND">全部符合（AND）</option><option value="OR">任一符合（OR）</option>
            </select>
          </label>
          <label className="grid gap-1">新增條件
            <select className={field} value="" disabled={draft.conditions.length >= 12} onChange={e => {
              const kind = e.target.value as Kind;
              if (kind && !unavailable.has(kind)) setDraft({...draft, conditions: [...draft.conditions, {kind, value: ""}]});
            }}>
              <option value="">選擇要新增的條件</option>
              {(Object.entries(ruleKinds) as [Kind, string][]).map(([kind, label]) =>
                <option key={kind} value={kind} disabled={unavailable.has(kind)}>{label}{unavailable.has(kind) ? "（尚未串接）" : ""}</option>)}
            </select>
          </label>
          <div className="grid gap-3 sm:grid-cols-3">{limit("dailyCap")}{limit("monthlyCap")}{limit("validDays")}</div>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="accent-[#792d45]" checked={draft.checkoutActive === true}
              disabled={!checkoutAllowed && !draft.checkoutActive}
              onChange={e => setDraft({...draft, checkoutActive: e.target.checked})}/>
            啟用結帳自動核發
          </label>
          {!checkoutAllowed && <p>結帳自動核發須選擇自動或混合，且所有條件均須已支援。指定療程目前無法由結帳自動核發。</p>}
        </details>
        <div className={card}>
          <h4 className={heading}>活動規則摘要</h4>
          <p className="break-words">{modes[draft.mode]}發放。資格條件為{conditionsText}。每次贈送 {draft.perGrant || "—"} 次，活動期間每人最多 {draft.activityCap || "—"} 次。</p>
          {draft.mode !== "manual" && <p>結帳自動核發{draft.checkoutActive && checkoutAllowed ? "已勾選，儲存後生效。" : "未啟用，可在進階設定確認。"} </p>}
          {!limitsValid && <p>次數須依序為每次 ≤ 每日 ≤ 每月 ≤ 活動期間。請展開進階設定調整上限。</p>}
          {draft.checkoutActive && !checkoutAllowed && <p>請在進階設定取消勾選結帳自動核發，或改用支援的模式及條件。</p>}
          <button type="button" disabled={!limitsValid || (draft.checkoutActive === true && !checkoutAllowed)}
            className="min-h-11 w-full rounded-lg bg-[#792d45] px-4 py-2 font-semibold text-white disabled:opacity-50 sm:w-auto"
            onClick={() => void run("save")}>儲存活動設定</button>
        </div>
      </fieldset>}
    {(version !== null || diagnostics) && <details className={card}>
          <summary className={heading + " cursor-pointer py-2"}>技術診斷</summary>
          {diagnostics}
          {version !== null && <fieldset disabled={busy} className="min-w-0 space-y-3">
          <p>目前版本 {version || "尚未儲存"}。新版本適用於儲存後完成的結帳。</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {draft.conditions.map((condition, index) => <label className="grid gap-1" key={index}>
              模擬條件 {index + 1}：{ruleKinds[condition.kind]}
              <select className={field} value={matches[index] ?? ""} onChange={e => setMatches({...matches, [index]: e.target.value})}>
                <option value="">資料未知</option><option value="yes">符合</option><option value="no">不符合</option>
              </select>
            </label>)}
          </div>
          <button type="button" className={field + " sm:w-auto"} onClick={() => void run("preview")}>預覽條件組合</button>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
            <input aria-label="正式交易 UUID" placeholder="正式交易 UUID" className={field} value={transaction}
              onChange={e => setTransaction(e.target.value)}/>
            <button type="button" className={field} disabled={!transaction.trim()} onClick={() => void run("checkout")}>唯讀驗證結帳條件</button>
          </div>
          </fieldset>}
        </details>}
    {notice && <p role="status" className="break-words rounded-lg bg-[#f4e5e9] p-3">{notice}</p>}
  </section>;
}

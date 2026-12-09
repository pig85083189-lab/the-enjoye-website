"use client";

import { useState } from "react";
import { matchesTopUpAmount, parseTopUpAmount } from "@/lib/special-activities/top-up-amount";
import { catalogKinds, draftRule, ruleKinds, type Catalog, type CatalogKind, type Kind, type Rule } from "@/lib/special-activities/qualification";

import TopUpTierDrafts from "./TopUpTierDrafts";

const url = "/api/staff/special-activities/rules";
const field = "min-h-11 min-w-0 w-full rounded-lg border border-[#c9aa70] bg-white px-3 py-2 text-[#472931] disabled:opacity-50";
const card = "space-y-3 rounded-xl border border-[#ebdbb8] bg-[#faf5ed] p-4";
const heading = "font-semibold text-[#81152f]";
const modes = { manual: "員工手動授予", all_members: "所有有效 LINE 會員", automatic: "符合消費條件", mixed: "混合發放" };
const titles = { perGrant: "每次贈送抽獎次數", activityCap: "活動期間每人上限", dailyCap: "每日每人上限", monthlyCap: "每月每人上限", validDays: "消費資格有效天數" };
const consumption: Kind[] = ["product", "service", "package", "single_spend", "top_up"];
const protectedActivity = "1f394965-143c-4c0d-a24c-74ba09ecd90b";

export default function QualificationRules({ activity, onChanged }: { activity: string; onChanged?: () => Promise<void> }) {
  const legacy = activity === protectedActivity;
  const [draft, setDraft] = useState<Rule>(draftRule);
  const [version, setVersion] = useState<number | null>(null);
  const [options, setOptions] = useState<Catalog>({});
  const [search, setSearch] = useState<Record<string,string>>({});
  const [sampleTopUp, setSampleTopUp] = useState("");
  const [busy, setBusy] = useState(false);
  const [approvalVersion, setApprovalVersion] = useState<{version:number;updated_at:string;fingerprint:string;rules:string;tiers:{
    name:string;poolId?:string;productName:string;price:number;minimum:string;maximum:string|null;perMember:number|null;
    pool:{name:string;stock:number;weight:number;policy:{amount:number}}[];
  }[];statistics?:Record<string,{paid:number;drawn:number;settled:number;prizes:{name:string;remaining:number}[]}>} | null>(null);
  const [notice, setNotice] = useState("");
  const bagKind = draft.oilBag ? "oil" : draft.courseBag ? "course" : "";
  const bag = draft.oilBag ?? draft.courseBag;
  const paidBag = Boolean(bag || draft.topUpTiers);
  const needsRules = draft.mode === "automatic" || draft.mode === "mixed";
  const kinds: Kind[] = legacy ? ["product", "line_member", "package", "single_spend", "member", "manual"] : [...consumption, "member"];

  async function run(action: "load" | "save") {
    if (busy) return;
    setBusy(true);
    setApprovalVersion(null);
    setNotice("");
    try {
      const response = action === "load" ? await fetch(url + "?activity=" + encodeURIComponent(activity), { cache: "no-store" })
        : await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action,id:activity,version,configuration:draft})});
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "操作未完成");
      if (action === "load") {
        setDraft(data.configuration ?? draftRule);
        setOptions(data.options);
      } else {
        setNotice("資格設定已儲存，版本 " + data.version + "。");
        await onChanged?.();
      }
      setVersion(data.version);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "操作暫時無法完成");
    } finally {
      setBusy(false);
    }
  }

  async function reviewTopUp() {
    setBusy(true);
    setNotice("");
    try {
      const endpoint="/api/staff/special-activities/enable";
      const response = approvalVersion
        ? await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action:"approveTopUp",id:activity,ruleVersion:approvalVersion.version,updated_at:approvalVersion.updated_at,fingerprint:approvalVersion.fingerprint})})
        : await fetch(endpoint+"?"+new URLSearchParams({activity,approval:"topUp"}),{cache:"no-store"});
      const data=await response.json();
      if (!response.ok) throw Error(data.error || "核准未完成");
      if (approvalVersion) {
        setApprovalVersion(null);
        setNotice("儲值福袋版本 "+data.version+" 已核准，販售維持關閉。");
        await onChanged?.();
      } else {
        setApprovalVersion(data);
      }
    } catch (error) {
      setApprovalVersion(null);
      setNotice(error instanceof Error ? error.message : "核准未完成");
    } finally {setBusy(false);}
  }

  function selectMode(mode: Rule["mode"]) {
    const conditions = mode === "all_members" ? [{kind:"line_member" as const,value:""}]
      : mode === "manual" ? [{kind:"manual" as const,value:""}]
      : draft.conditions.filter(condition => kinds.includes(condition.kind) && condition.kind !== "manual");
    setDraft({ ...draft, mode, ...((mode!=="automatic")?{topUpTiers:undefined,oilBag:undefined,courseBag:undefined}:{}), conditions: conditions.length ? conditions : [{kind:"product",value:""}] });
  }

  function limit(name: keyof typeof titles) {
    return <label className="grid gap-1">{titles[name]}
      <input type="number" min={1} max={name === "validDays" ? 3650 : 100} step={1} className={field}
        value={draft[name] || ""} onChange={e => {
          const value = Number(e.target.value);
          setDraft(old => name === "activityCap" && !legacy
            ? { ...old,activityCap:value,dailyCap:value,monthlyCap:value }
            : { ...old,[name]:value });
        }}/>
    </label>;
  }

  function conditionEditor(index: number) {
    const condition = draft.conditions[index];
    const catalog = catalogKinds.includes(condition.kind as CatalogKind) ? options[condition.kind as CatalogKind] ?? [] : null;
    const selected = [condition.value, ...(condition.alternatives ?? []).map(row => row.value)].filter(Boolean);
    const term = (search[condition.kind] ?? "").trim().toLowerCase();
    const changeItems = (items: string[]) => setDraft(previous => ({
      ...previous,
      conditions: previous.conditions.map((row, position) => position === index ? {
        kind: row.kind, value: items[0] ?? "", ...(items.length > 1 ? { alternatives: items.slice(1).map(value => ({value})) } : {}),
      } : row),
    }));
    const values = kinds.includes(condition.kind) ? kinds : [...kinds, condition.kind];
    const change = (kind: Kind, value: string) =>
      setDraft(previous =>({...previous,conditions:previous.conditions.map((row,position)=>position===index?{kind,value,...(kind==="top_up"?{amountMode:"exact" as const,maximum:null}:{})}:row)}));
    const topUp = parseTopUpAmount(condition);
    const patchTopUp = (patch: Partial<typeof condition>) => setDraft(previous => ({
      ...previous, conditions: previous.conditions.map((row, position) => position === index ? {...row,...patch} : row),
    }));
    return <div key={index} className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
      <select aria-label={"資格條件 " + (index + 1)} className={field} value={condition.kind}
        onChange={e => change(e.target.value as Kind, "")}>
        {values.map(kind => <option key={kind} value={kind}>{ruleKinds[kind]}</option>)}
      </select>
      {catalog && !legacy && condition.kind !== "member" && <div className="space-y-2">
        <input className={field} aria-label={"搜尋" + ruleKinds[condition.kind]} placeholder="搜尋正式項目"
          value={search[condition.kind] ?? ""} onChange={e => setSearch({...search,[condition.kind]:e.target.value})}/>
        <div className="max-h-40 space-y-2 overflow-auto rounded-lg border border-[#ebdbb8] bg-white p-2">
          {catalog.filter(item => selected.includes(item.id) || (item.active !== false && item.name.toLowerCase().includes(term)))
            .map(item => <label className="flex gap-2 break-words" key={item.id}>
              <input type="checkbox" checked={selected.includes(item.id)} disabled={item.active === false && !selected.includes(item.id)}
                onChange={e => changeItems(e.target.checked ? [...selected,item.id] : selected.filter(id => id !== item.id))}/>
              {item.name}
            </label>)}
          {selected.filter(id => !catalog.some(item=>item.id===id)).map(id =>
            <button type="button" className="underline" key={id} onClick={()=>changeItems(selected.filter(value=>value!==id))}>移除已失效的項目</button>)}
        </div>
        <p className="text-xs">已選 {selected.length} 項。此條件中的任一項符合即成立。</p>
      </div>}
      {catalog && (legacy || condition.kind === "member") && <select aria-label={ruleKinds[condition.kind]} className={field} value={condition.value}
        onChange={e => change(condition.kind, e.target.value)}>
        <option value="">{catalog.length ? "請選擇正式項目" : "目前無正式項目"}</option>
        {condition.value && !catalog.some(item=>item.id===condition.value) &&
          <option value={condition.value} disabled>原項目已移除，請重新選擇</option>}
        {catalog.filter(item => item.active !== false || item.id === condition.value).map(item =>
          <option key={item.id} value={item.id}>{item.name}{item.active === false ? "（已停售／停用）" : ""}</option>)}
      </select>}
      {condition.kind==="top_up" && <div className="space-y-2">
        <label>金額判定
          <select className={field} value={condition.amountMode ?? "exact"} onChange={event =>
            patchTopUp({amountMode: event.target.value as typeof condition.amountMode, maximum: null})}>
            <option value="exact">完全符合指定金額</option>
            <option value="minimum">最低金額以上</option>
            <option value="range">金額區間（含上下限）</option>
          </select>
        </label>
        <label>{condition.amountMode==="exact"?"指定金額（元）":"最低金額（元）"}
          <input className={field} inputMode="numeric" value={condition.value} onChange={event=>patchTopUp({value:event.target.value})}/>
        </label>
        {condition.amountMode==="range" && <>
          <label className="flex gap-2"><input type="checkbox" checked={condition.maximum===null} onChange={event=>
            patchTopUp({maximum:event.target.checked?null:""})}/>最高金額無上限</label>
          {condition.maximum!==null&&<label>最高金額（元）
            <input className={field} inputMode="numeric" value={condition.maximum??""} onChange={event=>patchTopUp({maximum:event.target.value})}/>
          </label>}
        </>}
        {!topUp&&<p>請輸入有效整元金額，最高金額須大於或等於最低金額。</p>}
        {topUp&&sampleTopUp&&<p role="status">{matchesTopUpAmount(topUp,Number(sampleTopUp))?"符合此儲值條件":"不符合此儲值條件"}</p>}
      </div>}
      {condition.kind==="single_spend" && <input aria-label="單筆消費金額（元）" placeholder="金額（新台幣）"
        className={field} inputMode="decimal" value={condition.value} onChange={e=>change(condition.kind,e.target.value)}/>}
      <button type="button" className={field + " sm:col-start-3"} disabled={draft.conditions.length===1}
        onClick={()=>setDraft({...draft,conditions:draft.conditions.filter((_,position)=>index!==position)})}>移除此條件</button>
    </div>;
  }

  const valid = (!bag || Boolean(bag.productId)) && draft.conditions.every(condition=>condition.kind!=="top_up"||parseTopUpAmount(condition)!==null) && draft.perGrant >= 1 && draft.activityCap <= 100 && draft.perGrant <= draft.dailyCap &&
    draft.dailyCap <= draft.monthlyCap && draft.monthlyCap <= draft.activityCap;
  return <section className="space-y-4 text-sm text-[#472931]">
    {version === null ? <button type="button" className={field + " sm:w-auto"} disabled={busy}
      onClick={()=>void run("load")}>{busy ? "讀取中…" : "開啟資格設定"}</button> :
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <fieldset className={card}>
          <legend className={heading}>發放方式</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {Object.entries(modes).filter(([mode])=>!legacy||mode!=="all_members").map(([mode,label])=><label key={mode}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-[#c9aa70] bg-white px-3 py-2 has-checked:border-[#81152f] has-checked:bg-[#f4e5e9]">
              <input type="radio" name={"qualification-mode-"+activity} value={mode} className="accent-[#81152f]"
                checked={draft.mode===mode} onChange={()=>selectMode(mode as Rule["mode"])}/>{label}
            </label>)}
          </div>
          {draft.mode==="all_members"&&<p>活動啟用後，具有有效 LINE 會員身分的人可獲得一次資格。</p>}
          {draft.mode==="mixed"&&<p>可由員工手動核發，也可在有效交易符合條件後自動核發。</p>}
        </fieldset>
        {needsRules&&<fieldset className={card}>
          <legend className={heading}>消費條件</legend>
          {draft.conditions.map((_,index)=>conditionEditor(index))}
          {draft.conditions.some(condition=>condition.kind==="top_up")&&<details>
            <summary className="cursor-pointer">試算儲值金額</summary>
            <label>假設單筆實收本金（元）
              <input className={field} inputMode="numeric" value={sampleTopUp}
                onChange={event=>setSampleTopUp(event.target.value.replace(/[^0-9]/g,""))}/>
            </label>
            <p>只判定單筆已入帳本金，贈送金額與既有餘額不列入。</p>
          </details>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={field + " sm:w-auto"} disabled={draft.conditions.length>=12}
              onClick={()=>setDraft({...draft,conditions:[...draft.conditions,{kind:"product",value:""}]})}>＋ 新增條件</button>
            {draft.conditions.length>1&&<label>判斷方式 <select className={field} value={draft.logic}
              onChange={e=>setDraft({...draft,logic:e.target.value as Rule["logic"]})}>
              <option value="AND">全部符合</option><option value="OR">任一符合</option>
            </select></label>}
          </div>
        </fieldset>}
        {draft.mode==="automatic"&&!legacy&&!draft.topUpTiers&&<fieldset className={card}>
          <legend className={heading}>精油／課程自由福袋草稿</legend>
          <label className="block">福袋種類
            <select className={field} value={bagKind} onChange={event=>{
              const kind=event.target.value;
              setDraft(previous=>({...previous,oilBag:kind==="oil"?{productId:"",eligibleProducts:[]}:undefined,
                courseBag:kind==="course"?{productId:""}:undefined,
                conditions:kind?[{kind:kind==="oil"?"product":"service",value:""}]:previous.conditions}));
            }}><option value="">不使用</option><option value="oil">精油自由福袋</option><option value="course">課程自由福袋</option></select>
          </label>
          {bag&&<>
            <label className="block">加購福袋商品（NT$500）
              <select className={field} value={bag.productId} onChange={event=>{
                const productId=event.target.value;
                setDraft(previous=>({...previous,...(bagKind==="oil"?{oilBag:{productId,eligibleProducts:[]}}:{courseBag:{productId}})}));
              }}><option value="">選擇福袋商品</option>
                {(options.product??[]).filter(item=>item.price===500&&(item.active===true||(bagKind==="course"&&item.reference==="special-activity-new-course-bag"))&&item.id!=="5f915847-d724-44b9-b07e-06f94b1ef813")
                  .map(item=><option key={item.id} value={item.id}>{item.name}{item.active===false?"（僅可設草稿）":""}</option>)}
              </select>
            </label>
            <p>上方只設定一項{bagKind==="oil"?"商品":"療程"}條件，可複選正式品項。草稿儲存不會開放販售或抽獎。</p>
          </>}
        </fieldset>}
        {draft.mode==="automatic"&&!legacy&&!bag&&<TopUpTierDrafts activity={activity} tiers={draft.topUpTiers} products={options.product??[]}
          onChange={value=>setDraft({...draft,topUpTiers:value})}/>}
        {paidBag?<fieldset className={card}>
          <legend className={heading}>抽獎資格期限</legend>
          {limit("validDays")}
          <p>每袋以付款後的逐袋資格為準；不走通用資格贈送。</p>
        </fieldset>:<fieldset className={card}>
          <legend className={heading}>贈送次數與上限</legend>
          <div className="grid gap-3 sm:grid-cols-2">{limit("perGrant")}{limit("activityCap")}</div>
          {needsRules&&<details>
            <summary className="cursor-pointer py-2">進階上限與期限</summary>
            <div className="grid gap-3 sm:grid-cols-3">{limit("dailyCap")}{limit("monthlyCap")}{limit("validDays")}</div>
            {legacy&&<label><input type="checkbox" checked={draft.checkoutActive===true}
              onChange={e=>setDraft({...draft,checkoutActive:e.target.checked})}/>啟用結帳自動核發</label>}
          </details>}
        </fieldset>}
        {!legacy&&<p>{paidBag?"這是付費福袋草稿，不使用通用獎池啟用。":"儲存後，到活動總覽初始化獎池並正式啟用，才會開始核發資格。"}</p>}
        {!valid&&<p>{paidBag?"請確認福袋商品及資格條件。":"次數須依序為每次 ≤ 每日 ≤ 每月 ≤ 活動期間。"}</p>}
        <button type="button" disabled={!valid} className="min-h-11 rounded-lg bg-[#81152f] px-4 py-2 font-semibold text-white disabled:opacity-50"
          onClick={()=>void run("save")}>儲存資格設定</button>
        {draft.topUpTiers&&<section className={card}>
          <h3 className={heading}>儲值福袋發布核准</h3>
          <p>請先儲存級距並發布活動展示與條款。核准使用雲端已儲存版本。</p>
          {approvalVersion&&<>
            <p>資格版本 {approvalVersion.version} · 核准後販售仍關閉。</p>
            <p className="whitespace-pre-wrap">{approvalVersion.rules}</p>
            <ul className="space-y-2">{approvalVersion.tiers.map(tier=><li key={tier.name+":"+tier.minimum}>
              <p>{tier.name} · {tier.productName} · NT$ {tier.price.toLocaleString("zh-TW")} · 儲值 {tier.minimum===tier.maximum?tier.minimum:tier.minimum+"–"+(tier.maximum??"無上限")}</p>
              <p>每筆一袋 · 每位會員 {tier.perMember===null?"不限":tier.perMember+" 袋"}</p>
              {tier.poolId&&approvalVersion.statistics?.[tier.poolId]&&<p>
                已付款 {approvalVersion.statistics[tier.poolId].paid} 袋・已抽 {approvalVersion.statistics[tier.poolId].drawn} 袋・已入帳 {approvalVersion.statistics[tier.poolId].settled} 筆
              </p>}
              <ul>{tier.pool.map((prize,index)=><li key={index}>{prize.name} · 實付 {100-prize.policy.amount}% · 剩餘庫存 {tier.poolId?approvalVersion.statistics?.[tier.poolId]?.prizes[index]?.remaining??prize.stock:prize.stock} · 權重 {prize.weight}</li>)}</ul>
            </li>)}</ul>
          </>}
          <button type="button" className={field+" sm:w-auto"} disabled={busy} onClick={()=>void reviewTopUp()}>
            {approvalVersion?"確認核准版本":"核對發布版本"}
          </button>
        </section>}
      </fieldset>}
    {notice&&<p role="status" className="break-words rounded-lg bg-[#f4e5e9] p-3">{notice}</p>}
  </section>;
}

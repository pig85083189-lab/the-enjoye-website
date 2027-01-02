"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { formatTwd } from "@/lib/commerce/money";

type Service = { id: string; name: string; is_active: boolean };
type Component={kind:"SERVICE"|"CUSTOM";id:string;name:string;units:number};
type Addon={id:string;name:string;all_services:boolean;serviceIds:string[]};
type Definition = { id: string; name: string; session_count: number; price_minor: number; is_active: boolean; included_services: Array<{ serviceId: string }>; component_plan?: Component[]; updated_at:string; validity_days:number|null };
export function RemotePackagePlans({ organizationId }: { organizationId: string }) {
  const [services, setServices] = useState<Service[]>([]);
  const [definitions, setDefinitions] = useState<Definition[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogReady, setCatalogReady] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [sessions, setSessions] = useState("10");
  const [price, setPrice] = useState("");
  const [days, setDays] = useState("");
  const [saving, setSaving] = useState(false);
  const [advanced,setAdvanced]=useState(false);
  const [separate,setSeparate]=useState(false);
  const [addons,setAddons]=useState<Addon[]>([]);
  const [addonUnits,setAddonUnits]=useState<Record<string,string>>({});
  const [mainUnits,setMainUnits]=useState<Record<string,string>>({});
  const [editing,setEditing]=useState<Definition|null>(null);
  const [togglingId,setTogglingId]=useState("");
  const [toggleError,setToggleError]=useState<Record<string,string>>({});
  const eligible=addons.filter(a=>a.all_services||a.serviceIds.some(id=>selected.includes(id)));
  function reset(){setName("");setSelected([]);setPrice("");setDays("");setSeparate(false);setMainUnits({});setAddonUnits({});setEditing(null);}
  function edit(plan:Definition){
    const parts=plan.component_plan??[];
    setEditing(plan);setSeparate(true);setName(plan.name);setPrice(String(plan.price_minor));setDays(plan.validity_days===null?"":String(plan.validity_days));
    setSelected(parts.filter(x=>x.kind==="SERVICE").map(x=>x.id));
    setMainUnits(Object.fromEntries(parts.filter(x=>x.kind==="SERVICE").map(x=>[x.id,String(x.units)])));
    setAddonUnits(Object.fromEntries(parts.filter(x=>x.kind==="CUSTOM").map(x=>[x.id,String(x.units)])));
  }
  async function load() {
    setLoading(true);
    setCatalogReady(false);
    try {
      const response = await fetch("/api/staff/packages/definitions?" + new URLSearchParams({ organizationId }), { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "無法讀取正式套票");
      setDefinitions(data.definitions);
      setServices(data.services);setAdvanced(data.advanced===true);setAddons(data.addons??[]);
      setCatalogReady(true);
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "無法讀取正式套票"); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [organizationId]);
  async function toggleActive(plan:Definition) {
    setTogglingId(plan.id);
    setToggleError(prev=>({...prev,[plan.id]:""}));
    try {
      const response = await fetch("/api/staff/packages/definitions", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, definitionId: plan.id, isActive: !plan.is_active, revision: plan.updated_at }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "狀態變更失敗");
      setDefinitions(prev=>prev.map(d=>d.id===plan.id?{...d,is_active:data.isActive,updated_at:data.updatedAt}:d));
      if (editing?.id===plan.id && !data.isActive) reset();
    } catch (err) {
      setToggleError(prev=>({...prev,[plan.id]:err instanceof Error ? err.message : "狀態變更失敗"}));
    } finally { setTogglingId(""); }
  }
  async function save() {
    if (!catalogReady) return;
    if (!name.trim() || !selected.length || !Number.isSafeInteger(Number(sessions)) || Number(sessions) < 1 ||
      !/^\d+$/.test(price) || (days && (!/^\d+$/.test(days) || Number(days) < 1))) {
      setError("請填寫套票名稱、指定療程、有效堂數及非負整數價格");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/staff/packages/definitions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, name: name.trim(), serviceIds: selected, sessionCount: Number(sessions),
          priceMinor: Number(price), validityDays: days ? Number(days) : null,
          ...(separate?{mainComponents:selected.map(id=>({id,units:Number(mainUnits[id]??sessions)})),
            addonComponents:Object.entries(addonUnits).map(([id,count])=>({id,units:Number(count)}))}:{}),
          ...(editing?{definitionId:editing.id,revision:editing.updated_at}:{}) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "建立失敗");
      reset();
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "建立失敗"); }
    finally { setSaving(false); }
  }
  return <div className="space-y-4">
    <h1 className="text-xl font-semibold text-text">正式套票方案</h1>
    <p className="text-sm text-secondary-text">套票僅限指定療程使用。購買與扣堂數待交易驗證完成後開放。</p>
    {error ? <p role="alert" className="text-sm text-[#B07A4A]">{error}</p> : null}
    <Card padding="md" className="space-y-3">
      <h2 className="font-semibold">{editing?"編輯套票方案":"新增指定療程套票"}</h2>
      <label className="block text-sm">套票名稱<input className="mt-1 w-full rounded-xl border border-border p-3" value={name} onChange={e => setName(e.target.value)} maxLength={120}/></label>
      <fieldset><legend className="text-sm">指定療程</legend>
        {loading ? <p className="text-sm">讀取療程中…</p> : !catalogReady ? <button type="button" className="text-sm underline" onClick={() => void load()}>療程讀取失敗，重新讀取</button> : !services.some(s => s.is_active) ? <p className="text-sm">目前沒有已啟用療程</p> : null}
        {services.filter(s => s.is_active).map(s => <label key={s.id} className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={selected.includes(s.id)} onChange={e => setSelected(prev => e.target.checked ? [...prev,s.id] : prev.filter(id => id !== s.id))}/>{s.name}
        </label>)}
      </fieldset>
      {advanced&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={separate} disabled={Boolean(editing)}
        onChange={e=>setSeparate(e.target.checked)}/>獨立計算主課程與加購次數</label>}
      {separate&&<fieldset className="space-y-2">
        <legend>各項目使用次數</legend>
        {selected.map(id=><label key={id} className="flex items-center justify-between gap-2">
          {services.find(row=>row.id===id)?.name}
          <input aria-label="主課程堂數" type="number" min="1" max="10000" className="w-24 rounded border p-2"
            value={mainUnits[id]??sessions} onChange={e=>setMainUnits({...mainUnits,[id]:e.target.value})}/>
        </label>)}
        {eligible.map(addon=><div key={addon.id} className="flex justify-between gap-2">
          <label><input type="checkbox" checked={addon.id in addonUnits} onChange={event=>{
            if(event.target.checked)setAddonUnits({...addonUnits,[addon.id]:"1"});
            else setAddonUnits(Object.fromEntries(Object.entries(addonUnits).filter(([id])=>id!==addon.id)));
          }}/>{addon.name}</label>
          {addon.id in addonUnits&&<input aria-label={addon.name+" 使用次數"} type="number" min="1" max="10000" className="w-24 rounded border p-2"
            value={addonUnits[addon.id]} onChange={e=>setAddonUnits({...addonUnits,[addon.id]:e.target.value})}/>}
        </div>)}
        {Object.keys(addonUnits).filter(id=>!eligible.some(a=>a.id===id)).map(id=><button key={id} type="button" className="underline"
          onClick={()=>setAddonUnits(Object.fromEntries(Object.entries(addonUnits).filter(([key])=>key!==id)))}>移除無法使用的加購</button>)}
      </fieldset>}
      <div className="grid grid-cols-2 gap-3">
        {!separate&&<label className="text-sm">總堂數<input type="number" min="1" step="1" className="mt-1 w-full rounded-xl border border-border p-3" value={sessions} onChange={e=>setSessions(e.target.value)}/></label>}
        <label className="text-sm">售價（元）<input type="number" min="0" step="1" className="mt-1 w-full rounded-xl border border-border p-3" value={price} onChange={e=>setPrice(e.target.value)}/></label>
      </div>
      <label className="block text-sm">有效天數（留空表示不限制）<input type="number" min="1" step="1" className="mt-1 w-full rounded-xl border border-border p-3" value={days} onChange={e=>setDays(e.target.value)}/></label>
      <Button onClick={() => void save()} disabled={saving || loading || !catalogReady || !services.some(s => s.is_active)}>{saving?"儲存中…":editing?"儲存套票方案":"建立正式套票方案"}</Button>
      {editing&&<Button onClick={reset} disabled={saving}>取消編輯</Button>}
    </Card>
    <Card padding="md" className="space-y-3">
      <h2 className="font-semibold">正式方案列表</h2>
      {loading ? <p className="text-sm">讀取中…</p> : !catalogReady ? <p className="text-sm">方案讀取失敗，請重新讀取</p> : definitions.length === 0 ? <p className="text-sm text-secondary-text">目前尚無正式套票方案</p> :
        definitions.map(d => <div key={d.id} className="rounded-xl border border-border p-3">
          <p className="font-medium">{d.name}</p>
          <p className="text-sm text-secondary-text">{d.session_count} 堂 · {formatTwd(d.price_minor)} · {d.is_active ? "販售中" : "停售"}</p>
          {d.component_plan?.map(item=><p className="text-xs text-secondary-text" key={item.kind+item.id}>{item.name} · {item.units} {item.kind==="SERVICE"?"堂":"次"}</p>)}
          {advanced&&d.is_active&&d.component_plan?.length&&<Button onClick={()=>edit(d)}>編輯套票方案</Button>}
          <Button onClick={()=>void toggleActive(d)} disabled={togglingId===d.id}>{togglingId===d.id?"處理中…":d.is_active?"停售":"恢復販售"}</Button>
          {toggleError[d.id]?<p role="alert" className="text-sm text-[#B07A4A]">{toggleError[d.id]}</p>:null}
          <p className="text-xs text-secondary-text">{(d.included_services ?? []).map(item => services.find(s => s.id === item.serviceId)?.name ?? "未知療程").join("、")}</p>
        </div>)}
    </Card>
  </div>;
}

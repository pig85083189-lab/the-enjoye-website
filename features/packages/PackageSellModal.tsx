"use client";

import { useEffect, useMemo, useState } from "react";
import { CheckoutPanel } from "@/features/checkout/CheckoutPanel";
import type { CheckoutDraft, Transaction } from "@/lib/commerce/domain";
import type { CheckoutWorkspaceItem } from "@/lib/commerce/checkout-workspace-derived";
import Link from "next/link";
import { Search, X } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { formatTwd } from "@/lib/commerce/money";
import type { PackageDefinition } from "@/lib/packages/domain";
import { planValidityLabel } from "@/lib/packages/package-plans-derived";
import {
  canStartPackageSale,
  filterDefinitionsForPackagePicker,
} from "@/lib/packages/packages-workspace-derived";
import { cn } from "@/lib/utils";
import type { Customer } from "@/types";

interface PackageSellModalProps {
  open: boolean;
  organizationId: string;
  locationId: string;
  staffId: string;
  customers: Customer[];
  definitions: PackageDefinition[];
  serviceNames?: Record<string, string>;
  initialCustomerId?: string | null;
  onClose: () => void;
}

type WalletPurchase = {
  checkoutAppId: string;
  expectedUpdatedAt: string;
  payments: { method: string; amount: number }[];
};

export function PackageSellModal({
  open,
  organizationId,
  locationId,
  staffId,
  customers,
  serviceNames = {},
  initialCustomerId = null,
  onClose,
}: PackageSellModalProps) {
  const [query, setQuery] = useState("");
  const [defQuery, setDefQuery] = useState("");
  const [customerId, setCustomerId] = useState<string | null>(initialCustomerId);
  const [definitionId, setDefinitionId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [activityAwards,setActivityAwards]=useState<{award_id:string;name:string;original_amount:number;amount:number}[]|null>(null);
  const [activityAward,setActivityAward]=useState("");
  const [awardRequest,setAwardRequest]=useState<string|null>(null);
  const [awardSecondMethod,setAwardSecondMethod]=useState("");
  const [awardFirstAmount,setAwardFirstAmount]=useState(0);
  const [previewOnly, setPreviewOnly] = useState(false);
  const [receiptNumber, setReceiptNumber] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("CASH");
  const [paymentStatus, setPaymentStatus] = useState<"idle"|"busy"|"ready"|"done">("idle");
  const [financeDraft, setFinanceDraft] = useState<{id:string;updatedAt:string}|null>(null);
  const [paymentError, setPaymentError] = useState("");
  const [checkoutId, setCheckoutId] = useState<string | null>(null);
  const [awardEnabled,setAwardEnabled]=useState(false);
  const [paymentEnabled, setPaymentEnabled] = useState(false);
  const [walletEnabled, setWalletEnabled] = useState(false);
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  const [walletMode, setWalletMode] = useState("");
  const [walletAmount, setWalletAmount] = useState(0);
  const [walletPurchase, setWalletPurchase] = useState<WalletPurchase | null>(null);
  const [walletRetry, setWalletRetry] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void fetch("/api/staff/packages/checkout-capability", {credentials:"same-origin",cache:"no-store",signal:controller.signal})
      .then(r=>r.ok?r.json():null).then(v=>{if(!controller.signal.aborted){setPaymentEnabled(v?.enabled===true);setAwardEnabled(v?.awardEnabled===true);setWalletEnabled(v?.walletEnabled===true);}})
      .catch(()=>{if(!controller.signal.aborted){setPaymentEnabled(false);setAwardEnabled(false);setWalletEnabled(false);}});
    return ()=>controller.abort();
  },[open]);
  const [purchaseCheckout, setPurchaseCheckout] = useState<{ draft: CheckoutDraft; transaction: Transaction | null } | null>(null);

  const [remoteDefinitions, setRemoteDefinitions] = useState<PackageDefinition[]>([]);
  const [remoteComponents,setRemoteComponents]=useState<Record<string,{kind:string;name:string;units:number}[]>>({});
  const [remoteServiceNames, setRemoteServiceNames] = useState<Record<string, string>>({});
  const [catalogError, setCatalogError] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setRemoteDefinitions([]);setRemoteComponents({});
    setRemoteServiceNames({});
    setCatalogError(false);
    void (async () => {
      try {
        const response = await fetch("/api/staff/packages/overview?" + new URLSearchParams({ organizationId }), {
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("Package catalog unavailable");
        const data: unknown = await response.json();
        if (!data || typeof data !== "object" || !("definitions" in data) || !Array.isArray(data.definitions)) {
          throw new Error("Invalid package catalog");
        }
        const rows = data.definitions as Array<Record<string, unknown>>;
        const services = "services" in data && Array.isArray(data.services) ? data.services as Array<Record<string, unknown>> : [];
        const names: Record<string, string> = {};
        for (const service of services) {
          if (typeof service.id === "string" && typeof service.name === "string") names[service.id] = service.name;
          if (typeof service.app_id === "string" && typeof service.name === "string") names[service.app_id] = service.name;
        }
        const mapped: PackageDefinition[] = rows.filter(row =>
          typeof row.app_id === "string" && row.app_id.length > 0 &&
          typeof row.name === "string" && row.is_active === true &&
          typeof row.session_count === "number" && typeof row.price_minor === "number" &&
          Array.isArray(row.included_services) && row.included_services.length > 0 &&
          row.included_services.every((item: unknown) => item !== null &&
            typeof item === "object" && "serviceId" in item &&
            typeof item.serviceId === "string" && item.serviceId.length > 0 &&
            "sessionsPerRedemption" in item && item.sessionsPerRedemption === 1)
        ).map(row => ({
          id: row.app_id as string,
          organizationId,
          name: row.name as string,
          includedServices: (row.included_services as Array<{serviceId:string; sessionsPerRedemption?:number}>)
            .filter(item => typeof item.serviceId === "string" &&
              item.sessionsPerRedemption === 1)
            .map(item => ({ serviceId: item.serviceId, sessionsPerRedemption: 1 as const })),
          sessionCount: row.session_count as number,
          priceMinor: row.price_minor as number,
          currency: typeof row.currency === "string" ? row.currency : "TWD",
          validityDays: typeof row.validity_days === "number" ? row.validity_days : undefined,
          isActive: true,
          createdAt: "",
          updatedAt: "",
        }));
        if (!controller.signal.aborted) {
          setRemoteDefinitions(mapped);
          setRemoteComponents(Object.fromEntries(rows.flatMap(row=>typeof row.app_id==="string"&&Array.isArray(row.component_plan)
            ?[[row.app_id,row.component_plan.filter(item=>item&&typeof item.name==="string"&&Number.isInteger(item.units))]]:[])));

          setRemoteServiceNames(names);
        }
      } catch {
        if (!controller.signal.aborted) setCatalogError(true);
      }
    })();
    return () => controller.abort();
  }, [open, organizationId]);
  const [eligibleIds, setEligibleIds] = useState<Set<string> | null>(null);
  const [verifiedCustomers, setVerifiedCustomers] = useState<Array<{ id: string; name: string; phone: string }>>([]);
  const [eligibilityError, setEligibilityError] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setEligibleIds(null);
    setVerifiedCustomers([]);
    setEligibilityError(false);
    setCustomerId(null);
    void (async () => {
      try {
        const response = await fetch("/api/staff/stored-value/eligible-customers?organizationId=" + encodeURIComponent(organizationId), {
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("LINE eligibility unavailable");
        const result: unknown = await response.json();
        if (!result || typeof result !== "object" || !("customerIds" in result) ||
            !Array.isArray(result.customerIds) ||
            !result.customerIds.every((id: unknown) => typeof id === "string")) throw new Error("Invalid eligibility response");
        const rows = "eligibleCustomers" in result ? result.eligibleCustomers : null;
        if (!Array.isArray(rows) || !rows.every((row: unknown) =>
          row && typeof row === "object" && "id" in row && typeof row.id === "string" &&
          "name" in row && typeof row.name === "string" &&
          "phone" in row && typeof row.phone === "string")) throw new Error("Invalid verified customer list");
        if (!controller.signal.aborted) {
          setEligibleIds(new Set(result.customerIds as string[]));
          setVerifiedCustomers(rows as Array<{ id: string; name: string; phone: string }>);
        }
      } catch {
        if (!controller.signal.aborted) setEligibilityError(true);
      }
    })();
    return () => controller.abort();
  }, [open, organizationId]);
  const eligibleCustomers = verifiedCustomers.filter(row => eligibleIds?.has(row.id));
  const selected = eligibleCustomers.find(row => row.id === customerId) ?? null;
  const definition = remoteDefinitions.find((row) => row.id === definitionId) ?? null;
  const awardStorageKey = selected && definition && locationId
    ? ["special-activity-package",organizationId,locationId,selected.id,definition.id].join(":") : null;
  const walletStorageKey = awardStorageKey ? `wallet:${awardStorageKey}` : null;
  const selectedId = selected?.id;
  useEffect(() => {
    setWalletBalance(null);
    if (!open || !previewOnly || !selectedId || !walletEnabled) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ organizationId, customerId: selectedId });
    void fetch(`/api/staff/stored-value/balance?${query}`, { cache: "no-store", signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(balance => {
        if (!controller.signal.aborted && balance?.status === "active" && Number.isSafeInteger(balance.balanceMinor)) {
          setWalletBalance(balance.balanceMinor);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [open, organizationId, previewOnly, selectedId, walletEnabled]);
  const walletPortion = walletMode === "full" ? definition?.priceMinor ?? 0 : walletAmount;
  const walletSelectionValid = !walletMode || (walletBalance !== null && Number.isSafeInteger(walletPortion) &&
    walletPortion > 0 && walletPortion <= walletBalance &&
    (walletMode === "full" || walletPortion < (definition?.priceMinor ?? 0)));
  const canGo = Boolean(selected && eligibleIds?.has(selected.id)) && canStartPackageSale({ customerId, definitionId });
  const hits = useMemo(
    () => eligibleCustomers.filter(row => (row.name + " " + row.phone).toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8),
    [eligibleCustomers, query],
  );
  const defHits = useMemo(
    () => filterDefinitionsForPackagePicker(remoteDefinitions, defQuery).slice(0, 8),
    [remoteDefinitions, defQuery],
  );

  if (!open) return null;

  function close() {
    if (walletPurchase && paymentStatus === "busy") return;
    setQuery("");
    setDefQuery("");
    setError("");
    setDefinitionId(null);
    setPurchaseCheckout(null);
    setPreviewOnly(false);
    setActivityAwards(null);setActivityAward("");setAwardRequest(null);setAwardSecondMethod("");setAwardFirstAmount(0);
    setReceiptNumber(""); setPaymentStatus("idle"); setFinanceDraft(null); setCheckoutId(null); setPaymentError("");
    setWalletPurchase(null); setWalletMode(""); setWalletAmount(0); setWalletRetry(false);
    onClose();
  }

  async function goToCheckout() {
    if (!selected || !eligibleIds?.has(selected.id) || !definition) {
      setError("請選擇客戶與套票商品");
      return;
    }
    if (!locationId) {
      setError("請先選擇可存取的分店");
      return;
    }
    // Read-only preview uses the already authenticated catalogue and LINE
    // eligibility endpoints. No finance checkout RPC is called.
    // Full cross-database branch authorization remains mandatory for payment.
    setError("");
    setActivityAwards(null);setActivityAward("");setAwardRequest(null);setAwardSecondMethod("");setAwardFirstAmount(0);
    if(awardStorageKey){
      try{
        const pending=JSON.parse(sessionStorage.getItem(awardStorageKey)??"null");
        if(pending?.requestId&&pending?.choice&&pending?.method){
          setActivityAwards([pending.choice]);setActivityAward(pending.choice.award_id);
          setAwardRequest(pending.requestId);setPaymentMethod(pending.method);
          setAwardSecondMethod(pending.secondMethod??"");setAwardFirstAmount(pending.firstAmount??0);
        }
      }catch{setError("無法讀取上次套票權益收款資料，請先核對交易紀錄。");return;}
    }
    if (walletStorageKey) {
      try {
        const pending = JSON.parse(localStorage.getItem(walletStorageKey) ?? "null") as WalletPurchase | null;
        if (pending) {
          setWalletPurchase(pending);
          setWalletRetry(true);
          setFinanceDraft({ id: pending.checkoutAppId, updatedAt: pending.expectedUpdatedAt });
          setPaymentStatus("ready");
        }
      } catch {
        setError("無法讀取上次儲值金收款資料，請先核對交易紀錄。");
        return;
      }
    }
    setPreviewOnly(true);
  }

  async function financeAction(payload: Record<string,unknown>) {
    const response = await fetch("/api/staff/packages/checkout-transaction", {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: {"content-type":"application/json"}, body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "付款交易失敗");
    return result.bundle as {draft:{id:string;updatedAt:string};customerPackageDbId?:string;transaction?:{transactionNumber?:string}};
  }
  async function savePayment() {
    if (!selected || !definition || paymentStatus !== "idle" || !walletSelectionValid) return;
    setPaymentStatus("busy"); setPaymentError("");
    try {
      const opened = financeDraft ?? (await financeAction({
        action:"OPEN", checkoutAppId:checkoutId ?? (() => { const id="package-sale-"+crypto.randomUUID(); setCheckoutId(id); return id; })(),
        organizationId,locationId,customerId:selected.id,packageDefinitionId:definition.id,
      })).draft;
      setFinanceDraft(opened);
      if (walletMode) {
        const payments = [{ method: "STORED_VALUE", amount: walletPortion }];
        if (walletMode === "split") payments.push({ method: paymentMethod, amount: definition.priceMinor - walletPortion });
        setWalletPurchase({ checkoutAppId: opened.id, expectedUpdatedAt: opened.updatedAt, payments });
        setPaymentStatus("ready");
        return;
      }
      const saved = await financeAction({
        action:"SAVE",checkoutAppId:opened.id,expectedUpdatedAt:opened.updatedAt,
        payments:[{method:paymentMethod,amount:definition.priceMinor}],
      });
      setFinanceDraft(saved.draft); setPaymentStatus("ready");
    } catch(e) { setPaymentError(e instanceof Error?e.message:"付款資料無法儲存"); setPaymentStatus("idle"); }
  }
  async function settlePayment() {
    if (!financeDraft || paymentStatus !== "ready") return;
    setPaymentStatus("busy");setPaymentError("");
    try {
      if (walletPurchase) {
        if (!walletStorageKey) throw new Error("無法保留原交易資料");
        const pending = localStorage.getItem(walletStorageKey);
        const purchase = JSON.stringify(walletPurchase);
        if (pending && pending !== purchase) throw new Error("已有待確認的套票交易，請關閉後重新開啟查核原交易");
        localStorage.setItem(walletStorageKey, purchase);
        setWalletRetry(true);
      }
      const result = await financeAction(walletPurchase
        ? { action: "WALLET_SETTLE", ...walletPurchase }
        : { action: "SETTLE", checkoutAppId: financeDraft.id, expectedUpdatedAt: financeDraft.updatedAt });
      if (!result.customerPackageDbId) throw new Error("未收到套票入帳確認");
      if (walletPurchase && walletStorageKey) localStorage.removeItem(walletStorageKey);
      setWalletRetry(false);
      setReceiptNumber(result.transaction?.transactionNumber ?? "");
      setPaymentStatus("done");
    } catch(e) {
      setPaymentError((e instanceof Error?e.message:"交易結果不明")+"，請先核對交易紀錄，勿重複收款。");
      setPaymentStatus(walletPurchase ? "ready" : "busy");
    }
  }
  const chosenAward=activityAwards?.find(award=>award.award_id===activityAward);
  const awardSplitValid=!awardSecondMethod||(Boolean(chosenAward)&&
    paymentMethod!==awardSecondMethod&&Number.isInteger(awardFirstAmount)&&
    awardFirstAmount>0&&awardFirstAmount<(chosenAward?.amount??0));
  async function quoteActivityAwards() {
    if (!selected||!definition||paymentStatus!=="idle") return;
    setPaymentStatus("busy");setPaymentError("");
    try{
      const response=await fetch("/api/staff/packages/checkout-transaction",{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
          action:"AWARD_QUOTE",organizationId,locationId,customerId:selected.id,packageDefinitionId:definition.id,
        }),
      });
      const result=await response.json();
      if(!response.ok)throw Error(result.error);
      setActivityAwards(result.choices);
    }catch(error){setPaymentError(error instanceof Error?error.message:"套票優惠查詢失敗");}
    finally{setPaymentStatus("idle");}
  }
  async function settleActivityAward() {
    if(!selected||!definition||!chosenAward||!awardStorageKey||!awardSplitValid||paymentStatus!=="idle")return;
    const requestId=awardRequest??crypto.randomUUID();
    setPaymentStatus("busy");setPaymentError("");
    try{sessionStorage.setItem(awardStorageKey,JSON.stringify({requestId,choice:chosenAward,method:paymentMethod,secondMethod:awardSecondMethod,firstAmount:awardFirstAmount}));}
    catch{setPaymentError("無法保存交易識別碼，請先核對收款紀錄。");setPaymentStatus("idle");return;}
    setAwardRequest(requestId);
    try{
      const result=await financeAction({
        action:"AWARD_SETTLE",organizationId,locationId,customerId:selected.id,packageDefinitionId:definition.id,
        requestId,awardId:chosenAward.award_id,paymentConfirmed:true,amountMinor:chosenAward.amount,
        payments: awardSecondMethod ? [{method:paymentMethod,amount:awardFirstAmount},
          {method:awardSecondMethod,amount:chosenAward.amount-awardFirstAmount}] : [{method:paymentMethod,amount:chosenAward.amount}],
      });
      if(!result.customerPackageDbId)throw Error("未收到套票入帳確認");
      sessionStorage.removeItem(awardStorageKey);
      setPaymentStatus("done");
    }catch(error){
      setPaymentError((error instanceof Error?error.message:"收款尚未確認")+"，請沿用原交易重試。");
      setPaymentStatus("idle");
    }
  }
  if (previewOnly && selected && definition) {
    return (
      <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgba(48,43,43,0.35)] min-[720px]:items-center min-[720px]:px-5">
        <div role="dialog" aria-modal="true" aria-labelledby="package-preview-title"
          className="w-full max-w-lg rounded-t-3xl border border-border bg-surface p-5 shadow-xl min-[720px]:rounded-2xl">
          <div className="flex items-center justify-between">
            <h2 id="package-preview-title" className="text-[17px] font-semibold text-text">套票結帳預覽</h2>
            <button type="button" aria-label="關閉" onClick={close}><X className="h-5 w-5" /></button>
          </div>
          <p role="status" className="mt-3 rounded-xl bg-[#FAF7F5] p-3 text-[13px] text-[#986B58]">
            {(paymentEnabled||awardEnabled) ? "請確認顧客與付款金額，確認收款後才會執行套票入帳。" : "付款功能尚未啟用，僅提供預覽。"}
          </p>
          <div className="mt-4 space-y-3 text-[14px]">
            <div className="flex justify-between"><span className="text-secondary-text">顧客</span><span>{selected.name}</span></div>
            <div className="flex justify-between"><span className="text-secondary-text">套票名稱</span><span>{definition.name}</span></div>
            <div className="flex justify-between"><span className="text-secondary-text">購買堂數</span><span>{definition.sessionCount} 堂</span></div>
            {remoteComponents[definition.id]?.length?<ul className="space-y-1">{remoteComponents[definition.id].map((item,index)=>
              <li key={index}>{item.kind==="SERVICE"?"主課程":"加購"} · {item.name} · {item.units} {item.kind==="SERVICE"?"堂":"次"}</li>)}</ul>
              :<div><p className="text-secondary-text">指定療程</p><p className="mt-1">{definition.includedServices.map(row => remoteServiceNames[row.serviceId] ?? serviceNames[row.serviceId] ?? "療程名稱待確認").join("、")}</p></div>}
            <div className="flex justify-between"><span className="text-secondary-text">有效期限</span><span>{planValidityLabel(definition.validityDays)}</span></div>
            <div className="flex justify-between border-t border-border pt-3 font-semibold"><span>應付金額</span><span>{formatTwd(chosenAward?.amount??definition.priceMinor)}</span></div>
          </div>
          {(paymentEnabled||awardEnabled) ? <div className="mt-5 space-y-3">
            {!financeDraft && <div className="space-y-2 rounded-lg border border-[#ebdbb8] bg-[#faf5ed] p-3">
              {!activityAwards && <Button variant="secondary" disabled={paymentStatus!=="idle"} onClick={()=>void quoteActivityAwards()}>查詢套票可用中獎權益</Button>}
              {activityAwards?.length===0 && <p>本套票沒有可用權益。</p>}
              {!!activityAwards?.length && <label className="block text-sm">套票中獎權益
                <select className="w-full rounded-lg border border-border bg-surface p-2" value={activityAward} disabled={paymentStatus!=="idle"||Boolean(awardRequest)}
                  onChange={event=>{setActivityAward(event.target.value);setWalletMode("");setWalletAmount(0);setAwardSecondMethod("");setAwardFirstAmount(0);}}>
                  <option value="">不使用</option>
                  {activityAwards.map(award=><option key={award.award_id} value={award.award_id}>{award.name} · {formatTwd(award.amount)}</option>)}
                </select>
              </label>}
              {chosenAward && <p>原價 {formatTwd(chosenAward.original_amount)} · 省下 {formatTwd(chosenAward.original_amount-chosenAward.amount)}</p>}
            </div>}
            {walletEnabled && !chosenAward && !walletPurchase && <div className="space-y-2">
              <p>可用儲值金 {walletBalance === null ? "暫無法確認" : formatTwd(walletBalance)}</p>
              {walletBalance !== null && walletBalance > 0 && <label className="block text-sm" htmlFor="package-wallet-mode">儲值金付款
                <select id="package-wallet-mode" className="w-full rounded-xl border border-border bg-surface p-3" value={walletMode}
                  disabled={paymentStatus !== "idle" || Boolean(financeDraft)} onChange={event => setWalletMode(event.target.value)}>
                  <option value="">不使用儲值金</option>
                  <option value="full" disabled={walletBalance < definition.priceMinor}>全額儲值金</option>
                  <option value="split">混合付款</option>
                </select>
              </label>}
              {walletMode === "split" && <label className="block text-sm">儲值金扣款金額
                <input className="ml-2 w-24 rounded-lg border p-2" type="number" min={1}
                  max={Math.min(walletBalance ?? 0, definition.priceMinor - 1)} value={walletAmount || ""}
                  disabled={paymentStatus !== "idle" || Boolean(financeDraft)}
                  onChange={event => setWalletAmount(Number(event.target.value))}/>
                <span className="block">其餘應收 {formatTwd(Math.max(0, definition.priceMinor-walletAmount))}</span>
              </label>}
            </div>}
            {walletPurchase ? <p>儲值金扣款 {formatTwd(walletPurchase.payments[0]!.amount)}
              {walletPurchase.payments[1] ? ` · 其他方式應收 ${formatTwd(walletPurchase.payments[1].amount)}` : ""}
            </p> : walletMode !== "full" && <>
            <label className="block text-sm" htmlFor="package-tender">{walletMode === "split" ? "其餘付款方式" : "付款方式"}</label>
            <select id="package-tender" className="w-full rounded-xl border border-border bg-surface p-3"
              value={paymentMethod} disabled={paymentStatus!=="idle" || Boolean(financeDraft) || Boolean(awardRequest)}
              onChange={event=>setPaymentMethod(event.target.value)}>
              <option value="CASH">現金</option><option value="CARD">刷卡</option>
              <option value="TRANSFER">轉帳</option><option value="OTHER">其他</option>
            </select></>}
            {chosenAward && chosenAward.amount>1 && <label className="block text-sm">第二種收款方式
              <select className="mt-1 block w-full rounded-xl border border-border bg-surface p-2" value={awardSecondMethod}
                disabled={Boolean(awardRequest)||paymentStatus!=="idle"} onChange={event=>setAwardSecondMethod(event.target.value)}>
                <option value="">單一方式</option>
                {Object.entries({CASH:"現金",CARD:"刷卡",TRANSFER:"轉帳",OTHER:"其他"}).filter(([id])=>id!==paymentMethod)
                  .map(([id,label])=><option value={id} key={id}>{label}</option>)}
              </select>
            </label>}
            {chosenAward&&awardSecondMethod&&<label className="block text-sm">第一筆收款金額
              <input className="ml-2 w-24 rounded-lg border p-2" type="number" min={1} max={chosenAward.amount-1}
                value={awardFirstAmount||""} disabled={Boolean(awardRequest)||paymentStatus!=="idle"}
                onChange={event=>setAwardFirstAmount(Number(event.target.value))}/>
              <span className="block">第二筆收款金額 {formatTwd(Math.max(0,chosenAward.amount-awardFirstAmount))}</span>
            </label>}
            {financeDraft && paymentStatus !== "done" && <p className="break-all text-xs">結帳識別碼 {financeDraft.id}</p>}
            {paymentError ? <p role="alert" className="text-sm text-[#B07A4A]">{paymentError}</p> : null}
            {paymentStatus==="done" ? <p role="status">套票已完成付款入帳{receiptNumber && ` · 收據 ${receiptNumber}`}</p> :
              chosenAward ? <Button className="w-full" disabled={paymentStatus!=="idle"||!awardSplitValid} onClick={()=>void settleActivityAward()}>{awardRequest?"沿用原交易重試":"確認已收款並核銷套票權益"}</Button> :
              paymentStatus==="ready" ? <Button className="w-full" onClick={()=>{void settlePayment();}}>{walletRetry ? "查核並重試原交易" : "確認已收款並入帳"}</Button> :
              <Button className="w-full" disabled={!paymentEnabled || paymentStatus==="busy" || !walletSelectionValid || Boolean(financeDraft && !walletMode)}
                onClick={()=>{void savePayment();}}>{paymentStatus==="busy"?"正在處理…":"建立付款明細"}</Button>}
          </div> : <Button className="mt-5 w-full" disabled>付款功能尚未開放</Button>}
          <button type="button" className="mt-3 w-full text-center text-[13px] text-secondary-text"
            disabled={(Boolean(awardRequest || walletPurchase) && paymentStatus !== "done") || paymentStatus === "busy"}
            onClick={() => {
              if (walletPurchase) {
                setReceiptNumber(""); setWalletPurchase(null); setWalletMode(""); setWalletAmount(0);
                setFinanceDraft(null); setCheckoutId(null); setPaymentStatus("idle");
              }
              setPreviewOnly(false);
            }}>返回選擇套票</button>
        </div>
      </div>
    );
  }

  const checkoutItem: CheckoutWorkspaceItem | null = purchaseCheckout && selected && definition ? {
    id: `draft:${purchaseCheckout.draft.id}`,
    kind: "draft",
    appointmentId: "",
    draftId: purchaseCheckout.draft.id,
    transactionId: purchaseCheckout.transaction?.id ?? "",
    customerId: selected.id,
    customerName: selected.name,
    customerPhone: selected.phone,
    customerInitials: selected.name.slice(0, 1),
    membership: null,
    serviceName: definition.name,
    serviceCategory: "套票",
    durationMinutes: null,
    staffName: "",
    staffInitials: "",
    startAt: null,
    amountMinor: purchaseCheckout.draft.total,
    paid: Boolean(purchaseCheckout.transaction),
    status: { kind: purchaseCheckout.transaction ? "paid" : "pending", title: purchaseCheckout.transaction ? "已結帳" : "待結帳" },
    appointment: null,
    draft: purchaseCheckout.draft,
    transaction: purchaseCheckout.transaction,
  } : null;

  if (checkoutItem && purchaseCheckout) {
    return (
      <CheckoutPanel
        item={checkoutItem}
        customer={null}
        organizationId={organizationId}
        staffId={staffId}
        commerceRemoteRead
        commerceRemoteWrite
        remoteDraft={purchaseCheckout.draft}
        remoteTransaction={purchaseCheckout.transaction}
        onClose={close}
        onCompleted={() => close()}
      />
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[rgba(48,43,43,0.35)] min-[720px]:items-center min-[720px]:px-5"
      role="presentation"
      onClick={close}
    >
      <div
        data-package-sell
        role="dialog"
        aria-modal="true"
        aria-labelledby="package-sell-title"
        className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-border bg-surface shadow-[0_-4px_24px_rgba(48,43,43,0.08)] min-[720px]:rounded-2xl min-[720px]:shadow-[0_8px_32px_rgba(48,43,43,0.08)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between px-5 pt-4 pb-2">
          <h2 id="package-sell-title" className="text-[17px] font-semibold text-text">
            販售套票
          </h2>
          <button
            type="button"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-secondary-text hover:bg-primary-light/50"
            aria-label="關閉"
            onClick={close}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          <section>
            <p className="text-[13px] font-semibold text-text">選擇已綁定 LINE 會員</p>
            {selected ? (
              <div className="mt-2 flex items-center gap-3 rounded-2xl border border-border bg-[#FAF7F5] px-3 py-2.5">
                <Avatar initials={selected.name.slice(0, 1)} size="sm" className="gap-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-semibold text-text">{selected.name}</p>
                  <p className="text-[12px] text-secondary-text">{selected.phone}</p>
                </div>
                <button
                  type="button"
                  className="text-[12px] text-primary"
                  onClick={() => {
                    setCustomerId(null);
                    setQuery("");
                  }}
                >
                  重選
                </button>
              </div>
            ) : (
              <>
                <div className="relative mt-2">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary-text"
                    aria-hidden
                  />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜尋已綁定會員姓名 / 電話"
                    className="h-10 min-h-10 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-[14px] outline-none ring-primary/30 focus:ring-2"
                    aria-label="搜尋客戶姓名或電話"
                  />
                </div>
                {!eligibleIds && !eligibilityError ? <p className="mt-2 text-xs text-secondary-text">正在驗證 LINE 會員綁定…</p> : null}
                {eligibilityError ? <p className="mt-2 text-xs text-[#986B58]" role="alert">LINE 會員資格查詢失敗，暫時無法販售套票。</p> : null}
                <ul className="mt-2 max-h-48 overflow-y-auto">
                  {hits.length === 0 ? (
                    <li className="px-1 py-3 text-sm text-secondary-text">尚無符合的已綁定 LINE 會員</li>
                  ) : (
                    hits.map((row) => (
                      <li key={row.id}>
                        <button
                          type="button"
                          className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-1 py-2 text-left hover:bg-primary-light/40"
                          onClick={() => setCustomerId(row.id)}
                        >
                          <Avatar initials={row.name.slice(0, 1)} size="sm" className="gap-0" />
                          <span className="min-w-0">
                            <span className="block text-[14px] font-medium text-text">
                              {row.name}
                            </span>
                            <span className="block text-[12px] text-secondary-text">
                              {row.phone}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              </>
            )}
          </section>

          <p className="mt-3 text-[12px] leading-relaxed text-[#986B58]">僅限已透過 LINE 登入會員中心、完成顧客綁定且驗證成功的會員購買套票。</p>
          <section className="mt-4">
            <p className="text-[13px] font-semibold text-text">選擇套票商品</p>
            {catalogError ? <p role="alert" className="mt-2 text-sm text-[#986B58]">無法讀取正式套票商品，請重新開啟販售視窗。</p> : null}
            {definition ? (
              <div className="mt-2 rounded-2xl border border-border bg-[#FAF7F5] px-3 py-2.5">
                <p className="text-[14px] font-semibold text-text">{definition.name}</p>
                <p className="mt-0.5 text-[12px] tabular-nums text-secondary-text">
                  {definition.sessionCount} 堂 · {formatTwd(definition.priceMinor)} ·{" "}
                  {planValidityLabel(definition.validityDays)}
                </p>
                <p className="mt-1 truncate text-[12px] text-secondary-text">
                  {definition.includedServices
                    .map((row) => remoteServiceNames[row.serviceId] ?? row.serviceId)
                    .join("、")}
                </p>
                <button
                  type="button"
                  className="mt-1 text-[12px] text-primary"
                  onClick={() => {
                    setDefinitionId(null);
                    setDefQuery("");
                  }}
                >
                  重選
                </button>
              </div>
            ) : defHits.length === 0 ? (
              <div className="mt-2 space-y-2">
                <p className="text-sm text-secondary-text">
                  尚無可售套票方案。請先建立套票方案後再販售。
                </p>
                <Link
                  href="/staff/packages/plans"
                  className="inline-flex text-[13px] font-medium text-primary"
                >
                  前往套票方案
                </Link>
              </div>
            ) : (
              <>
                <div className="relative mt-2">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary-text"
                    aria-hidden
                  />
                  <input
                    type="search"
                    value={defQuery}
                    onChange={(event) => setDefQuery(event.target.value)}
                    placeholder="搜尋套票名稱"
                    className="h-10 min-h-10 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-[14px] outline-none ring-primary/30 focus:ring-2"
                    aria-label="搜尋套票名稱"
                  />
                </div>
                <ul className="mt-2 max-h-48 overflow-y-auto">
                  {defHits.map((row) => (
                    <li key={row.id}>
                      <button
                        type="button"
                        data-package-definition={row.id}
                        className="flex min-h-12 w-full items-center justify-between rounded-xl px-1 py-2 text-left hover:bg-primary-light/40"
                        onClick={() => setDefinitionId(row.id)}
                      >
                        <span className="min-w-0">
                          <span className="block text-[14px] font-medium text-text">
                            {row.name}
                          </span>
                          <span className="block text-[12px] text-secondary-text">
                            {row.sessionCount} 堂
                          </span>
                        </span>
                        <span className="shrink-0 text-[13px] tabular-nums text-text">
                          {formatTwd(row.priceMinor)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          {selected && definition ? (
            <section className="mt-4 rounded-2xl bg-[#FAF7F5] px-3.5 py-3 text-[13px]">
              <div className="flex items-center justify-between py-1">
                <span className="text-secondary-text">客戶</span>
                <span className="text-text">{selected.name}</span>
              </div>
              <div className="flex items-center justify-between py-1">
                <span className="text-secondary-text">套票</span>
                <span className="text-text">{definition.name}</span>
              </div>
              <div className="flex items-center justify-between py-1">
                <span className="text-secondary-text">堂數</span>
                <span className="tabular-nums text-text">{definition.sessionCount} 堂</span>
              </div>
              <div className="flex items-center justify-between gap-3 py-1">
                <span className="shrink-0 text-secondary-text">內容</span>
                <span className="min-w-0 truncate text-right text-text">
                  {definition.includedServices
                    .map((row) => remoteServiceNames[row.serviceId] ?? serviceNames[row.serviceId] ?? "療程名稱待確認")
                    .join("、")}
                </span>
              </div>
              <div className="flex items-center justify-between py-1">
                <span className="text-secondary-text">有效期限</span>
                <span className="text-text">{planValidityLabel(definition.validityDays)}</span>
              </div>
              <div className="flex items-center justify-between py-1">
                <span className="text-secondary-text">應付</span>
                <span className="text-[15px] font-semibold tabular-nums text-text">
                  {formatTwd(definition.priceMinor)}
                </span>
              </div>
            </section>
          ) : null}

          {error ? (
            <p className="mt-3 text-sm text-[#B07A4A]" role="alert">
              {error}
            </p>
          ) : null}

          <Button
            data-package-sell-confirm
            className={cn("mt-4 h-[50px] min-h-[50px] w-full rounded-2xl text-[15px]")}
            disabled={!canGo}
            onClick={() => { void goToCheckout(); }}
          >
            前往結帳
          </Button>
          <p className="mt-2 text-center text-[12px] text-secondary-text">
            目前提供結帳預覽，尚未開放正式付款。
          </p>
        </div>
      </div>
    </div>
  );
}

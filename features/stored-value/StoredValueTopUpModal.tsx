"use client";

import { useEffect, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import {
  EXTERNAL_PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  type PaymentMethod,
} from "@/lib/commerce/domain";
import { formatTwd, parseMoneyInput } from "@/lib/commerce/money";
import { getCustomerStoredValueBalance } from "@/lib/stored-value/store";
import {
  canConfirmStoredValueTopUp,
  previewStoredValueTopUp,
} from "@/lib/stored-value/stored-value-workspace-derived";
import { cn } from "@/lib/utils";
import type { Customer } from "@/types";
import { TopUpBagOperations } from "./TopUpBagOperations";
import { StoredValueTicketPurchase } from "./StoredValueTicketPurchase";

interface StoredValueTopUpModalProps {
  open: boolean;
  organizationId: string;
  locationId: string;
  staffId: string;
  customers: Customer[];
  initialCustomerId?: string | null;
  onClose: () => void;
}

export function StoredValueTopUpModal({
  open,
  organizationId,
  locationId,
  staffId,
  customers,
  initialCustomerId = null,
  onClose,
}: StoredValueTopUpModalProps) {
  const [mode, setMode] = useState<"general" | "activity" | "ticket">("general");
  const [query, setQuery] = useState("");
  const [customerId, setCustomerId] = useState<string | null>(initialCustomerId);
  const [amountRaw, setAmountRaw] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("CASH");
  const [error, setError] = useState("");
  const [bagHold, setBagHold] = useState(false);
  const [activityCollecting, setActivityCollecting] = useState(false);
  const [received, setReceived] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [effectKey, setEffectKey] = useState<string | null>(null);
  const [eligibleIds, setEligibleIds] = useState<Set<string> | null>(null);
  const [verifiedCustomers, setVerifiedCustomers] = useState<Array<{ id: string; name: string; phone: string }>>([]);
  const [eligibilityError, setEligibilityError] = useState(false);
  const [balanceState, setBalanceState] = useState<{ status: "loading" | "not_created" | "active" | "error"; balanceMinor: number | null }>({ status: "loading", balanceMinor: null });
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setEligibleIds(null);
    setVerifiedCustomers([]);
    setEligibilityError(false);
    void (async () => {
      try {
        const response = await fetch("/api/staff/stored-value/eligible-customers?organizationId=" + encodeURIComponent(organizationId), {
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("LINE eligibility unavailable");
        const result: unknown = await response.json();
        if (!result || typeof result !== "object" || !("customerIds" in result) ||
            !Array.isArray(result.customerIds) ||
            !result.customerIds.every((id: unknown) => typeof id === "string")) {
          throw new Error("Invalid eligibility response");
        }
        const rows = "eligibleCustomers" in result ? result.eligibleCustomers : null;
        if (!Array.isArray(rows) || !rows.every((row: unknown) => row && typeof row === "object" && "id" in row && typeof row.id === "string" && "name" in row && typeof row.name === "string" && "phone" in row && typeof row.phone === "string")) {
          throw new Error("Invalid verified customer list");
        }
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

  useEffect(() => {
    if (!open || !customerId || !eligibleIds?.has(customerId)) {
      setBalanceState({ status: "loading", balanceMinor: null });
      return;
    }
    const controller = new AbortController();
    setBalanceState({ status: "loading", balanceMinor: null });
    void (async () => {
      try {
        const params = new URLSearchParams({ organizationId, customerId });
        const response = await fetch("/api/staff/stored-value/balance?" + params.toString(), {
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("Balance query failed");
        const result: unknown = await response.json();
        if (!result || typeof result !== "object" || !("status" in result)) throw new Error("Invalid balance response");
        if (result.status === "not_created") {
          if (!controller.signal.aborted) setBalanceState({ status: "not_created", balanceMinor: null });
        } else if (result.status === "active" && "balanceMinor" in result &&
                   typeof result.balanceMinor === "number" && Number.isSafeInteger(result.balanceMinor)) {
          if (!controller.signal.aborted) setBalanceState({ status: "active", balanceMinor: result.balanceMinor });
        } else {
          throw new Error("Invalid balance response");
        }
      } catch {
        if (!controller.signal.aborted) setBalanceState({ status: "error", balanceMinor: null });
      }
    })();
    return () => controller.abort();
  }, [open, organizationId, customerId, eligibleIds]);

  // The server returns only LINE-verified customers from the dedicated Beauty OS database.
  // Never intersect with the browser's separate booking/customer Supabase adapter.
  const eligibleCustomers = verifiedCustomers.filter(row => eligibleIds?.has(row.id));
  const selected = eligibleCustomers.find(row => row.id === customerId) ?? null;
  const currentBalance = balanceState.status === "active" ? balanceState.balanceMinor ?? 0 : 0;
  const amountMinor = parseMoneyInput(amountRaw);
  const preview = previewStoredValueTopUp({
    currentBalanceMinor: currentBalance,
    amountMinor: amountMinor && amountMinor > 0 ? amountMinor : 0,
  });
  const canConfirm = canConfirmStoredValueTopUp({
    customerId: selected && eligibleIds?.has(selected.id) ? selected.id : null,
    amountMinor,
  });
  const hits = useMemo(
    () => eligibleCustomers.filter(row => `${row.name} ${row.phone}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8),
    [eligibleCustomers, query],
  );

  if (!open) return null;

  function close() {
    setMode("general");
    setQuery("");
    setAmountRaw("");
    setError("");
    setMethod("CASH");
    setReceived(false);
    setEffectKey(null);
    onClose();
  }

  async function confirm() {
    if (submitting || bagHold || mode !== "general") return;
    if (!selected || !eligibleIds?.has(selected.id)) {
      setError("正式顧客資料尚未確認，禁止本機入帳。");
      return;
    }
    if (!received || amountMinor == null || amountMinor <= 0 || !locationId ||
        !(EXTERNAL_PAYMENT_METHODS as PaymentMethod[]).includes(method)) {
      setError("請確認顧客、金額、付款方式及已實際收款");
      return;
    }
    // Reuse the same idempotency key after a network failure or uncertain response.
    const key = effectKey ?? `manual-topup:${crypto.randomUUID()}`;
    setEffectKey(key);
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch("/api/staff/stored-value/top-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          organizationId, locationId, customerId: selected.id,
          amountMinor, method, effectKey: key, manualPaymentConfirmed: true,
        }),
      });
      const result = await response.json() as { error?: string; entryId?: string };
      if (!response.ok || !result.entryId) {
        throw new Error(result.error ?? "儲值入帳未確認，請勿重複收款");
      }
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "儲值入帳未確認，請勿重複收款");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[rgba(48,43,43,0.35)] min-[720px]:items-center min-[720px]:px-5"
      role="presentation"
      onClick={close}
    >
      <div
        data-stored-value-topup
        role="dialog"
        aria-modal="true"
        aria-labelledby="stored-value-topup-title"
        className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-border bg-surface shadow-[0_-4px_24px_rgba(48,43,43,0.08)] min-[720px]:rounded-2xl min-[720px]:shadow-[0_8px_32px_rgba(48,43,43,0.08)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between px-5 pt-4 pb-2">
          <h2 id="stored-value-topup-title" className="text-[17px] font-semibold text-text">
            新增儲值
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

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5 sm:px-5">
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
                  disabled={bagHold}
                  className="text-[12px] text-primary"
                  onClick={() => {
                    setCustomerId(null);
                    setQuery("");
                    setReceived(false);
                    setEffectKey(null);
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
                {eligibilityError ? <p className="mt-2 text-xs text-[#986B58]" role="alert">LINE 會員資格查詢失敗，暫時無法儲值。</p> : null}
                <ul className="mt-2 max-h-48 overflow-y-auto">
                  {hits.length === 0 ? (
                    <li className="px-1 py-3 text-sm text-secondary-text">尚無符合的已綁定 LINE 會員</li>
                  ) : (
                    hits.map((row) => (
                      <li key={row.id}>
                        <button
                          type="button"
                          className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-1 py-2 text-left hover:bg-primary-light/40"
                          onClick={() => { setCustomerId(row.id); setReceived(false); setEffectKey(null); }}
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

          <div className="mt-4 grid grid-cols-3 gap-1 rounded-xl bg-[#f3eae1] p-1" role="group" aria-label="儲值類型">
            {(["general", "activity", "ticket"] as const).map(tab => (
              <button key={tab} type="button" aria-pressed={mode === tab}
                disabled={submitting || Boolean(effectKey) || (tab === "general" && bagHold)}
                className={cn("min-h-11 rounded-lg px-2 text-sm font-semibold disabled:opacity-50",
                  tab === mode ? "bg-white text-[#81152F]" : "text-[#6b5248]")}
                onClick={() => { if (tab !== mode) setAmountRaw(""); setMode(tab); setReceived(false); setError(""); }}>
                {tab === "general" ? "一般儲值" : tab === "activity" ? "活動儲值" : "儲值票"}
              </button>
            ))}
          </div>
          {bagHold && mode === "general" && <p role="status" className="mt-3 text-sm text-[#81152F]">
            此會員有活動儲值待核對，請切換至活動儲值續辦。
          </p>}

          {mode !== "ticket" && !(mode === "activity" && bagHold) && <section className="mt-4">
            <label className="mt-2 block text-[12px] text-secondary-text">
              {mode === "general" ? "本次儲值" : "本次儲值金額"}
              <div className="relative mt-1">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-secondary-text">
                  NT$
                </span>
                <input
                  disabled={bagHold}
                  value={amountRaw}
                  onChange={(event) => { setAmountRaw(event.target.value); setReceived(false); setEffectKey(null); }}
                  inputMode="numeric"
                  placeholder="0"
                  aria-label="實收金額"
                  className="h-14 w-full rounded-xl border border-border bg-surface pl-12 pr-3 text-2xl font-semibold tabular-nums outline-none ring-primary/30 focus:ring-2"
                />
              </div>
            </label>
          </section>}

          {(mode === "general" || mode === "ticket" || activityCollecting) && <section className="mt-4">
            <p className="text-[13px] font-semibold text-text">付款方式</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXTERNAL_PAYMENT_METHODS.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => { setMethod(item); setReceived(false); setEffectKey(null); }}
                  className={cn(
                    "h-8 min-h-8 rounded-full px-3 text-[12px] font-medium",
                    method === item
                      ? "bg-primary text-white"
                      : "bg-[#F6F1EE] text-text hover:bg-primary-light",
                  )}
                >
                  {PAYMENT_METHOD_LABEL[item]}
                </button>
              ))}
            </div>
          </section>}

          {selected && <section className="mt-4 grid grid-cols-2 gap-3 rounded-2xl border border-[#eaded1] bg-[#faf5ee] p-3">
            <div>
              <p className="text-xs text-secondary-text">目前餘額</p>
              <p className="mt-1 text-lg font-semibold tabular-nums text-text">
                {balanceState.status === "active" ? formatTwd(currentBalance) :
                  balanceState.status === "not_created" ? "尚未建立帳戶" :
                  balanceState.status === "error" ? "無法讀取" : "查詢中…"}
              </p>
            </div>
            {mode === "general" && <div>
              <p className="text-xs text-secondary-text">應收金額</p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-[#81152F]">{formatTwd(preview.amountMinor)}</p>
            </div>}
            {mode === "general" && balanceState.status === "active" && <p className="col-span-2 text-xs text-secondary-text">
              完成後餘額 {formatTwd(preview.afterBalanceMinor)}
            </p>}
          </section>}

          {selected && locationId && !effectKey && !submitting && <TopUpBagOperations
            key={organizationId + ":" + locationId + ":" + selected.id}
            organizationId={organizationId} locationId={locationId} customerId={selected.id}
            method={method} planned={amountMinor} visible={mode === "activity"}
            onPreset={amount => { setAmountRaw(String(amount)); setReceived(false); }}
            onHoldChange={setBagHold} onCollectingChange={setActivityCollecting} onDone={onClose} />}

          {selected && mode === "ticket" && !effectKey && !submitting && (
            <StoredValueTicketPurchase
              key={organizationId + ":" + selected.id}
              memberKey={selected.phone || selected.id}
              method={method}
              disabled={bagHold}
              onDone={onClose}
            />
          )}

          {error ? (
            <p className="mt-3 text-sm text-[#B07A4A]" role="alert">
              {error}
            </p>
          ) : null}

          {mode === "general" && <>
          <label className="mt-4 flex items-start gap-2 text-[13px] text-text">
            <input type="checkbox" checked={received} disabled={submitting || bagHold}
              onChange={(event) => setReceived(event.target.checked)}
              className="mt-0.5" />
            我已實際收到本筆款項，確認由本人負責此筆手動收款紀錄
          </label>
          <Button
            data-stored-value-topup-confirm
            className="mt-4 h-[50px] min-h-[50px] w-full rounded-2xl text-[15px]"
            disabled={bagHold || !canConfirm || !received || submitting || balanceState.status === "loading" || balanceState.status === "error"}
            onClick={() => { void confirm(); }}
          >
            {submitting ? "正在確認入帳…" : amountMinor && amountMinor > 0
              ? `確認儲值 ${formatTwd(amountMinor)}`
              : "確認儲值"}
          </Button>
          </>}
        </div>
      </div>
    </div>
  );
}

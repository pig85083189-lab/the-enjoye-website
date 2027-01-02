"use client";

/**
 * 結帳時選票券（核銷在結帳裡，不用去別頁）。
 * 選好會員後，顯示這位會員可用的票，選一張馬上算折扣與新合計。
 * 計價規則與伺服器共用 lib/tickets/ticket-redemption，結帳時伺服器會再驗證一次。
 */
import { useEffect, useMemo, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import type { TicketDefinition, TicketKind } from "@/lib/tickets/ticket-definitions";
import {
  quoteCourseTicketPurchase,
  quoteTicketRedemption,
  type RedemptionLine,
  type RedemptionQuote,
} from "@/lib/tickets/ticket-redemption";

export type CheckoutTicketChoice = {
  walletEntryId: string;
  memberKey: string;
  ticket: TicketDefinition;
  quote: RedemptionQuote;
  /** 員工在票券框輸入的領票電話（結帳紀錄沒電話時的備援找票）；
   * 核銷時要一起送，伺服器才驗得到這張票屬於這位客人。只用於找票
   * 核銷，不寫回客人資料。 */
  lookupPhone?: string;
};

/**
 * 「用這張票買堂數」選好時，通知結帳面板把最下方主按鈕換成購買確認。
 * 票券框內不再放第二顆確認按鈕，避免兩個金額、兩顆按鈕讓人按錯。
 */
export type CheckoutCoursePurchaseSubmitOptions = {
  checkoutReference?: string;
  paymentMethod?: string;
  skipConfirm?: boolean;
};

export type CheckoutCoursePurchaseAction = {
  quantity: number;
  total: number;
  unitPrice: number;
  /** 購買堂數需要的設定還沒完成（例如 SQL 未執行）：下方按鈕必須停用，不收款、不扣票。 */
  setupRequired: boolean;
  purchasing: boolean;
  /** 試算有效才可以按下方按鈕購買。 */
  valid: boolean;
};

type WalletEntry = {
  id: string;
  memberKey: string;
  remainingUses: number | null;
  remainingBalance: number | null;
  ticket: TicketDefinition;
};

export function CheckoutTicketPicker({
  customerId,
  memberPhone = "",
  memberName = "",
  kinds,
  lines,
  allowCoursePurchase = false,
  therapyTotal = 0,
  disabled = false,
  blockedReason = "",
  todayTicketBlockedReason = "",
  onChange,
  onCoursePurchaseChange,
  coursePurchaseSubmitRef,
  onPurchaseFeedback,
}: {
  customerId: string;
  /** 結帳畫面已知的會員電話／姓名，幫後端把發券時填的電話對到這位會員。 */
  memberPhone?: string;
  memberName?: string;
  kinds: TicketKind[];
  lines: RedemptionLine[];
  /** 療程結帳開啟：課程價格券可以選買幾堂（付單堂價 × 堂數，堂數之後再扣）。 */
  allowCoursePurchase?: boolean;
  /** 今天療程應收（已含既有折扣）；買堂數時與購買金額合併顯示。 */
  therapyTotal?: number;
  disabled?: boolean;
  /** 有其他優惠已選時傳入原因，票券不能同時用（一筆結帳一個優惠來源）。 */
  blockedReason?: string;
  /** 今天療程已套用其他折扣：今天不能再用票折抵，但仍可買堂數合併結帳。 */
  todayTicketBlockedReason?: string;
  onChange: (choice: CheckoutTicketChoice | null) => void;
  /** 買堂數模式的狀態（null = 不是買堂數模式，下方按鈕維持一般療程結帳）。 */
  onCoursePurchaseChange?: (action: CheckoutCoursePurchaseAction | null) => void;
  /** 結帳面板最下方按鈕按下時，呼叫這裡登記的購買函式。 */
  coursePurchaseSubmitRef?: {
    current: ((options?: CheckoutCoursePurchaseSubmitOptions) => Promise<boolean>) | null;
  };
  /** 購買結果／錯誤訊息，同步顯示在結帳面板下方按鈕附近，不用捲到遠處找。 */
  onPurchaseFeedback?: (message: string) => void;
}) {
  const [wallet, setWallet] = useState<WalletEntry[] | null>(null);
  const [message, setMessage] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [purchaseSetupRequired, setPurchaseSetupRequired] = useState(false);
  const [purchaseSetupMessage, setPurchaseSetupMessage] = useState("");
  const [courseMode, setCourseMode] = useState<"buy" | "today">("buy");
  const [purchaseQuantity, setPurchaseQuantity] = useState(1);
  const [paymentMethod] = useState("CASH");
  const [paymentReference, setPaymentReference] = useState("");
  const [purchasing, setPurchasing] = useState(false);
  const [purchaseMessage, setPurchaseMessage] = useState("");
  // 備援找票：結帳紀錄沒帶電話、客人又不在預約客人資料裡時（診斷碼
  // phone=0 booking=not_found），員工輸入客人領票電話重新查票。
  const [lookupPhoneInput, setLookupPhoneInput] = useState(memberPhone);
  const [appliedLookupPhone, setAppliedLookupPhone] = useState("");
  // 自動連結確認卡：打領票電話找到票、電話唯一且姓名一致時伺服器才給。
  const [linkPrompt, setLinkPrompt] = useState<{
    name: string;
    maskedPhone: string;
    canLink: boolean;
  } | null>(null);
  const [linkState, setLinkState] = useState<"idle" | "linking" | "linked" | "dismissed">("idle");
  const [linkMessage, setLinkMessage] = useState("");
  const effectivePhone = appliedLookupPhone || memberPhone;
  const kindsKey = kinds.join(",");
  const linesKey = JSON.stringify(lines);

  useEffect(() => {
    setPurchaseMessage("");
    setLookupPhoneInput(memberPhone);
    setAppliedLookupPhone("");
    setLinkPrompt(null);
    setLinkState("idle");
    setLinkMessage("");
    // memberPhone 隨結帳客人切換，輸入框預填已知電話
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  useEffect(() => {
    setSelectedId("");
    onChange(null);
    if (!customerId) {
      setWallet(null);
      return;
    }
    const controller = new AbortController();
    setWallet(null);
    setMessage("讀取票券…");
    const params = new URLSearchParams({ customerId });
    if (effectivePhone) params.set("memberPhone", effectivePhone);
    if (memberName) params.set("memberName", memberName);
    fetch("/api/staff/tickets?" + params.toString(), {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setWallet([]);
          setMessage(data.error || "讀取失敗，請重新整理。");
          return;
        }
        if (data.setupRequired) {
          setWallet([]);
          setMessage(data.message || "票券表未建立，請先執行 SQL。");
          return;
        }
        setPurchaseSetupRequired(data.coursePurchaseSetupRequired === true);
        setPurchaseSetupMessage(
          typeof data.coursePurchaseSetupMessage === "string"
            ? data.coursePurchaseSetupMessage
            : "",
        );
        setLinkPrompt(
          data.linkPrompt && typeof data.linkPrompt === "object"
            ? {
                name: String(data.linkPrompt.name ?? ""),
                maskedPhone: String(data.linkPrompt.maskedPhone ?? ""),
                canLink: data.linkPrompt.canLink === true,
              }
            : null,
        );
        const rows = (Array.isArray(data.wallet) ? data.wallet : []) as WalletEntry[];
        setWallet(rows.filter((row) => kindsKey.split(",").includes(row.ticket.kind)));
        setMessage(typeof data.message === "string" ? data.message : "");
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setWallet([]);
          setMessage("讀取失敗，請重新整理。");
        }
      });
    return () => controller.abort();
    // onChange 由父層傳入，不列入相依避免重複讀取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, effectivePhone, memberName, kindsKey, reloadNonce]);

  const parsedLines = useMemo<RedemptionLine[]>(
    () => JSON.parse(linesKey) as RedemptionLine[],
    [linesKey],
  );

  const options = useMemo(
    () =>
      (wallet ?? []).map((entry) => {
        const quote = parsedLines.length
          ? quoteTicketRedemption({
              ticket: entry.ticket,
              remainingUses: entry.remainingUses,
              remainingBalance: entry.remainingBalance,
              lines: parsedLines,
              today: new Date().toISOString().slice(0, 10),
            })
          : "先加入商品／課程";
        return { entry, quote };
      }),
    [wallet, parsedLines],
  );

  const selected = options.find((option) => option.entry.id === selectedId);
  const selectedQuote =
    selected && typeof selected.quote !== "string" ? selected.quote : null;

  const selectedTicket = selected?.entry.ticket ?? null;
  const isCoursePriceTicket =
    allowCoursePurchase &&
    selectedTicket?.kind === "course" &&
    selectedTicket.sessionPrice != null &&
    selectedTicket.sessionPrice > 0;
  const purchaseQuote =
    isCoursePriceTicket && selectedTicket
      ? quoteCourseTicketPurchase({
          ticket: selectedTicket,
          quantity: purchaseQuantity,
          today: new Date().toISOString().slice(0, 10),
        })
      : null;
  const maxBuy =
    purchaseQuote && typeof purchaseQuote !== "string"
      ? purchaseQuote.maxPurchaseQuantity
      : (selectedTicket?.maxPurchaseQuantity ?? 20);

  async function purchaseCourseSessions(
    options?: CheckoutCoursePurchaseSubmitOptions,
  ): Promise<boolean> {
    if (!selected || !isCoursePriceTicket || purchasing) return false;
    if (purchaseSetupRequired) {
      setPurchaseMessage(
        purchaseSetupMessage ||
          "SQL 未執行，先不要收款。",
      );
      return false;
    }
    if (typeof purchaseQuote === "string" || !purchaseQuote) {
      setPurchaseMessage(typeof purchaseQuote === "string" ? purchaseQuote : "選堂數");
      return false;
    }
    const reference =
      options?.checkoutReference?.trim() ||
      paymentReference.trim() ||
      `課程票購買-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${Math.random()
        .toString(36)
        .slice(2, 8)
        .toUpperCase()}`;
    if (
      !options?.skipConfirm &&
      !window.confirm(
        `確認收款 ${formatTwd(therapyTotal + purchaseQuote.total)}？今天療程 ${formatTwd(therapyTotal)} + 買 ${purchaseQuote.quantity} 堂 ${formatTwd(purchaseQuote.total)}。`,
      )
    )
      return false;
    setPurchasing(true);
    setPurchaseMessage("購買中…");
    try {
      const response = await fetch("/api/staff/tickets", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "purchaseCourseSessions",
          walletEntryId: selected.entry.id,
          customerId,
          memberPhone: effectivePhone,
          memberName,
          quantity: purchaseQuote.quantity,
          paymentMethod: options?.paymentMethod || paymentMethod,
          checkoutReference: reference,
          paymentConfirmed: true,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setPurchaseMessage(
          data.error || "堂數未入帳。勿再收款，請重試入帳。",
        );
        return false;
      }
      setPurchaseMessage(
        `已買 ${purchaseQuote.quantity} 堂 · ${formatTwd(purchaseQuote.total)}`,
      );
      setSelectedId("");
      setPurchaseQuantity(1);
      setPaymentReference("");
      onChange(null);
      setReloadNonce((value) => value + 1);
      return true;
    } catch {
      setPurchaseMessage("結果待確認，先查票券紀錄。勿再收款。");
      return false;
    } finally {
      setPurchasing(false);
    }
  }

  const purchaseAction: CheckoutCoursePurchaseAction | null =
    isCoursePriceTicket && courseMode === "buy" && !blockedReason
      ? {
          quantity:
            purchaseQuote && typeof purchaseQuote !== "string"
              ? purchaseQuote.quantity
              : purchaseQuantity,
          total:
            purchaseQuote && typeof purchaseQuote !== "string" ? purchaseQuote.total : 0,
          unitPrice:
            purchaseQuote && typeof purchaseQuote !== "string"
              ? purchaseQuote.unitPrice
              : (selectedTicket?.sessionPrice ?? 0),
          setupRequired: purchaseSetupRequired,
          purchasing,
          valid: Boolean(purchaseQuote && typeof purchaseQuote !== "string"),
        }
      : null;
  const purchaseActionKey = purchaseAction
    ? [
        purchaseAction.quantity,
        purchaseAction.total,
        purchaseAction.unitPrice,
        purchaseAction.setupRequired,
        purchaseAction.purchasing,
        purchaseAction.valid,
      ].join(":")
    : "";

  // 每次 render 都登記最新購買函式，讓最下方按鈕用到最新堂數與付款方式。
  useEffect(() => {
    if (coursePurchaseSubmitRef)
      coursePurchaseSubmitRef.current = (options) => purchaseCourseSessions(options);
  });
  useEffect(
    () => () => {
      if (coursePurchaseSubmitRef) coursePurchaseSubmitRef.current = null;
      onCoursePurchaseChange?.(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    onCoursePurchaseChange?.(purchaseAction);
    // 只在買堂數狀態真的改變時通知父層，避免重複 render。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purchaseActionKey]);
  useEffect(() => {
    onPurchaseFeedback?.(purchaseMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purchaseMessage]);

  // 購物車／明細改變時，重新通知父層最新試算；不適用就自動取消選票。
  useEffect(() => {
    if (!selectedId) return;
    if (isCoursePriceTicket && courseMode === "buy") {
      // 買堂數不折抵今天療程；金額在下方合併收款。
      onChange(null);
      return;
    }
    if (todayTicketBlockedReason) {
      // 今天已套用其他折扣：不能再用票折抵今天療程（買堂數模式不受影響）。
      onChange(null);
      return;
    }
    if (!selected || typeof selected.quote === "string") {
      setSelectedId("");
      onChange(null);
      if (selected && typeof selected.quote === "string")
        setMessage(selected.quote + "，已取消選票。");
      return;
    }
    onChange({
      walletEntryId: selected.entry.id,
      memberKey: selected.entry.memberKey,
      ticket: selected.entry.ticket,
      quote: selected.quote,
      lookupPhone: appliedLookupPhone || undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, linesKey, wallet, courseMode, isCoursePriceTicket, todayTicketBlockedReason]);

  const confirmLink = async () => {
    setLinkState("linking");
    setLinkMessage("");
    try {
      const response = await fetch("/api/staff/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          action: "linkCustomer",
          customerId,
          memberPhone: appliedLookupPhone,
          memberName,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setLinkState("idle");
        setLinkMessage(data.error || "連結失敗，資料沒有寫入，請稍後再試。");
        return;
      }
      setLinkState("linked");
      setLinkMessage(
        typeof data.message === "string" && data.message
          ? data.message
          : "連結好了，下次這位客人的票會自動出現。",
      );
    } catch {
      setLinkState("idle");
      setLinkMessage("連結失敗，資料沒有寫入，請確認網路後再試。");
    }
  };

  if (!customerId) return null;

  return (
    <section
      className="mt-3 space-y-2 rounded-lg border border-[#ebdbb8] bg-[#faf5ed] p-3"
      aria-label="結帳使用票券"
    >
      <h4 className="text-sm font-semibold">結帳使用票券</h4>
      {blockedReason ? (
        <p role="status" className="text-sm">
          {blockedReason}
        </p>
      ) : wallet === null ? (
        <p role="status" className="text-sm">
          {message || "讀取票券…"}
        </p>
      ) : options.length === 0 ? (
        <>
          <p role="status" className="text-sm">
            {message || "無可用票券。"}
          </p>
          <div className="flex items-end gap-2">
            <label className="block flex-1 text-sm">
              輸入領票電話找票
              <input
                type="tel"
                inputMode="tel"
                autoComplete="off"
                placeholder="客人領票時填的電話"
                className="mt-1 min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                value={lookupPhoneInput}
                disabled={disabled}
                onChange={(event) => setLookupPhoneInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    setAppliedLookupPhone(lookupPhoneInput.trim());
                  }
                }}
              />
            </label>
            <button
              type="button"
              disabled={disabled || lookupPhoneInput.trim().length < 8}
              className="min-h-10 shrink-0 rounded-lg bg-[#a35d6a] px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
              onClick={() => setAppliedLookupPhone(lookupPhoneInput.trim())}
            >
              找票
            </button>
          </div>
          <p className="text-xs text-[#6E6666]">
            電話只用來找這位客人的票，不會寫回客人資料。
          </p>
        </>
      ) : (
        <>
          {appliedLookupPhone && linkPrompt && linkState !== "dismissed" ? (
            <div className="space-y-2 rounded-lg border border-[#d9c39a] bg-white/70 p-3">
              {linkState === "linked" ? (
                <p role="status" className="text-sm font-medium">
                  {linkMessage}
                </p>
              ) : (
                <>
                  <p className="text-sm font-semibold">這是同一位客人嗎？</p>
                  <p className="text-sm">
                    會員紀錄：{linkPrompt.name}（{linkPrompt.maskedPhone}）。連結後下次結帳票會自動出現，不用再打電話找票。
                  </p>
                  {linkPrompt.canLink ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={disabled || linkState === "linking"}
                        className="min-h-10 rounded-lg bg-[#a35d6a] px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
                        onClick={confirmLink}
                      >
                        {linkState === "linking" ? "連結中…" : "是同一人，連結起來"}
                      </button>
                      <button
                        type="button"
                        disabled={disabled || linkState === "linking"}
                        className="min-h-10 rounded-lg border border-border bg-surface px-4 py-2 text-sm disabled:opacity-40"
                        onClick={() => setLinkState("dismissed")}
                      >
                        不是，先不要
                      </button>
                      {linkMessage ? (
                        <p role="status" className="text-sm">
                          {linkMessage}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p role="status" className="text-sm">
                      連結客人紀錄需要主管操作，請請主管登入後再連結；這次可以先選票結帳。
                    </p>
                  )}
                </>
              )}
            </div>
          ) : null}
          <label className="block text-sm">
            選票券
            <select
              className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
              value={selectedId}
              disabled={disabled}
              onChange={(event) => {
                setMessage("");
                setPurchaseMessage("");
                setCourseMode("buy");
                setPurchaseQuantity(1);
                setPaymentReference("");
                setSelectedId(event.target.value);
                if (!event.target.value) onChange(null);
              }}
            >
              <option value="">不使用票券</option>
              {options.map(({ entry, quote }) => (
                <option
                  key={entry.id}
                  value={entry.id}
                  disabled={typeof quote === "string"}
                >
                  {entry.ticket.name}
                  {entry.remainingUses != null
                    ? entry.ticket.kind === "course" && entry.remainingUses === 1
                      ? " · 1堂"
                      : ` · 剩 ${entry.remainingUses} ${entry.ticket.kind === "course" ? "堂" : "次"}`
                    : ""}
                  {entry.remainingBalance != null
                    ? ` · 餘額 ${formatTwd(entry.remainingBalance)}`
                    : ""}
                  {entry.ticket.kind === "course" &&
                  entry.ticket.sessionPrice != null &&
                  entry.ticket.sessionPrice > 0 &&
                  allowCoursePurchase
                    ? ` · 每堂 ${formatTwd(entry.ticket.sessionPrice)} · 最多買 ${entry.ticket.maxPurchaseQuantity ?? 20} 堂`
                    : entry.ticket.kind === "course" && entry.ticket.sessionPrice === 0
                      ? " · 已付，應收 $0"
                      : typeof quote === "string"
                        ? `（${quote}）`
                        : ` · 省下 ${formatTwd(quote.discountTotal)}`}
                </option>
              ))}
            </select>
          </label>
          {isCoursePriceTicket && selected ? (
            <div className="space-y-3 rounded-lg border border-[#d9c39a] bg-white/70 p-3">
              <div className="flex flex-wrap gap-2" role="group" aria-label="課程票使用方式">
                <button
                  type="button"
                  disabled={disabled || purchasing}
                  onClick={() => { setPurchaseMessage(""); setCourseMode("buy"); }}
                  className={
                    courseMode === "buy"
                      ? "rounded-full bg-[#74243a] px-3 py-1.5 text-sm font-bold text-white"
                      : "rounded-full border border-border px-3 py-1.5 text-sm"
                  }
                >
                  買堂數
                </button>
                <button
                  type="button"
                  disabled={disabled || purchasing}
                  onClick={() => { setPurchaseMessage(""); setCourseMode("today"); }}
                  className={
                    courseMode === "today"
                      ? "rounded-full bg-[#74243a] px-3 py-1.5 text-sm font-bold text-white"
                      : "rounded-full border border-border px-3 py-1.5 text-sm"
                  }
                >
                  今天付1堂
                </button>
              </div>
              {courseMode === "buy" ? (
                <>
                  <p className="text-sm">
                    單堂 {formatTwd(selected.entry.ticket.sessionPrice ?? 0)} · 最多買 {maxBuy} 堂
                  </p>
                  {purchaseSetupRequired ? (
                    <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">
                      {purchaseSetupMessage ||
                        "SQL 未執行：課程票購買堂數-2026-12-11.sql。先不要收款。"}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="block text-sm font-medium">
                      要買幾堂
                      <span className="mt-1 flex items-center gap-2">
                        <button
                          type="button"
                          aria-label="少買一堂"
                          disabled={disabled || purchasing || purchaseQuantity <= 1}
                          onClick={() => setPurchaseQuantity((value) => Math.max(1, value - 1))}
                          className="min-h-10 min-w-10 rounded-lg border border-border bg-surface text-lg disabled:opacity-50"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={maxBuy}
                          step={1}
                          value={purchaseQuantity}
                          disabled={disabled || purchasing}
                          onChange={(event) =>
                            setPurchaseQuantity(
                              Math.max(1, Math.min(maxBuy, Number(event.target.value) || 1)),
                            )
                          }
                          className="min-h-10 w-20 rounded-lg border border-border bg-surface px-3 py-2 text-center text-base font-bold"
                        />
                        <button
                          type="button"
                          aria-label="多買一堂"
                          disabled={disabled || purchasing || purchaseQuantity >= maxBuy}
                          onClick={() =>
                            setPurchaseQuantity((value) => Math.min(maxBuy, value + 1))
                          }
                          className="min-h-10 min-w-10 rounded-lg border border-border bg-surface text-lg disabled:opacity-50"
                        >
                          +
                        </button>
                        <button
                          type="button"
                          disabled={disabled || purchasing}
                          onClick={() => setPurchaseQuantity(maxBuy)}
                          className="min-h-10 rounded-lg border border-border bg-surface px-3 text-sm"
                        >
                          買滿 {maxBuy} 堂
                        </button>
                      </span>
                    </label>
                  </div>
                  <p role="status" className="text-base font-bold">
                    {typeof purchaseQuote === "string"
                      ? purchaseQuote
                      : purchaseQuote
                        ? `今天療程 ${formatTwd(therapyTotal)} + 買 ${purchaseQuote.quantity} 堂 ${formatTwd(purchaseQuote.total)} = ${formatTwd(therapyTotal + purchaseQuote.total)}`
                        : ""}
                  </p>
                  <p role="status" className="rounded-lg bg-[#faf5ed] px-3 py-2 text-sm font-medium">
                    {purchasing
                      ? "購買中…"
                      : purchaseSetupRequired
                        ? "SQL 未執行，先不要收款。"
                        : purchaseQuote && typeof purchaseQuote !== "string"
                          ? `按下方按鈕確認收款。`
                          : "選堂數後按下方按鈕。"}
                  </p>
                </>
              ) : todayTicketBlockedReason ? (
                <p className="text-sm">{todayTicketBlockedReason}</p>
              ) : (
                <p className="text-sm">按下方按鈕確認收款。</p>
              )}
              {purchaseMessage ? (
                <p role="status" className="rounded-lg bg-[#faf5ed] px-3 py-2 text-sm font-medium">
                  {purchaseMessage}
                </p>
              ) : null}
            </div>
          ) : null}
          {purchaseMessage && !isCoursePriceTicket ? (
            <p role="status" className="rounded-lg bg-white/70 px-3 py-2 text-sm font-medium">
              {purchaseMessage}
            </p>
          ) : null}
          {todayTicketBlockedReason && selected && !(isCoursePriceTicket && courseMode === "buy") && !isCoursePriceTicket ? (
            <p role="status" className="text-sm font-medium">{todayTicketBlockedReason}</p>
          ) : null}
          {selectedQuote && selected && !todayTicketBlockedReason && !(isCoursePriceTicket && courseMode === "buy") ? (
            <p role="status" className="text-sm font-medium">
              已選「{selected.entry.ticket.name}」：原價{" "}
              {formatTwd(selectedQuote.originalTotal)} · 省{" "}
              {formatTwd(selectedQuote.discountTotal)} · 應收{" "}
              {formatTwd(selectedQuote.payableTotal)}
              {selectedQuote.usesConsumed > 0
                ? ` · 本次扣 ${selectedQuote.usesConsumed} ${selected.entry.ticket.kind === "course" ? "堂" : "次"}，剩 ${selectedQuote.remainingUsesAfter ?? 0}`
                : ""}
              {selected.entry.ticket.kind === "stored_value"
                ? ` · 扣儲值票 ${formatTwd(selectedQuote.balanceConsumed)}，剩 ${formatTwd(selectedQuote.remainingBalanceAfter ?? 0)}`
                : ""}
              
            </p>
          ) : null}
          {message ? (
            <p role="alert" className="text-sm font-medium text-[#74243a]">
              {message}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

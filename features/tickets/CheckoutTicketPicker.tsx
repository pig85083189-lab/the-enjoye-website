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
};

/**
 * 「用這張票買堂數」選好時，通知結帳面板把最下方主按鈕換成購買確認。
 * 票券框內不再放第二顆確認按鈕，避免兩個金額、兩顆按鈕讓人按錯。
 */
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
  disabled = false,
  blockedReason = "",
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
  disabled?: boolean;
  /** 有其他優惠已選時傳入原因，票券不能同時用（一筆結帳一個優惠來源）。 */
  blockedReason?: string;
  onChange: (choice: CheckoutTicketChoice | null) => void;
  /** 買堂數模式的狀態（null = 不是買堂數模式，下方按鈕維持一般療程結帳）。 */
  onCoursePurchaseChange?: (action: CheckoutCoursePurchaseAction | null) => void;
  /** 結帳面板最下方按鈕按下時，呼叫這裡登記的購買函式。 */
  coursePurchaseSubmitRef?: { current: (() => Promise<void>) | null };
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
  const [paymentMethod, setPaymentMethod] = useState("CASH");
  const [paymentReference, setPaymentReference] = useState("");
  const [purchasing, setPurchasing] = useState(false);
  const [purchaseMessage, setPurchaseMessage] = useState("");
  const kindsKey = kinds.join(",");
  const linesKey = JSON.stringify(lines);

  useEffect(() => {
    setPurchaseMessage("");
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
    setMessage("正在讀取會員票券…");
    const params = new URLSearchParams({ customerId });
    if (memberPhone) params.set("memberPhone", memberPhone);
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
          setMessage(data.error || "讀取會員票券失敗，請重新整理再試。");
          return;
        }
        if (data.setupRequired) {
          setWallet([]);
          setMessage(data.message || "票券表還沒建立，請先執行票券 SQL。");
          return;
        }
        setPurchaseSetupRequired(data.coursePurchaseSetupRequired === true);
        setPurchaseSetupMessage(
          typeof data.coursePurchaseSetupMessage === "string"
            ? data.coursePurchaseSetupMessage
            : "",
        );
        const rows = (Array.isArray(data.wallet) ? data.wallet : []) as WalletEntry[];
        setWallet(rows.filter((row) => kindsKey.split(",").includes(row.ticket.kind)));
        setMessage(typeof data.message === "string" ? data.message : "");
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setWallet([]);
          setMessage("讀取會員票券失敗，請重新整理再試。");
        }
      });
    return () => controller.abort();
    // onChange 由父層傳入，不列入相依避免重複讀取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, memberPhone, memberName, kindsKey, reloadNonce]);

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
          : "先加入商品或課程，才能試算這張票";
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

  async function purchaseCourseSessions() {
    if (!selected || !isCoursePriceTicket || purchasing) return;
    if (purchaseSetupRequired) {
      setPurchaseMessage(
        purchaseSetupMessage ||
          "課程票購買堂數的 SQL 還沒執行，請先執行後再購買。執行前請不要收款、也不要扣票。",
      );
      return;
    }
    if (typeof purchaseQuote === "string" || !purchaseQuote) {
      setPurchaseMessage(typeof purchaseQuote === "string" ? purchaseQuote : "請選要買幾堂");
      return;
    }
    const reference =
      paymentReference.trim() ||
      `課程票購買-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${Math.random()
        .toString(36)
        .slice(2, 8)
        .toUpperCase()}`;
    if (
      !window.confirm(
        `確認已收 ${formatTwd(purchaseQuote.total)}（${purchaseQuote.quantity} 堂 × ${formatTwd(purchaseQuote.unitPrice)}）？付款後抽到的票會用完，買到的 ${purchaseQuote.quantity} 堂會放入會員票券包。`,
      )
    )
      return;
    setPurchasing(true);
    setPurchaseMessage("正在購買堂數，請稍等，不要重複按…");
    try {
      const response = await fetch("/api/staff/tickets", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "purchaseCourseSessions",
          walletEntryId: selected.entry.id,
          customerId,
          memberPhone,
          memberName,
          quantity: purchaseQuote.quantity,
          paymentMethod,
          checkoutReference: reference,
          paymentConfirmed: true,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setPurchaseMessage(
          data.error || "購買失敗，沒有扣票也沒有入帳，請確認後再試。不要重複收款。",
        );
        return;
      }
      setPurchaseMessage(
        data.message ||
          `已購買 ${purchaseQuote.quantity} 堂，總額 ${formatTwd(purchaseQuote.total)}，已放入會員票券包。`,
      );
      setSelectedId("");
      setPurchaseQuantity(1);
      setPaymentReference("");
      onChange(null);
      setReloadNonce((value) => value + 1);
    } catch {
      setPurchaseMessage("購買結果無法確認，請先到交易紀錄 → 票券紀錄查看，不要重複收款。");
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
      coursePurchaseSubmitRef.current = () => purchaseCourseSessions();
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
      // 買堂數是另外一筆購買，不折抵今天這筆療程結帳。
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
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, linesKey, wallet, courseMode, isCoursePriceTicket]);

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
          {message || "正在讀取會員票券…"}
        </p>
      ) : options.length === 0 ? (
        <p role="status" className="text-sm">
          {message || "這位會員目前沒有可用在這次結帳的票券。"}
        </p>
      ) : (
        <>
          <label className="block text-sm">
            選一張票（一次結帳用一張）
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
                      ? " · 一張票用一堂、用完失效"
                      : ` · 剩 ${entry.remainingUses} ${entry.ticket.kind === "course" ? "堂" : "次"}`
                    : ""}
                  {entry.remainingBalance != null
                    ? ` · 可用金額 ${formatTwd(entry.remainingBalance)}`
                    : ""}
                  {entry.ticket.kind === "course" &&
                  entry.ticket.sessionPrice != null &&
                  entry.ticket.sessionPrice > 0 &&
                  allowCoursePurchase
                    ? ` · 每堂 ${formatTwd(entry.ticket.sessionPrice)} · 最多可以買 ${entry.ticket.maxPurchaseQuantity ?? 20} 堂`
                    : entry.ticket.kind === "course" && entry.ticket.sessionPrice === 0
                      ? " · 已付款堂數，本次不用再付"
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
                  用這張票買堂數（之後用）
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
                  今天用這張票付 1 堂
                </button>
              </div>
              {courseMode === "buy" ? (
                <>
                  <p className="text-sm">
                    抽到的單堂價 {formatTwd(selected.entry.ticket.sessionPrice ?? 0)}，
                    最多可以買 {maxBuy} 堂。選要買幾堂，總額 = 單堂價 × 堂數；
                    付款後抽到的票用完，買到的堂數放入會員票券包，之後上課一堂扣一張、不用再付。
                    這筆購買不會折抵今天的療程結帳，也不會同時收今天療程的費用。
                    選好堂數與付款方式後，請按結帳面板最下方的按鈕確認收款購買；
                    今天的療程請在購買完成後另外結帳。
                  </p>
                  {purchaseSetupRequired ? (
                    <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">
                      {purchaseSetupMessage ||
                        "課程票購買堂數的 SQL 還沒執行。請先在 Finance SQL Editor 執行「課程票購買堂數-2026-12-11.sql」，執行前請不要收款、也不要扣票。"}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="block text-sm font-medium">
                      要買幾堂（1–{maxBuy} 堂）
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
                    <label className="block text-sm font-medium">
                      付款方式
                      <select
                        value={paymentMethod}
                        disabled={disabled || purchasing}
                        onChange={(event) => setPaymentMethod(event.target.value)}
                        className="mt-1 block min-h-10 rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                      >
                        <option value="CASH">現金</option>
                        <option value="CARD">刷卡</option>
                        <option value="TRANSFER">轉帳</option>
                        <option value="OTHER">其他</option>
                      </select>
                    </label>
                    <label className="block min-w-44 flex-1 text-sm font-medium">
                      收據／付款編號（可空白，系統會產生）
                      <input
                        value={paymentReference}
                        disabled={disabled || purchasing}
                        onChange={(event) => setPaymentReference(event.target.value)}
                        className="mt-1 block min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                        placeholder="例：收據編號"
                      />
                    </label>
                  </div>
                  <p role="status" className="text-base font-bold">
                    {typeof purchaseQuote === "string"
                      ? purchaseQuote
                      : purchaseQuote
                        ? `${purchaseQuote.quantity} 堂 × ${formatTwd(purchaseQuote.unitPrice)} = 總額 ${formatTwd(purchaseQuote.total)}`
                        : ""}
                  </p>
                  <p role="status" className="rounded-lg bg-[#faf5ed] px-3 py-2 text-sm font-medium">
                    {purchasing
                      ? "正在購買堂數，請稍等，不要重複按…"
                      : purchaseSetupRequired
                        ? "設定還沒完成，最下方按鈕已停用。請先完成上方說明，執行前不要收款、也不要扣票。"
                        : purchaseQuote && typeof purchaseQuote !== "string"
                          ? `確認無誤後，請按最下方「確認收款，購買 ${purchaseQuote.quantity} 堂 ${formatTwd(purchaseQuote.total)}」完成購買。這裡不會另外再收一次。`
                          : "請先選要買幾堂，再按最下方按鈕確認收款購買。"}
                  </p>
                </>
              ) : (
                <p className="text-sm">
                  今天這堂用抽到的單堂價付，請按最下方按鈕確認收款（按鈕會顯示今天應收金額）。
                  結帳完成後這張票用完，不會另外買堂數。
                </p>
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
          {selectedQuote && selected && !(isCoursePriceTicket && courseMode === "buy") ? (
            <p role="status" className="text-sm font-medium">
              已選「{selected.entry.ticket.name}」：原價{" "}
              {formatTwd(selectedQuote.originalTotal)} · 票券省下{" "}
              {formatTwd(selectedQuote.discountTotal)} · 應收{" "}
              {formatTwd(selectedQuote.payableTotal)}
              {selectedQuote.usesConsumed > 0
                ? ` · 本次扣 ${selectedQuote.usesConsumed} ${selected.entry.ticket.kind === "course" ? "堂" : "次"}，剩 ${selectedQuote.remainingUsesAfter ?? 0}${selectedQuote.remainingUsesAfter === 0 ? "，用完失效" : ""}`
                : ""}
              。結帳完成才會扣票。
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

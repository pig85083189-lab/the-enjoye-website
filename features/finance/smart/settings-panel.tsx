"use client";

/**
 * Finance settings. Advanced sections stay collapsed by default, but the
 * card-fee rate gets a prominent entry (CardFeeSettingsEntry) on 營運總覽
 * and 營運報表 so it is findable without hunting through tabs. When
 * settings are unavailable the forms stay disabled — no fake saves.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { formatTwd } from "@/lib/commerce/money";
import {
  EXPENSE_CATEGORY_LABEL,
  EXPENSE_CATEGORY_ORDER,
} from "@/lib/finance/domain";
import { taipeiYmdFromInstant } from "@/lib/finance/period";
import type {
  SmartSettingsAction,
  SmartSettingsPayload,
} from "@/lib/finance/smart-metrics";
import {
  DEFAULT_PRICE_LIST_STORE_NAME,
  PRICE_LIST_STORE_NAME_MAX_LENGTH,
  effectivePriceListStoreName,
  normalizePriceListStoreName,
  readPriceListStoreName,
  withPriceListStoreName,
} from "@/lib/finance/price-list-store-name";
import type { FinanceWorkspaceContext } from "../FinanceWorkspace";
import { newIdempotencyKey, postSmartSettingsAction } from "./smart-client";
import { CostSettingsSection } from "./cost-settings";
import {
  Field,
  SMART,
  SettingsUnavailableBanner,
  SmartBanner,
  SmartButton,
  SmartDetails,
  SmartTable,
  smartInputClass,
  smartInputStyle,
} from "./shared";

export type SmartSettingsSection =
  | "settings"
  | "priceList"
  | "target"
  | "budget"
  | "recurring"
  | "cost"
  | "category"
  | "archive";

const TARGET_METRICS: Array<{ id: string; label: string; count?: boolean }> = [
  { id: "NET_RECEIPTS", label: "淨實收" },
  { id: "GROSS_RECEIPTS", label: "毛收款" },
  { id: "SERVICE_REVENUE", label: "服務收入" },
  { id: "PRODUCT_REVENUE", label: "產品銷售" },
  { id: "PACKAGE_SALE", label: "套票銷售" },
  { id: "STORED_VALUE_TOPUP", label: "儲值入帳" },
  { id: "EXPENSE_TOTAL", label: "支出總額" },
  { id: "TRANSACTION_COUNT", label: "交易筆數", count: true },
];

function currentMonth(): string {
  return `${taipeiYmdFromInstant(new Date()).slice(0, 7)}-01`;
}

function num(value: string): number | null {
  const parsed = Number(value.replace(/,/g, ""));
  return value.trim() && Number.isFinite(parsed) ? Math.round(parsed) : null;
}

export function SmartSettingsPanel({
  ctx,
  settings,
  canWrite,
  sections,
  onPayload,
  onReload,
  closeSnapshot,
  settingsDefaultOpen = false,
  cardFeeInputId,
  priceListDefaultOpen = false,
  priceListInputId,
}: {
  ctx: FinanceWorkspaceContext;
  settings: SmartSettingsPayload | null;
  canWrite: boolean;
  sections: SmartSettingsSection[];
  onPayload: (payload: SmartSettingsPayload) => void;
  onReload: () => void;
  /** Return null when the month's numbers are incomplete and must not close. */
  closeSnapshot?: (periodMonth: string) => Record<string, unknown> | null;
  /** Entry-point mode: show the card-fee form already expanded. */
  settingsDefaultOpen?: boolean;
  /** DOM id for the card-fee rate input, so the entry can scroll/focus it. */
  cardFeeInputId?: string;
  /** Entry-point mode: show the price-list store-name form expanded. */
  priceListDefaultOpen?: boolean;
  /** DOM id for the store-name input, so the entry can scroll/focus it. */
  priceListInputId?: string;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [messageAction, setMessageAction] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const showMessage = (action: string | null, text: string | null) => {
    setMessageAction(action);
    setMessage(text);
  };
  const ready = settings?.availability === "ready";
  const disabled = !ready || !canWrite || busy;
  const month = currentMonth();

  const submit = async (
    action: Exclude<SmartSettingsAction, "list">,
    data: Record<string, unknown>,
  ) => {
    setBusy(true);
    showMessage(action, null);
    const result = await postSmartSettingsAction({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      action,
      data,
      idempotencyKey: newIdempotencyKey(action),
    });
    setBusy(false);
    showMessage(action, result.ok ? "已儲存" : result.message);
    if (result.ok) {
      if (result.payload && result.payload.availability === "ready") onPayload(result.payload);
      else onReload();
      ctx.refreshFinance();
    }
  };

  const form = (
    title: string,
    subtitle: string,
    onSubmit: (data: FormData) => Record<string, unknown> | { error: string } | null,
    action: Exclude<SmartSettingsAction, "list">,
    children: ReactNode,
    submitLabel = "儲存",
    defaultOpen = false,
  ) => (
    <SmartDetails title={title} subtitle={subtitle} defaultOpen={defaultOpen}>
      <form
        className="grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-2"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const data = onSubmit(new FormData(event.currentTarget));
          if (data && typeof data.error === "string") showMessage(action, data.error);
          else if (data) void submit(action, data);
          else showMessage(action, "請填寫必填欄位，金額需為整數。");
        }}
      >
        {children}
        <div className="flex min-w-0 flex-col items-start gap-2">
          <SmartButton type="submit" variant="primary" disabled={disabled}>
            {busy && messageAction === action ? "儲存中…" : submitLabel}
          </SmartButton>
          {message && messageAction === action ? (
            <SmartBanner level="info">{message}</SmartBanner>
          ) : null}
        </div>
      </form>
    </SmartDetails>
  );

  const text = (data: FormData, key: string) => String(data.get(key) ?? "").trim();

  return (
    <div className="min-w-0 space-y-4">
      <SettingsUnavailableBanner settings={settings} />
      {ready && !canWrite ? (
        <SmartBanner level="info">
          只能查看；修改限店主／店長。
        </SmartBanner>
      ) : null}
      {message && !messageAction ? <SmartBanner level="info">{message}</SmartBanner> : null}

      {sections.includes("settings")
        ? form(
            "刷卡手續費設定",
            "店家吸收的刷卡費率（例：填 2.5 就是 2.5%）；目標算法也在這裡",
            (data) => {
              const feePercent = text(data, "cardFeePercent");
              const fee = feePercent ? Number(feePercent) : null;
              if (fee !== null && (!Number.isFinite(fee) || fee < 0 || fee > 100)) {
                return { error: "刷卡手續費率請填 0–100 的數字（例：2.5），未儲存。" };
              }
              const lockDayText = text(data, "monthCloseLockDay");
              const lockDay = lockDayText ? Number(lockDayText) : null;
              if (lockDay !== null && (!Number.isInteger(lockDay) || lockDay < 1 || lockDay > 28)) {
                return { error: "提醒封存日請填 1–28 的整數或留空，未儲存。" };
              }
              const current = settings?.settings;
              return {
                scope: "location",
                currency: current?.currency ?? "TWD",
                timezone: current?.timezone ?? "Asia/Taipei",
                settings: current?.settings ?? {},
                cardFeeBps: fee === null ? null : Math.round(fee * 100),
                targetBasis: text(data, "targetBasis") || "NET_RECEIPTS",
                monthCloseLockDay: lockDay,
                recurringAutoPost: data.get("recurringAutoPost") === "on",
                rowVersion:
                  current?.source === "location" ? (current.rowVersion ?? null) : null,
              };
            },
            "saveSettings",
            <>
              <Field label="刷卡手續費率（%）例：2.5">
                <input
                  id={cardFeeInputId}
                  name="cardFeePercent"
                  placeholder="例：2.5"
                  inputMode="decimal"
                  defaultValue={
                    settings?.settings?.cardFeeBps != null
                      ? settings.settings.cardFeeBps / 100
                      : ""
                  }
                  className={smartInputClass}
                  style={smartInputStyle}
                  disabled={disabled}
                />
              </Field>
              <Field label="目標算法">
                <select
                  name="targetBasis"
                  defaultValue={settings?.settings?.targetBasis ?? "NET_RECEIPTS"}
                  className={smartInputClass}
                  style={smartInputStyle}
                  disabled={disabled}
                >
                  <option value="NET_RECEIPTS">淨實收（扣退款）</option>
                  <option value="GROSS_RECEIPTS">毛收款（未扣退款）</option>
                </select>
              </Field>
              <Field label="提醒封存日（1–28，可空）">
                <input
                  name="monthCloseLockDay"
                  inputMode="numeric"
                  defaultValue={settings?.settings?.monthCloseLockDay ?? ""}
                  className={smartInputClass}
                  style={smartInputStyle}
                  disabled={disabled}
                />
              </Field>
              <label className="flex min-h-11 min-w-0 items-center gap-2 break-words text-sm">
                <input
                  type="checkbox"
                  name="recurringAutoPost"
                  defaultChecked={settings?.settings?.recurringAutoPost ?? false}
                  disabled={disabled}
                />
                固定費用自動入帳
              </label>
            </>,
            "儲存刷卡手續費設定",
            settingsDefaultOpen,
          )
        : null}

      {sections.includes("priceList")
        ? form(
            "價目表店名",
            `會員站價目表收據最上面顯示的店名，每家店各自設定；清空儲存回復預設 ${DEFAULT_PRICE_LIST_STORE_NAME}`,
            (data) => {
              const raw = text(data, "priceListStoreName");
              if (raw && !normalizePriceListStoreName(raw)) {
                return {
                  error: `價目表店名請填 ${PRICE_LIST_STORE_NAME_MAX_LENGTH} 個字以內，未儲存。`,
                };
              }
              const current = settings?.settings;
              return {
                scope: "location",
                currency: current?.currency ?? "TWD",
                timezone: current?.timezone ?? "Asia/Taipei",
                settings: withPriceListStoreName(current?.settings, raw),
                cardFeeBps: current?.cardFeeBps ?? null,
                targetBasis: current?.targetBasis ?? "NET_RECEIPTS",
                monthCloseLockDay: current?.monthCloseLockDay ?? null,
                recurringAutoPost: current?.recurringAutoPost ?? false,
                rowVersion:
                  current?.source === "location" ? (current.rowVersion ?? null) : null,
              };
            },
            "saveSettings",
            <>
              <Field label="價目表店名（中英文都可以）">
                <input
                  key={effectivePriceListStoreName(settings?.settings?.settings)}
                  id={priceListInputId}
                  name="priceListStoreName"
                  placeholder={`例：${DEFAULT_PRICE_LIST_STORE_NAME} 或 悅享美學`}
                  maxLength={PRICE_LIST_STORE_NAME_MAX_LENGTH}
                  defaultValue={effectivePriceListStoreName(
                    settings?.settings?.settings,
                  )}
                  className={smartInputClass}
                  style={smartInputStyle}
                  disabled={disabled}
                />
              </Field>
              <p
                className="min-w-0 break-words text-sm min-[640px]:col-span-2"
                style={{ color: SMART.muted }}
              >
                目前顯示「
                {effectivePriceListStoreName(settings?.settings?.settings)}」
                {readPriceListStoreName(settings?.settings?.settings)
                  ? ""
                  : `（預設，未設定）`}
                。改好按儲存，會員站價目表就會用這個名字；清空再儲存就回復預設{" "}
                {DEFAULT_PRICE_LIST_STORE_NAME}。
              </p>
            </>,
            "儲存價目表店名",
            priceListDefaultOpen,
          )
        : null}

      {sections.includes("target")
        ? form(
            "月目標",
            "設定每月目標",
            (data) => {
              const metric = text(data, "metric");
              const amount = num(text(data, "amount"));
              if (!metric || amount === null) return null;
              const isCount = TARGET_METRICS.find((row) => row.id === metric)?.count;
              return {
                periodMonth: `${text(data, "periodMonth")}-01`,
                metric,
                targetAmountMinor: isCount ? null : amount,
                targetCount: isCount ? amount : null,
                note: text(data, "note") || null,
              };
            },
            "saveTarget",
            <>
              <Field label="月份">
                <input type="month" name="periodMonth" required defaultValue={month.slice(0, 7)} className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="指標">
                <select name="metric" className={smartInputClass} style={smartInputStyle} disabled={disabled}>
                  {TARGET_METRICS.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="目標金額／筆數">
                <input name="amount" inputMode="numeric" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="備註">
                <input name="note" className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
            </>,
          )
        : null}

      {sections.includes("budget")
        ? form(
            "支出預算",
            "設定每月支出預算",
            (data) => {
              const amount = num(text(data, "amount"));
              if (amount === null) return null;
              const systemCode = text(data, "systemCode");
              return {
                periodMonth: `${text(data, "periodMonth")}-01`,
                systemCode: systemCode || null,
                categoryId: null,
                budgetAmountMinor: amount,
                warnThresholdBps: Math.round((Number(text(data, "warnPercent")) || 80) * 100),
              };
            },
            "saveBudget",
            <>
              <Field label="月份">
                <input type="month" name="periodMonth" required defaultValue={month.slice(0, 7)} className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="分類">
                <select name="systemCode" className={smartInputClass} style={smartInputStyle} disabled={disabled}>
                  <option value="">支出總預算</option>
                  {EXPENSE_CATEGORY_ORDER.map((code) => (
                    <option key={code} value={code}>
                      {EXPENSE_CATEGORY_LABEL[code]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="預算金額">
                <input name="amount" inputMode="numeric" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="提醒門檻 %">
                <input name="warnPercent" inputMode="numeric" defaultValue={80} className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
            </>,
          )
        : null}

      {sections.includes("recurring")
        ? form(
            "固定費用",
            "店租等定期要付的費用",
            (data) => {
              const amount = num(text(data, "amount"));
              if (!text(data, "name") || amount === null) return null;
              return {
                name: text(data, "name"),
                vendor: text(data, "vendor") || null,
                systemCode: text(data, "systemCode") || "OTHER",
                categoryId: null,
                amountMinor: amount,
                amountIsEstimate: data.get("amountIsEstimate") === "on",
                paymentMethod: text(data, "paymentMethod") || null,
                frequency: text(data, "frequency") || "MONTHLY",
                dayOfMonth: num(text(data, "dayOfMonth")) ?? 1,
                startPeriodMonth: `${text(data, "startPeriodMonth")}-01`,
                endPeriodMonth: text(data, "endPeriodMonth")
                  ? `${text(data, "endPeriodMonth")}-01`
                  : null,
                isActive: true,
              };
            },
            "saveRecurring",
            <>
              <Field label="名稱（例：店租）">
                <input name="name" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="廠商">
                <input name="vendor" className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="分類">
                <select name="systemCode" className={smartInputClass} style={smartInputStyle} disabled={disabled}>
                  {EXPENSE_CATEGORY_ORDER.map((code) => (
                    <option key={code} value={code}>
                      {EXPENSE_CATEGORY_LABEL[code]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="金額">
                <input name="amount" inputMode="numeric" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="頻率">
                <select name="frequency" className={smartInputClass} style={smartInputStyle} disabled={disabled}>
                  <option value="MONTHLY">每月</option>
                  <option value="QUARTERLY">每季</option>
                  <option value="YEARLY">每年</option>
                </select>
              </Field>
              <Field label="每月幾號">
                <input name="dayOfMonth" inputMode="numeric" defaultValue={1} className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="開始月份">
                <input type="month" name="startPeriodMonth" required defaultValue={month.slice(0, 7)} className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="結束月份（可空）">
                <input type="month" name="endPeriodMonth" className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="付款方式">
                <select name="paymentMethod" className={smartInputClass} style={smartInputStyle} disabled={disabled}>
                  <option value="">未設定</option>
                  <option value="TRANSFER">轉帳</option>
                  <option value="CASH">現金</option>
                  <option value="CARD">刷卡</option>
                  <option value="OTHER">其他</option>
                </select>
              </Field>
              <label className="flex min-h-11 min-w-0 items-center gap-2 break-words text-sm">
                <input type="checkbox" name="amountIsEstimate" disabled={disabled} />
                金額浮動
              </label>
            </>,
          )
        : null}

      {message && messageAction === "saveCost" ? (
        <SmartBanner level="info">{message}</SmartBanner>
      ) : null}
      {sections.includes("cost") ? (
        <CostSettingsSection
          organizationId={ctx.organizationId}
          locationId={ctx.locationId}
          settings={settings}
          disabled={disabled}
          onSubmitCost={(data) => void submit("saveCost", data)}
          onInvalid={(text) => showMessage("saveCost", text)}
        />
      ) : null}

      {sections.includes("category")
        ? form(
            "支出分類設定",
            "一般不用填；需要自訂分類時再設定",
            (data) => {
              if (!text(data, "code") || !text(data, "name")) return null;
              return {
                code: text(data, "code").toUpperCase(),
                name: text(data, "name"),
                systemCode: text(data, "systemCode") || null,
                parentId: null,
                sortOrder: num(text(data, "sortOrder")) ?? 0,
                isActive: true,
              };
            },
            "saveCategory",
            <>
              <Field label="代碼">
                <input name="code" required placeholder="RENT_SHOP" className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="顯示名稱">
                <input name="name" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="對應分類">
                <select name="systemCode" className={smartInputClass} style={smartInputStyle} disabled={disabled}>
                  <option value="">未對應（歸其他）</option>
                  {EXPENSE_CATEGORY_ORDER.map((code) => (
                    <option key={code} value={code}>
                      {EXPENSE_CATEGORY_LABEL[code]}
                    </option>
                  ))}
                </select>
              </Field>
            </>,
          )
        : null}

      {sections.includes("archive") ? (
        <SmartDetails
          title="月封存"
          subtitle="月底結帳後再封存；一般不用操作"
          defaultOpen={false}
        >
          <div className="grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-2">
            <form
              className="min-w-0 space-y-3"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                const periodMonth = `${String(data.get("periodMonth") ?? "")}-01`;
                const snapshot = closeSnapshot?.(periodMonth) ?? null;
                if (!snapshot) {
                  showMessage("closeMonth", "此月資料不完整，暫時不能封存。");
                  return;
                }
                void submit("closeMonth", { periodMonth, ...snapshot });
              }}
            >
              <Field label="封存月份">
                <input type="month" name="periodMonth" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <SmartButton type="submit" variant="primary" disabled={disabled}>
                封存此月
              </SmartButton>
              {message && messageAction === "closeMonth" ? (
                <SmartBanner level="info">{message}</SmartBanner>
              ) : null}
            </form>
            <form
              className="min-w-0 space-y-3"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                const reason = String(data.get("reason") ?? "").trim();
                if (!reason) {
                  showMessage("reopenMonth", "重開封存必須填原因。");
                  return;
                }
                void submit("reopenMonth", {
                  periodMonth: `${String(data.get("periodMonth") ?? "")}-01`,
                  reason,
                });
              }}
            >
              <Field label="重開月份">
                <input type="month" name="periodMonth" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="重開原因（必填）">
                <input name="reason" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <SmartButton type="submit" disabled={disabled}>重開封存</SmartButton>
              {message && messageAction === "reopenMonth" ? (
                <SmartBanner level="info">{message}</SmartBanner>
              ) : null}
            </form>
          </div>
          <div className="mt-4 min-w-0">
            <SmartTable
              headers={["月份", "狀態", "修訂", "淨實收", "支出", "封存時間"]}
              isEmpty={!settings || (settings.closes.length === 0 && settings.snapshots.length === 0)}
              emptyText={ready ? "尚無封存紀錄" : "目前無法讀取"}
            >
              {(settings?.snapshots ?? []).map((row, index) => (
                <tr key={`${row.periodMonth}-${row.revision}-${index}`} className="border-t" style={{ borderColor: SMART.border }}>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.periodMonth.slice(0, 7)}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {settings?.closes.find((c) => c.periodMonth === row.periodMonth)?.status === "CLOSED"
                      ? "已封存"
                      : "已重開"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">v{row.revision}</td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                    {row.netReceiptsMinor === null ? "資料不足" : formatTwd(row.netReceiptsMinor)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                    {row.expenseTotalMinor === null ? "資料不足" : formatTwd(row.expenseTotalMinor)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.createdAt?.slice(0, 10) ?? "—"}</td>
                </tr>
              ))}
            </SmartTable>
          </div>
        </SmartDetails>
      ) : null}
    </div>
  );
}

/**
 * Prominent card-fee entry for 營運總覽 / 營運報表: one obvious button
 * showing the current rate; tapping expands the settings form in place
 * and scrolls to + focuses the rate field. Same save path, same
 * permissions (canWrite) as SmartSettingsPanel — entry only, no new logic.
 */
export function CardFeeSettingsEntry({
  ctx,
  settings,
  canWrite,
  onPayload,
  onReload,
  anchorId,
}: {
  ctx: FinanceWorkspaceContext;
  settings: SmartSettingsPayload | null;
  canWrite: boolean;
  onPayload: (payload: SmartSettingsPayload) => void;
  onReload: () => void;
  /** Unique per page, e.g. "overview-card-fee" / "ops-report-card-fee". */
  anchorId: string;
}) {
  const [open, setOpen] = useState(false);
  const inputId = `${anchorId}-rate`;
  const ready = settings?.availability === "ready";
  const rateBps = settings?.settings?.cardFeeBps ?? null;
  const status = !settings
    ? "讀取中…點這裡查看"
    : !ready
      ? "財務設定尚未啟用，點這裡查看原因"
      : rateBps != null
        ? `目前 ${rateBps / 100}% · 店家吸收，點這裡修改`
        : "尚未設定 · 店家吸收，例：填 2.5 就是 2.5%";
  const hint = ready && !canWrite ? "只能查看；修改限店主／店長" : null;

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const input = document.getElementById(inputId) as HTMLInputElement | null;
      if (input && !input.disabled) {
        input.scrollIntoView({ behavior: "smooth", block: "center" });
        input.focus({ preventScroll: true });
      } else {
        document
          .getElementById(anchorId)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, anchorId, inputId]);

  return (
    <div className="smart-no-print min-w-0 space-y-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={anchorId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-14 w-full min-w-0 items-center justify-between gap-3 rounded-3xl border px-4 py-3 text-left"
        style={{ background: SMART.soft, borderColor: SMART.primary, color: SMART.text }}
      >
        <span className="min-w-0">
          <span className="block break-words text-base font-semibold">刷卡手續費設定</span>
          <span className="mt-0.5 block break-words text-sm" style={{ color: SMART.muted }}>
            {status}
            {hint ? ` · ${hint}` : ""}
          </span>
        </span>
        <span
          aria-hidden
          className="shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium"
          style={{ background: SMART.card, borderColor: SMART.border, color: SMART.primary }}
        >
          {open ? "收合" : "展開設定"}
        </span>
      </button>
      {open ? (
        <div id={anchorId} className="min-w-0 scroll-mt-4">
          <SmartSettingsPanel
            ctx={ctx}
            settings={settings}
            canWrite={canWrite}
            sections={["settings"]}
            onPayload={onPayload}
            onReload={onReload}
            settingsDefaultOpen
            cardFeeInputId={inputId}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Prominent price-list store-name entry for 營運總覽: one obvious button
 * showing the name the member-site price-list receipt currently displays;
 * tapping expands the form in place and scrolls to + focuses the field.
 * Same save path (saveSettings into finance_settings.settings jsonb) and
 * same permissions (canWrite, OWNER/MANAGER server-side) as the card-fee
 * entry — entry only, no new storage.
 */
export function PriceListStoreNameEntry({
  ctx,
  settings,
  canWrite,
  onPayload,
  onReload,
  anchorId,
}: {
  ctx: FinanceWorkspaceContext;
  settings: SmartSettingsPayload | null;
  canWrite: boolean;
  onPayload: (payload: SmartSettingsPayload) => void;
  onReload: () => void;
  /** Unique per page, e.g. "overview-price-list-store-name". */
  anchorId: string;
}) {
  const [open, setOpen] = useState(false);
  const inputId = `${anchorId}-name`;
  const ready = settings?.availability === "ready";
  const configured = readPriceListStoreName(settings?.settings?.settings);
  const status = !settings
    ? "讀取中…點這裡查看"
    : !ready
      ? "財務設定尚未啟用，點這裡查看原因"
      : configured
        ? `目前顯示「${configured}」，點這裡修改`
        : `未設定 · 預設顯示「${DEFAULT_PRICE_LIST_STORE_NAME}」，點這裡修改`;
  const hint = ready && !canWrite ? "只能查看；修改限店主／店長" : null;

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const input = document.getElementById(inputId) as HTMLInputElement | null;
      if (input && !input.disabled) {
        input.scrollIntoView({ behavior: "smooth", block: "center" });
        input.focus({ preventScroll: true });
      } else {
        document
          .getElementById(anchorId)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, anchorId, inputId]);

  return (
    <div className="smart-no-print min-w-0 space-y-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={anchorId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-14 w-full min-w-0 items-center justify-between gap-3 rounded-3xl border px-4 py-3 text-left"
        style={{ background: SMART.soft, borderColor: SMART.primary, color: SMART.text }}
      >
        <span className="min-w-0">
          <span className="block break-words text-base font-semibold">價目表店名</span>
          <span className="mt-0.5 block break-words text-sm" style={{ color: SMART.muted }}>
            {status}
            {hint ? ` · ${hint}` : ""}
          </span>
        </span>
        <span
          aria-hidden
          className="shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium"
          style={{ background: SMART.card, borderColor: SMART.border, color: SMART.primary }}
        >
          {open ? "收合" : "展開設定"}
        </span>
      </button>
      {open ? (
        <div id={anchorId} className="min-w-0 scroll-mt-4">
          <SmartSettingsPanel
            ctx={ctx}
            settings={settings}
            canWrite={canWrite}
            sections={["priceList"]}
            onPayload={onPayload}
            onReload={onReload}
            priceListDefaultOpen
            priceListInputId={inputId}
          />
        </div>
      ) : null}
    </div>
  );
}

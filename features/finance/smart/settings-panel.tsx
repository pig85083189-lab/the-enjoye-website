"use client";

/**
 * Settings management forms (targets/budgets/recurring/costs/categories/
 * finance settings/month close). Writes go through
 * POST /api/staff/finance/settings (OWNER/MANAGER server-side).
 * When finance_* tables are missing the panel shows 需先跑 SQL and
 * disables every form — no fake saves.
 */
import { useState, type FormEvent, type ReactNode } from "react";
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
import type { FinanceWorkspaceContext } from "../FinanceWorkspace";
import { newIdempotencyKey, postSmartSettingsAction } from "./smart-client";
import {
  Field,
  SMART,
  SettingsUnavailableBanner,
  SmartBanner,
  SmartButton,
  SmartCard,
  SmartTable,
  smartInputClass,
  smartInputStyle,
} from "./shared";

export type SmartSettingsSection =
  | "settings"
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
}: {
  ctx: FinanceWorkspaceContext;
  settings: SmartSettingsPayload | null;
  canWrite: boolean;
  sections: SmartSettingsSection[];
  onPayload: (payload: SmartSettingsPayload) => void;
  onReload: () => void;
  /**
   * Server closeMonth requires caller-computed snapshot metrics with
   * sourceCounts.truncated === false. Return null when the month cannot
   * be honestly snapshotted (refund unknown / truncated / not loaded).
   */
  closeSnapshot?: (periodMonth: string) => Record<string, unknown> | null;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = settings?.availability === "ready";
  const disabled = !ready || !canWrite || busy;
  const month = currentMonth();

  const submit = async (
    action: Exclude<SmartSettingsAction, "list">,
    data: Record<string, unknown>,
  ) => {
    setBusy(true);
    setMessage(null);
    const result = await postSmartSettingsAction({
      organizationId: ctx.organizationId,
      locationId: ctx.locationId,
      action,
      data,
      idempotencyKey: newIdempotencyKey(action),
    });
    setBusy(false);
    setMessage(result.message);
    if (result.ok) {
      if (result.payload && result.payload.availability === "ready") onPayload(result.payload);
      else onReload();
      ctx.refreshFinance();
    }
  };

  const form = (
    title: string,
    subtitle: string,
    onSubmit: (data: FormData) => Record<string, unknown> | null,
    action: Exclude<SmartSettingsAction, "list">,
    children: ReactNode,
    submitLabel = "儲存",
  ) => (
    <SmartCard title={title} subtitle={subtitle}>
      <form
        className="grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-2"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const data = onSubmit(new FormData(event.currentTarget));
          if (data) void submit(action, data);
          else setMessage("請填寫必填欄位，金額需為整數。");
        }}
      >
        {children}
        <div className="flex items-end">
          <SmartButton variant="primary" disabled={disabled}>
            {submitLabel}
          </SmartButton>
        </div>
      </form>
    </SmartCard>
  );

  const text = (data: FormData, key: string) => String(data.get(key) ?? "").trim();

  return (
    <div className="min-w-0 space-y-4">
      <SettingsUnavailableBanner settings={settings} />
      {ready && !canWrite ? (
        <SmartBanner level="info">
          你的角色只能查看財務設定（寫入限店主/店長，伺服器端把關）。
        </SmartBanner>
      ) : null}
      {message ? <SmartBanner level="info">{message}</SmartBanner> : null}

      {sections.includes("settings")
        ? form(
            "財務設定",
            "刷卡手續費率未設定時，畫面明講未扣減，不假裝已扣。",
            (data) => {
              const feePercent = text(data, "cardFeePercent");
              return {
                cardFeeBps: feePercent ? Math.round(Number(feePercent) * 100) : null,
                targetBasis: text(data, "targetBasis") || "NET_RECEIPTS",
                monthCloseLockDay: num(text(data, "monthCloseLockDay")),
                recurringAutoPost: data.get("recurringAutoPost") === "on",
              };
            },
            "saveSettings",
            <>
              <Field label="刷卡手續費率 %（空 = 未設定）">
                <input
                  name="cardFeePercent"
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
              <Field label="目標口徑">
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
              <Field label="次月幾號提醒封存（1–28，空 = 不提醒）">
                <input
                  name="monthCloseLockDay"
                  inputMode="numeric"
                  defaultValue={settings?.settings?.monthCloseLockDay ?? ""}
                  className={smartInputClass}
                  style={smartInputStyle}
                  disabled={disabled}
                />
              </Field>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="recurringAutoPost"
                  defaultChecked={settings?.settings?.recurringAutoPost ?? false}
                  disabled={disabled}
                />
                固定費用到期自動入帳（浮動金額永遠人工確認）
              </label>
            </>,
          )
        : null}

      {sections.includes("target")
        ? form(
            "月目標",
            "同門市同月同指標一筆，重送以自然鍵更新（rowVersion 樂觀鎖由伺服器檢查）。",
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
              <Field label="目標金額（NT$）/ 筆數">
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
            "分類預算實際數以系統分類對映計算；自訂子分類實際數需第二期 expenses.category_id。",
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
              <Field label="預算金額（NT$）">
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
            "到期只提醒、人工確認入帳；浮動金額（水電）產生時必須確認實際金額。",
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
              <Field label="廠商/供應商">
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
              <Field label="金額（NT$）">
                <input name="amount" inputMode="numeric" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="頻率">
                <select name="frequency" className={smartInputClass} style={smartInputStyle} disabled={disabled}>
                  <option value="MONTHLY">每月</option>
                  <option value="QUARTERLY">每季</option>
                  <option value="YEARLY">每年</option>
                </select>
              </Field>
              <Field label="每月幾號（無此日自動月底）">
                <input name="dayOfMonth" inputMode="numeric" defaultValue={1} className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="開始月份">
                <input type="month" name="startPeriodMonth" required defaultValue={month.slice(0, 7)} className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="結束月份（空 = 不結束）">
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
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" name="amountIsEstimate" disabled={disabled} />
                金額浮動（產生時人工確認）
              </label>
            </>,
          )
        : null}

      {sections.includes("cost")
        ? form(
            "成本版本",
            "毛利以交易日當時有效版本回推；未覆蓋項目會讓毛利顯示資料不足，不用 0 成本假裝。",
            (data) => {
              const unitCost = num(text(data, "unitCost"));
              if (!text(data, "nameSnapshot") || unitCost === null) return null;
              return {
                subjectType: text(data, "subjectType") || "SERVICE",
                subjectId: null,
                subjectAppId: text(data, "subjectAppId") || text(data, "nameSnapshot"),
                nameSnapshot: text(data, "nameSnapshot"),
                unitCostMinor: unitCost,
                consumablesMinor: num(text(data, "consumables")) ?? 0,
                effectiveFrom: text(data, "effectiveFrom"),
                effectiveTo: null,
              };
            },
            "saveCost",
            <>
              <Field label="類型">
                <select name="subjectType" className={smartInputClass} style={smartInputStyle} disabled={disabled}>
                  <option value="SERVICE">課程/療程</option>
                  <option value="PRODUCT">產品</option>
                  <option value="PACKAGE">套票</option>
                  <option value="CUSTOM">其他</option>
                </select>
              </Field>
              <Field label="項目名稱（需與交易品名一致）">
                <input name="nameSnapshot" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="項目代碼（空 = 用項目名稱；伺服器要求代碼或 id）">
                <input name="subjectAppId" className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="單位直接成本（NT$）">
                <input name="unitCost" inputMode="numeric" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="耗材成本（NT$）">
                <input name="consumables" inputMode="numeric" defaultValue={0} className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="生效日">
                <input type="date" name="effectiveFrom" required defaultValue={taipeiYmdFromInstant(new Date())} className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
            </>,
          )
        : null}

      {sections.includes("category")
        ? form(
            "支出分類設定",
            "自訂分類對映系統分類。目前分類表沒有固定/變動/直接成本性質欄位，該標籤顯示資料不足，不以分類名稱猜測。",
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
              <Field label="代碼（英文大寫）">
                <input name="code" required placeholder="RENT_SHOP" className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="顯示名稱">
                <input name="name" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <Field label="對映系統分類">
                <select name="systemCode" className={smartInputClass} style={smartInputStyle} disabled={disabled}>
                  <option value="">未對映（寫入支出用其他）</option>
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
        <SmartCard
          title="月封存 / 年度封存"
          subtitle="封存產生 append-only 快照；重開需填原因，再封存產生新修訂版，舊快照保留。資料截斷時伺服器應拒絕封存。"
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
                  setMessage(
                    "此月快照資料不足（退款未知、資料截斷或不在已載入期間），不可封存，避免封存不完整數字。",
                  );
                  return;
                }
                void submit("closeMonth", { periodMonth, ...snapshot });
              }}
            >
              <Field label="封存月份">
                <input type="month" name="periodMonth" required className={smartInputClass} style={smartInputStyle} disabled={disabled} />
              </Field>
              <SmartButton variant="primary" disabled={disabled}>
                封存此月
              </SmartButton>
            </form>
            <form
              className="min-w-0 space-y-3"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                const reason = String(data.get("reason") ?? "").trim();
                if (!reason) {
                  setMessage("重開封存必須填原因。");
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
              <SmartButton disabled={disabled}>重開封存</SmartButton>
            </form>
          </div>
          <div className="mt-4 min-w-0">
            <SmartTable
              headers={["月份", "狀態", "修訂", "淨實收（快照）", "支出（快照）", "封存時間"]}
              isEmpty={!settings || (settings.closes.length === 0 && settings.snapshots.length === 0)}
              emptyText={ready ? "尚無封存紀錄" : "財務設定不可用，封存紀錄資料不足"}
            >
              {(settings?.snapshots ?? []).map((row, index) => (
                <tr key={`${row.periodMonth}-${row.revision}-${index}`} className="border-t" style={{ borderColor: SMART.border }}>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.periodMonth.slice(0, 7)}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {settings?.closes.find((c) => c.periodMonth === row.periodMonth)?.status === "CLOSED"
                      ? "已封存"
                      : "已重開/歷史快照"}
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
        </SmartCard>
      ) : null}
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { formatTwd } from "@/lib/commerce/money";
import type { CheckoutDraft } from "@/lib/commerce/domain";
import type { TrialPriceStatus } from "@/lib/trial-price/shared";
import { cn } from "@/lib/utils";

interface TrialPriceSelectorProps {
  draftId: string;
  /** 草稿版本；換課程／改價後重新查狀態 */
  revision: string;
  expectedUpdatedAt: string;
  /** 已用票券／套票等其他優惠時的原因（擋選體驗價） */
  blockedReason: string;
  disabled: boolean;
  onStatusChange: (status: TrialPriceStatus | null) => void;
  onApplied: (draft: CheckoutDraft, status: TrialPriceStatus) => void;
  onError: (message: string) => void;
}

/**
 * 員工結帳選體驗價／原價。選體驗價由 server 改單價並清付款與折扣，
 * 金額自動變體驗價；不能選時灰掉並寫白話原因。
 */
export function TrialPriceSelector({
  draftId,
  revision,
  expectedUpdatedAt,
  blockedReason,
  disabled,
  onStatusChange,
  onApplied,
  onError,
}: TrialPriceSelectorProps) {
  const [status, setStatus] = useState<TrialPriceStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/staff/trial-price", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "status", draftId }),
    })
      .then(async (response) => {
        const data = (await response.json().catch(() => null)) as {
          status?: TrialPriceStatus;
          message?: string;
        } | null;
        if (cancelled) return;
        if (!response.ok || !data?.status) {
          setStatus(null);
          onStatusChange(null);
          setLoadError(data?.message || "體驗價狀態讀取失敗");
          return;
        }
        setStatus(data.status);
        onStatusChange(data.status);
        setLoadError("");
      })
      .catch(() => {
        if (!cancelled) {
          setStatus(null);
          onStatusChange(null);
          setLoadError("體驗價狀態讀取失敗");
        }
      });
    return () => {
      cancelled = true;
    };
    // onStatusChange 由父層以穩定 setState 包裝傳入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId, revision]);

  async function apply(mode: "trial" | "original") {
    if (busy || disabled) return;
    setBusy(true);
    try {
      const response = await fetch("/api/staff/trial-price", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply",
          draftId,
          expectedUpdatedAt,
          mode,
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        bundle?: { draft: CheckoutDraft };
        status?: TrialPriceStatus;
        message?: string;
      } | null;
      if (!response.ok || !data?.bundle?.draft || !data.status) {
        throw new Error(data?.message || "價格未更新，請重新整理後再試，先不要收款");
      }
      setStatus(data.status);
      onStatusChange(data.status);
      onApplied(data.bundle.draft, data.status);
      onError("");
    } catch (err) {
      onError(err instanceof Error ? err.message : "價格未更新，請重新整理後再試，先不要收款");
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="rounded-xl border border-border px-3 py-2.5" data-trial-price-selector>
        <p className="text-[12px] font-medium text-secondary-text">體驗價</p>
        <p className="mt-1 text-[12px] text-secondary-text">
          {loadError}，目前只能原價結帳。
        </p>
      </div>
    );
  }
  if (!status) {
    return (
      <div className="rounded-xl border border-border px-3 py-2.5" data-trial-price-selector>
        <p className="text-[12px] font-medium text-secondary-text">體驗價</p>
        <p className="mt-1 text-[12px] text-secondary-text">載入體驗次數…</p>
      </div>
    );
  }

  const trialDisabled =
    disabled || busy || status.applied || !status.eligible || Boolean(blockedReason);
  const packageLabel =
    status.isTrialPackage && status.componentNames.length > 0
      ? `包含 ${status.componentNames.join("＋")}`
      : "";
  const trialReason = status.applied
    ? status.isTrialPackage
      ? `已選體驗套餐體驗價${packageLabel ? `（${packageLabel}）` : ""}，完成結帳只扣 1 次，包含課程單堂同時標已體驗。`
      : "已選體驗價，完成結帳會扣 1 次。"
    : blockedReason || status.reason;

  return (
    <div className="rounded-xl border border-border px-3 py-2.5" data-trial-price-selector>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[12px] font-medium text-secondary-text">
          {status.isTrialPackage ? "體驗套餐 · 體驗價" : "體驗價"}
          {packageLabel ? `（${packageLabel}）` : ""}
        </p>
        <p className="text-[12px] text-secondary-text">
          {status.totalLimit > 0
            ? `體驗次數剩 ${status.remaining} 次（共 ${status.totalLimit} 次，已用 ${status.used} 次）`
            : "體驗總次數尚未設定"}
        </p>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button
          type="button"
          data-trial-price-original
          aria-pressed={!status.applied}
          disabled={disabled || busy || !status.applied}
          onClick={() => void apply("original")}
          className={cn(
            "min-h-11 min-w-0 rounded-xl border px-3 py-2 text-left text-[13px] disabled:opacity-60",
            !status.applied
              ? "border-[#7a1f2b] bg-[#7a1f2b]/5 font-semibold text-[#7a1f2b]"
              : "border-border text-text",
          )}
        >
          原價
          <span className="block text-[12px] font-normal tabular-nums text-secondary-text">
            {status.originalPriceMinor != null
              ? formatTwd(status.originalPriceMinor)
              : "未設定"}
          </span>
        </button>
        <button
          type="button"
          data-trial-price-trial
          aria-pressed={status.applied}
          disabled={trialDisabled}
          onClick={() => void apply("trial")}
          className={cn(
            "min-h-11 min-w-0 rounded-xl border px-3 py-2 text-left text-[13px] disabled:cursor-not-allowed disabled:opacity-50",
            status.applied
              ? "border-[#7a1f2b] bg-[#7a1f2b]/5 font-semibold text-[#7a1f2b]"
              : "border-border text-text",
          )}
        >
          {busy ? "更新中…" : "體驗價"}
          <span className="block text-[12px] font-normal tabular-nums text-secondary-text">
            {status.enabled && status.trialPriceMinor != null
              ? formatTwd(status.trialPriceMinor)
              : "未開啟"}
          </span>
        </button>
      </div>
      {trialReason ? (
        <p className="mt-2 text-[12px] leading-5 text-secondary-text">{trialReason}</p>
      ) : (
        <p className="mt-2 text-[12px] leading-5 text-secondary-text">
          {status.isTrialPackage
            ? "選體驗價後金額自動變套餐體驗價，只扣 1 次額度，包含課程單堂同時標已體驗；付款與折扣會清空，請重新選付款方式。體驗價不能與票券、折扣、套票同時使用。"
            : "選體驗價後金額自動變體驗價，付款與折扣會清空，請重新選付款方式。體驗價不能與票券、折扣、套票同時使用。"}
        </p>
      )}
    </div>
  );
}

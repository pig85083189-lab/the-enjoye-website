"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";

/**
 * 全店共用體驗總次數：每位客人可體驗的總堂數（任意主課程合計）。
 * 入口在服務項目頁上方，OWNER / MANAGER 儲存，結果顯示在按鈕旁。
 */
export function TrialPriceSettingsCard({ organizationId }: { organizationId: string }) {
  const [value, setValue] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void fetch(
      `/api/staff/trial-price?organizationId=${encodeURIComponent(organizationId)}`,
      { credentials: "same-origin", cache: "no-store" },
    )
      .then(async (response) => {
        const data = (await response.json().catch(() => null)) as {
          totalLimit?: number;
          message?: string;
        } | null;
        if (cancelled) return;
        if (!response.ok || typeof data?.totalLimit !== "number") {
          setError(data?.message || "體驗總次數讀取失敗，請重新整理後再試");
          return;
        }
        setValue(String(data.totalLimit));
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setError("體驗總次數讀取失敗，請重新整理後再試");
      });
    return () => {
      cancelled = true;
    };
  }, [organizationId]);

  async function save() {
    if (busy) return;
    if (!/^\d+$/.test(value.trim()) || Number(value) > 999) {
      setError("總次數請填 0 到 999 的整數");
      setMessage("");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/staff/trial-price", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_settings",
          organizationId,
          totalLimit: Number(value),
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        totalLimit?: number;
        message?: string;
      } | null;
      if (!response.ok || typeof data?.totalLimit !== "number") {
        throw new Error(data?.message || "儲存失敗，請稍後再試");
      }
      setValue(String(data.totalLimit));
      setLoaded(true);
      setMessage(`已儲存：每位客人共 ${data.totalLimit} 次`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "儲存失敗，請稍後再試");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      data-trial-price-settings
      className="mb-4 rounded-2xl border border-border bg-surface px-3.5 py-3"
    >
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-[14px] font-semibold text-text">體驗價總次數（全店共用）</p>
          <p className="mt-0.5 text-[12px] leading-5 text-secondary-text">
            每位客人可體驗的總堂數，任意主課程合計；同一堂課只能體驗一次，用完只能原價。填 0 表示尚未開放。
          </p>
        </div>
        <label className="flex items-center gap-2 text-[13px] text-text">
          共
          <input
            inputMode="numeric"
            data-trial-price-total-limit
            value={value}
            disabled={!loaded && !error}
            onChange={(event) => {
              setValue(event.target.value);
              setMessage("");
              setError("");
            }}
            className="h-11 w-20 rounded-xl border border-border bg-surface px-3 text-center text-[15px] tabular-nums outline-none ring-primary/30 focus-visible:ring-2 disabled:opacity-50"
            aria-label="體驗價總次數"
            placeholder="4"
          />
          次
        </label>
        <Button
          type="button"
          data-trial-price-settings-save
          className="h-11 min-h-11 rounded-2xl px-5"
          disabled={busy || (!loaded && !error)}
          onClick={() => void save()}
        >
          {busy ? "儲存中…" : "儲存"}
        </Button>
        {message ? (
          <p role="status" className="text-[13px] font-medium text-[#5C7F66]">
            {message}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-[#9c4a2f]">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}

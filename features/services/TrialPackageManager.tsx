"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { formatTwd } from "@/lib/commerce/money";
import { emitServiceRemoteWriteRefresh } from "@/lib/services/service-write-refresh";
import type { TrialPackageSummary } from "@/lib/trial-price/shared";
import type { Service } from "@/types";
import { cn } from "@/lib/utils";

const fieldClass =
  "h-11 min-h-11 w-full min-w-0 rounded-xl border border-border bg-surface px-3 text-[14px] text-text outline-none ring-primary/30 focus-visible:ring-2";
const labelClass = "mb-1.5 block text-sm font-medium text-text";

interface PackageDraft {
  serviceId?: string;
  name: string;
  componentA: string;
  componentB: string;
  durationInput: string;
  priceInput: string;
  trialPriceEnabled: boolean;
  trialPriceInput: string;
  isActive: boolean;
}

function emptyDraft(): PackageDraft {
  return {
    name: "",
    componentA: "",
    componentB: "",
    durationInput: "",
    priceInput: "",
    trialPriceEnabled: true,
    trialPriceInput: "",
    isActive: true,
  };
}

function draftFromPackage(pkg: TrialPackageSummary): PackageDraft {
  return {
    serviceId: pkg.serviceId,
    name: pkg.name,
    componentA: pkg.components[0]?.serviceId ?? "",
    componentB: pkg.components[1]?.serviceId ?? "",
    durationInput: String(pkg.durationMinutes),
    priceInput: pkg.priceMinor != null ? String(pkg.priceMinor) : "",
    trialPriceEnabled: pkg.trialPriceEnabled,
    trialPriceInput:
      pkg.trialPriceMinor != null ? String(pkg.trialPriceMinor) : "",
    isActive: pkg.isActive,
  };
}

/**
 * 服務項目→體驗套餐分頁：兩堂主課程 A+B 一起體驗，只扣 1 次額度，
 * A、B 單堂同時標已體驗。儲存經 server route（service_role）寫
 * services.is_trial_package + trial_package_components，失敗不留半套。
 */
export function TrialPackageManager({
  organizationId,
  candidates,
}: {
  organizationId: string;
  /** 主要課程（非套餐）；選 A、B 時只列啟用中的 */
  candidates: Service[];
}) {
  const [packages, setPackages] = useState<TrialPackageSummary[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<PackageDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [autoSum, setAutoSum] = useState<{ duration: string; price: string }>({
    duration: "",
    price: "",
  });
  // 加購課程（booking_addons）：A、B 都可選，值用 addon:<id> 與主要課程區分
  const [addons, setAddons] = useState<Service[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/staff/booking-addons", {
          credentials: "same-origin",
          cache: "no-store",
        });
        const data = (await response.json().catch(() => null)) as {
          addons?: Array<{
            id?: string;
            name: string;
            price_twd: number;
            duration_minutes: number;
            is_active: boolean;
          }>;
        } | null;
        if (cancelled || !response.ok || !Array.isArray(data?.addons)) return;
        setAddons(
          data.addons
            .filter((addon) => addon.id && addon.is_active)
            .map((addon) => ({
              id: `addon:${addon.id}`,
              organizationId,
              name: `加購｜${addon.name}`,
              durationMinutes: addon.duration_minutes,
              category: "加購課程",
              serviceType: "GENERIC" as const,
              priceMinor: addon.price_twd,
              isActive: true,
            }))
            .sort((a, b) => a.name.localeCompare(b.name, "zh-Hant")),
        );
      } catch {
        // 加購讀不到時下拉只列主要課程，不擋套餐管理
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [organizationId]);

  const load = useCallback(async () => {
    try {
      const response = await fetch(
        `/api/staff/trial-packages?organizationId=${encodeURIComponent(organizationId)}`,
        { credentials: "same-origin", cache: "no-store" },
      );
      const data = (await response.json().catch(() => null)) as {
        packages?: TrialPackageSummary[];
        message?: string;
      } | null;
      if (!response.ok || !Array.isArray(data?.packages)) {
        throw new Error(data?.message || "體驗套餐讀取失敗，請重新整理後再試");
      }
      setPackages(data.packages);
      setLoadError("");
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "體驗套餐讀取失敗，請重新整理後再試",
      );
    }
  }, [organizationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeCandidates = useMemo(
    () =>
      candidates
        .filter((service) => service.isActive !== false && !service.isTrialPackage)
        .sort((a, b) => a.name.localeCompare(b.name, "zh-Hant")),
    [candidates],
  );
  const allCandidates = useMemo(
    () => [...activeCandidates, ...addons],
    [activeCandidates, addons],
  );

  function optionsFor(selectedId: string, editing?: TrialPackageSummary) {
    const options = [...allCandidates];
    if (selectedId && !options.some((service) => service.id === selectedId)) {
      const current = editing?.components.find(
        (component) => component.serviceId === selectedId,
      );
      const fallback = candidates.find((service) => service.id === selectedId);
      options.unshift({
        id: selectedId,
        organizationId,
        name: `${current?.name ?? fallback?.name ?? "原包含課程"}（已停售或不可選，請改選）`,
        durationMinutes: current?.durationMinutes ?? fallback?.durationMinutes ?? 0,
        category: "",
        serviceType: "GENERIC",
        priceMinor: current?.priceMinor ?? fallback?.priceMinor,
        isActive: false,
      });
    }
    return options;
  }

  const editingPackage = draft?.serviceId
    ? packages?.find((pkg) => pkg.serviceId === draft.serviceId)
    : undefined;

  function setField<K extends keyof PackageDraft>(key: K, value: PackageDraft[K]) {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setError("");
  }

  function pickComponent(which: "componentA" | "componentB", serviceId: string) {
    if (!draft) return;
    const next = { ...draft, [which]: serviceId };
    // 新增時：選好 A、B 自動帶總時間與原價合計（還沒手改過才帶），
    // 名稱留空時先帶「A＋B」，都可以再改。
    if (!next.serviceId) {
      const a = allCandidates.find((service) => service.id === next.componentA);
      const b = allCandidates.find((service) => service.id === next.componentB);
      if (a && b) {
        const duration = String(a.durationMinutes + b.durationMinutes);
        const price =
          typeof a.priceMinor === "number" && typeof b.priceMinor === "number"
            ? String(a.priceMinor + b.priceMinor)
            : "";
        if (!next.durationInput || next.durationInput === autoSum.duration) {
          next.durationInput = duration;
        }
        if (price && (!next.priceInput || next.priceInput === autoSum.price)) {
          next.priceInput = price;
        }
        if (!next.name.trim()) next.name = `${a.name.replace(/^加購｜/, "")}＋${b.name.replace(/^加購｜/, "")}`;
        setAutoSum({ duration, price });
      }
    }
    setDraft(next);
    setError("");
  }

  async function save() {
    if (!draft || busy) return;
    const name = draft.name.trim();
    const durationMinutes = /^\d+$/.test(draft.durationInput.trim())
      ? Number(draft.durationInput.trim())
      : NaN;
    const priceMinor = /^\d+$/.test(draft.priceInput.trim())
      ? Number(draft.priceInput.trim())
      : NaN;
    const trialPriceMinor = draft.trialPriceInput.trim()
      ? /^\d+$/.test(draft.trialPriceInput.trim())
        ? Number(draft.trialPriceInput.trim())
        : NaN
      : null;
    if (!name) return setError("請輸入套餐名稱");
    if (!draft.componentA || !draft.componentB) {
      return setError("請選包含課程 A 和 B（主要或加購課程）");
    }
    if (draft.componentA === draft.componentB) {
      return setError("包含課程 A 和 B 不能是同一堂，請改選");
    }
    if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
      return setError("總時間請填大於 0 的整數分鐘");
    }
    if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) {
      return setError("套餐原價請填非負整數（NT$）");
    }
    if (trialPriceMinor !== null && Number.isNaN(trialPriceMinor)) {
      return setError("體驗價請填非負整數（NT$）");
    }
    if (draft.trialPriceEnabled && trialPriceMinor === null) {
      return setError("已開啟體驗價，請填體驗價金額");
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/staff/trial-packages", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          serviceId: draft.serviceId,
          name,
          componentServiceIds: [draft.componentA, draft.componentB],
          durationMinutes,
          priceMinor,
          trialPriceEnabled: draft.trialPriceEnabled,
          trialPriceMinor,
          isActive: draft.isActive,
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        package?: TrialPackageSummary;
        message?: string;
      } | null;
      if (!response.ok || !data?.package) {
        throw new Error(data?.message || "體驗套餐儲存失敗，請稍後再試");
      }
      setDraft(null);
      setMessage(
        `已儲存體驗套餐「${data.package.name}」：包含 ${data.package.components
          .map((component) => component.name)
          .join("＋")}`,
      );
      emitServiceRemoteWriteRefresh({
        organizationId,
        serviceId: data.package.serviceId,
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "體驗套餐儲存失敗，請稍後再試");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-trial-package-manager className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-[13px] leading-5 text-secondary-text">
          兩堂課程（主要或加購）一起體驗一次，只扣 1 次全店額度；A、B 同時標已體驗，不能再用體驗價。
        </p>
        <Button
          type="button"
          data-trial-package-add
          className="h-11 min-h-11 shrink-0 rounded-full px-4 text-[13px]"
          onClick={() => {
            setDraft(emptyDraft());
            setAutoSum({ duration: "", price: "" });
            setError("");
            setMessage("");
          }}
        >
          <Plus className="h-4 w-4" aria-hidden />
          新增體驗套餐
        </Button>
      </div>

      {message ? (
        <p
          role="status"
          className="rounded-2xl border border-border bg-surface px-3.5 py-2.5 text-[13px] font-medium text-[#5C7F66]"
        >
          {message}
        </p>
      ) : null}
      {loadError ? (
        <p role="alert" className="text-[13px] font-medium text-[#9c4a2f]">
          {loadError}
        </p>
      ) : null}

      {packages === null && !loadError ? (
        <div className="space-y-3">
          {Array.from({ length: 2 }).map((_, index) => (
            <div
              key={index}
              className="h-[88px] animate-pulse rounded-2xl bg-primary-light/40"
            />
          ))}
        </div>
      ) : packages !== null && packages.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface px-4 py-6 text-center">
          <p className="text-[15px] font-medium text-text">尚未建立體驗套餐</p>
          <p className="mt-1 text-sm text-secondary-text">
            按「新增體驗套餐」，選兩堂課程 A、B（主要或加購），填名稱、總時間、原價與體驗價。
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {(packages ?? []).map((pkg) => {
            const componentsOk =
              pkg.components.length === 2 &&
              pkg.components.every(
                (component) => component.isActive && !component.isTrialPackage,
              );
            return (
              <div
                key={pkg.serviceId}
                data-trial-package-row
                className="rounded-2xl border border-border bg-surface px-3.5 py-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px] font-semibold text-text">
                      {pkg.name}
                    </p>
                    <p className="mt-0.5 text-[12px] leading-5 text-[#6E6666]">
                      {pkg.components.length > 0
                        ? `包含 ${pkg.components.map((c) => c.name).join("＋")}`
                        : "包含課程尚未設定"}
                      {` · ${pkg.durationMinutes} 分鐘`}
                    </p>
                    {!componentsOk ? (
                      <p className="mt-0.5 text-[12px] font-medium text-[#9c4a2f]">
                        包含課程設定不完整（需要兩堂啟用中的課程），請編輯修正；修正前結帳只能原價。
                      </p>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-[14px] font-semibold tabular-nums text-text">
                      {pkg.priceMinor != null ? formatTwd(pkg.priceMinor) : "未設定原價"}
                    </p>
                    {pkg.trialPriceEnabled && pkg.trialPriceMinor != null ? (
                      <p className="text-[11px] font-medium tabular-nums text-[#7a1f2b]">
                        體驗價 {formatTwd(pkg.trialPriceMinor)}
                      </p>
                    ) : (
                      <p className="text-[11px] text-secondary-text">體驗價未開啟</p>
                    )}
                  </div>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span
                    className={cn(
                      "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
                      pkg.isActive
                        ? "bg-[#E7F0EA] text-[#5C7F66]"
                        : "bg-[#F1EEEC] text-[#7A7272]",
                    )}
                  >
                    {pkg.isActive ? "販售中" : "已停售"}
                  </span>
                  <button
                    type="button"
                    data-trial-package-edit
                    className="min-h-11 rounded-full border border-primary px-4 text-[13px] font-medium text-primary"
                    onClick={() => {
                      setDraft(draftFromPackage(pkg));
                      setError("");
                      setMessage("");
                    }}
                  >
                    編輯套餐
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {draft ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center min-[720px]:items-center">
          <button
            type="button"
            className="absolute inset-0 bg-text/30"
            aria-label="關閉體驗套餐表單"
            disabled={busy}
            onClick={() => setDraft(null)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={draft.serviceId ? "編輯體驗套餐" : "新增體驗套餐"}
            data-trial-package-editor
            className="relative z-10 mb-[calc(3.5rem+env(safe-area-inset-bottom))] flex max-h-[min(92vh,calc(100dvh-3.5rem-env(safe-area-inset-bottom)))] w-full max-w-full flex-col overflow-hidden rounded-t-3xl border border-border bg-surface min-[720px]:mb-0 min-[720px]:max-h-[min(88vh,720px)] min-[720px]:max-w-[520px] min-[720px]:rounded-3xl"
          >
            <div className="flex shrink-0 items-center justify-between px-5 pb-2 pt-4">
              <h2 className="text-[16px] font-semibold text-text">
                {draft.serviceId ? "編輯體驗套餐" : "新增體驗套餐"}
              </h2>
              <button
                type="button"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-secondary-text hover:bg-primary-light/50 disabled:opacity-50"
                aria-label="關閉"
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-4">
              <label className={labelClass}>
                套餐名稱
                <input
                  data-trial-package-name
                  value={draft.name}
                  onChange={(event) => setField("name", event.target.value)}
                  className={cn(fieldClass, "mt-1.5")}
                  placeholder="例如 深層釋壓＋暖陽舒心"
                />
              </label>
              <label className={labelClass}>
                包含課程 A
                <select
                  data-trial-package-component-a
                  value={draft.componentA}
                  onChange={(event) => pickComponent("componentA", event.target.value)}
                  className={cn(fieldClass, "mt-1.5")}
                >
                  <option value="">請選第一堂課程…</option>
                  <optgroup label="主要課程">
                    {optionsFor(draft.componentA, editingPackage)
                      .filter((service) => !service.id.startsWith("addon:"))
                      .map((service) => (
                        <option key={service.id} value={service.id}>
                          {service.name} · {service.durationMinutes} 分鐘
                          {typeof service.priceMinor === "number"
                            ? ` · ${formatTwd(service.priceMinor)}`
                            : ""}
                        </option>
                      ))}
                  </optgroup>
                  <optgroup label="加購課程">
                    {optionsFor(draft.componentA, editingPackage)
                      .filter((service) => service.id.startsWith("addon:"))
                      .map((service) => (
                        <option key={service.id} value={service.id}>
                          {service.name} · {service.durationMinutes} 分鐘
                          {typeof service.priceMinor === "number"
                            ? ` · ${formatTwd(service.priceMinor)}`
                            : ""}
                        </option>
                      ))}
                  </optgroup>
                </select>
              </label>
              <label className={labelClass}>
                包含課程 B
                <select
                  data-trial-package-component-b
                  value={draft.componentB}
                  onChange={(event) => pickComponent("componentB", event.target.value)}
                  className={cn(fieldClass, "mt-1.5")}
                >
                  <option value="">請選第二堂課程…</option>
                  <optgroup label="主要課程">
                    {optionsFor(draft.componentB, editingPackage)
                      .filter((service) => !service.id.startsWith("addon:"))
                      .map((service) => (
                        <option key={service.id} value={service.id}>
                          {service.name} · {service.durationMinutes} 分鐘
                          {typeof service.priceMinor === "number"
                            ? ` · ${formatTwd(service.priceMinor)}`
                            : ""}
                        </option>
                      ))}
                  </optgroup>
                  <optgroup label="加購課程">
                    {optionsFor(draft.componentB, editingPackage)
                      .filter((service) => service.id.startsWith("addon:"))
                      .map((service) => (
                        <option key={service.id} value={service.id}>
                          {service.name} · {service.durationMinutes} 分鐘
                          {typeof service.priceMinor === "number"
                            ? ` · ${formatTwd(service.priceMinor)}`
                            : ""}
                        </option>
                      ))}
                  </optgroup>
                </select>
              </label>
              <label className={labelClass}>
                總時間
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    inputMode="numeric"
                    data-trial-package-duration
                    value={draft.durationInput}
                    onChange={(event) => setField("durationInput", event.target.value)}
                    className={fieldClass}
                    placeholder="例如 150"
                  />
                  <span className="shrink-0 text-[13px] text-secondary-text">分鐘</span>
                </div>
              </label>
              <label className={labelClass}>
                套餐原價
                <div className="mt-1.5 flex items-center gap-2">
                  <span className="shrink-0 text-[13px] text-secondary-text">NT$</span>
                  <input
                    inputMode="numeric"
                    data-trial-package-price
                    value={draft.priceInput}
                    onChange={(event) => setField("priceInput", event.target.value)}
                    className={fieldClass}
                    placeholder="例如 3600"
                  />
                </div>
              </label>
              <div className="rounded-2xl border border-border px-3.5 py-3">
                <label className="flex min-h-11 items-center justify-between gap-3">
                  <span className="text-sm font-medium text-text">開啟體驗價</span>
                  <input
                    type="checkbox"
                    data-trial-package-trial-enabled
                    checked={draft.trialPriceEnabled}
                    onChange={(event) =>
                      setField("trialPriceEnabled", event.target.checked)
                    }
                    className="h-5 w-5 shrink-0 accent-primary"
                  />
                </label>
                <label className={labelClass}>
                  體驗價金額
                  <div className="mt-1.5 flex items-center gap-2">
                    <span className="shrink-0 text-[13px] text-secondary-text">NT$</span>
                    <input
                      inputMode="numeric"
                      data-trial-package-trial-price
                      value={draft.trialPriceInput}
                      disabled={!draft.trialPriceEnabled}
                      onChange={(event) =>
                        setField("trialPriceInput", event.target.value)
                      }
                      className={cn(fieldClass, "disabled:opacity-50")}
                      placeholder="例如 1680"
                    />
                  </div>
                </label>
                <p className="text-[12px] leading-5 text-secondary-text">
                  客人體驗這個套餐只扣 1 次額度，A、B 單堂同時標已體驗，不能再用體驗價。
                </p>
              </div>
              <label className="flex min-h-11 items-center justify-between gap-3 rounded-2xl border border-border px-3.5">
                <span className="text-sm font-medium text-text">販售中</span>
                <input
                  type="checkbox"
                  data-trial-package-active
                  checked={draft.isActive}
                  onChange={(event) => setField("isActive", event.target.checked)}
                  className="h-5 w-5 shrink-0 accent-primary"
                />
              </label>
            </div>

            <div className="shrink-0 border-t border-border px-5 py-3">
              {error ? (
                <p role="alert" className="mb-2 text-[13px] font-medium text-[#9c4a2f]">
                  {error}
                </p>
              ) : null}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 min-h-11 flex-1 rounded-2xl"
                  disabled={busy}
                  onClick={() => setDraft(null)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  data-trial-package-save
                  className="h-11 min-h-11 flex-1 rounded-2xl"
                  disabled={busy}
                  onClick={() => void save()}
                >
                  {busy ? "儲存中…請勿關閉" : "儲存套餐"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

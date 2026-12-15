"use client";

/**
 * Cost settings: pick an existing 課程/療程、產品、加購 or 套票 from the
 * catalog dropdown (name + code filled automatically, aligned with how
 * checkout writes transaction items), or hand-type as a fallback.
 * Add-ons save as subjectType CUSTOM with subjectAppId "booking-addon:<id>"
 * because there is no ADDON subject type in saveCost / cost matching.
 * Below the form: the already-configured cost versions from settings.costs.
 */
import { useMemo, useRef, useState, type FormEvent } from "react";
import { formatTwd } from "@/lib/commerce/money";
import {
  BOOKING_ADDON_REFERENCE_PREFIX,
  COST_CATALOG_KIND_LABEL,
  costSubjectTypeForKind,
  costVersionKindLabel,
  filterCostCatalogItems,
  type CostCatalogKind,
  type CostCatalogPayload,
} from "@/lib/finance/cost-catalog";
import { taipeiYmdFromInstant } from "@/lib/finance/period";
import type { SmartSettingsPayload } from "@/lib/finance/smart-metrics";
import { fetchCostCatalog } from "./smart-client";
import {
  Field,
  SMART,
  SmartBanner,
  SmartButton,
  smartInputClass,
  smartInputStyle,
} from "./shared";

type CostKindChoice = CostCatalogKind | "CUSTOM";

const KIND_OPTIONS: Array<{ id: CostKindChoice; label: string }> = [
  { id: "SERVICE", label: COST_CATALOG_KIND_LABEL.SERVICE },
  { id: "PRODUCT", label: COST_CATALOG_KIND_LABEL.PRODUCT },
  { id: "ADDON", label: COST_CATALOG_KIND_LABEL.ADDON },
  { id: "PACKAGE", label: COST_CATALOG_KIND_LABEL.PACKAGE },
  { id: "CUSTOM", label: "其他（手動）" },
];

function num(value: string): number | null {
  const parsed = Number(value.replace(/,/g, ""));
  return value.trim() && Number.isFinite(parsed) ? Math.round(parsed) : null;
}

export function CostSettingsSection({
  organizationId,
  locationId,
  settings,
  disabled,
  onSubmitCost,
  onInvalid,
}: {
  organizationId: string;
  locationId: string;
  settings: SmartSettingsPayload | null;
  disabled: boolean;
  onSubmitCost: (data: Record<string, unknown>) => void;
  onInvalid: (message: string) => void;
}) {
  const ready = settings?.availability === "ready";
  const [kind, setKind] = useState<CostKindChoice>("SERVICE");
  const [manual, setManual] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualCode, setManualCode] = useState("");
  const [unitCost, setUnitCost] = useState("");
  const [consumables, setConsumables] = useState("0");
  const [unitsPerPackage, setUnitsPerPackage] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(() =>
    taipeiYmdFromInstant(new Date()),
  );
  const [catalog, setCatalog] = useState<CostCatalogPayload | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const catalogRequested = useRef(false);

  const loadCatalog = (force = false) => {
    if ((!force && catalogRequested.current) || !organizationId || !locationId) return;
    catalogRequested.current = true;
    setCatalogLoading(true);
    void fetchCostCatalog({ organizationId, locationId }).then((payload) => {
      setCatalog(payload);
      setCatalogLoading(false);
    });
  };

  const section = kind === "CUSTOM" ? null : (catalog?.sections[kind] ?? null);
  const sectionReady = section?.availability === "ready";
  const items = useMemo(
    () => (sectionReady && section ? section.items : []),
    [section, sectionReady],
  );
  const filtered = useMemo(
    () => filterCostCatalogItems(items, query),
    [items, query],
  );
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const useManual =
    kind === "CUSTOM" ||
    manual ||
    (section !== null && !sectionReady) ||
    (sectionReady && items.length === 0);

  const changeKind = (next: CostKindChoice) => {
    setKind(next);
    setManual(false);
    setQuery("");
    setSelectedId("");
    setUnitsPerPackage("");
  };

  const changeQuery = (next: string) => {
    setQuery(next);
    if (
      selectedId &&
      !filterCostCatalogItems(items, next).some((item) => item.id === selectedId)
    ) {
      setSelectedId("");
    }
  };

  const changeSelected = (id: string) => {
    setSelectedId(id);
    const item = items.find((row) => row.id === id);
    if (item?.unitsPerPackage) setUnitsPerPackage(String(item.unitsPerPackage));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const unit = num(unitCost);
    if (unit === null || unit < 0 || !effectiveFrom) {
      onInvalid("請填單位成本與生效日，金額需為整數。");
      return;
    }
    let subjectType: string;
    let subjectAppId: string;
    let nameSnapshot: string;
    if (useManual) {
      nameSnapshot = manualName.trim();
      if (!nameSnapshot) {
        onInvalid("請填項目名稱（要和交易品名一樣）。");
        return;
      }
      subjectType = kind === "CUSTOM" ? "CUSTOM" : costSubjectTypeForKind(kind);
      const code = manualCode.trim();
      subjectAppId =
        kind === "ADDON" && code && !code.startsWith(BOOKING_ADDON_REFERENCE_PREFIX)
          ? `${BOOKING_ADDON_REFERENCE_PREFIX}${code}`
          : code || nameSnapshot;
    } else {
      if (!selected) {
        onInvalid("請先從清單選一個項目，或改用手動輸入。");
        return;
      }
      subjectType = selected.subjectType;
      subjectAppId = selected.subjectAppId;
      nameSnapshot = selected.name;
    }
    const units = kind === "PACKAGE" ? num(unitsPerPackage) : null;
    if (kind === "PACKAGE" && (units === null || units < 1)) {
      onInvalid("套票成本要填一套幾堂。");
      return;
    }
    onSubmitCost({
      subjectType,
      subjectId: null,
      subjectAppId,
      nameSnapshot,
      unitCostMinor: unit,
      consumablesMinor: num(consumables) ?? 0,
      ...(kind === "PACKAGE" ? { unitsPerPackage: units } : {}),
      effectiveFrom,
      effectiveTo: null,
    });
  };

  const costs = useMemo(
    () =>
      [...(settings?.costs ?? [])].sort(
        (a, b) =>
          b.effectiveFrom.localeCompare(a.effectiveFrom) ||
          a.nameSnapshot.localeCompare(b.nameSnapshot),
      ),
    [settings],
  );

  return (
    <details
      className="group min-w-0 rounded-3xl border"
      style={{ background: SMART.card, borderColor: SMART.border }}
      onToggle={(event) => {
        if (event.currentTarget.open) loadCatalog();
      }}
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block break-words text-sm font-semibold">成本設定</span>
          <span
            className="mt-0.5 block break-words text-[12px]"
            style={{ color: SMART.muted }}
          >
            選現有課程/產品/加購，名稱代碼自動帶入
          </span>
        </span>
        <span aria-hidden className="shrink-0 text-sm" style={{ color: SMART.muted }}>
          ▾
        </span>
      </summary>
      <div className="min-w-0 space-y-4 px-4 pb-4">
        <form
          className="grid min-w-0 grid-cols-1 gap-3 min-[640px]:grid-cols-2"
          onSubmit={handleSubmit}
        >
          <Field label="類型">
            <select
              value={kind}
              onChange={(event) => changeKind(event.target.value as CostKindChoice)}
              className={smartInputClass}
              style={smartInputStyle}
              disabled={disabled}
            >
              {KIND_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>

          {kind !== "CUSTOM" && !useManual ? (
            <>
              <Field label="搜尋項目">
                <input
                  value={query}
                  onChange={(event) => changeQuery(event.target.value)}
                  placeholder="輸入名稱或代碼"
                  className={smartInputClass}
                  style={smartInputStyle}
                  disabled={disabled || catalogLoading}
                />
              </Field>
              <Field label={`選擇${COST_CATALOG_KIND_LABEL[kind]}`}>
                <select
                  value={selectedId}
                  onChange={(event) => changeSelected(event.target.value)}
                  className={smartInputClass}
                  style={smartInputStyle}
                  disabled={disabled || catalogLoading}
                >
                  <option value="">
                    {catalogLoading
                      ? "讀取現有項目中…"
                      : filtered.length === 0
                        ? "找不到符合的項目"
                        : "請選擇"}
                  </option>
                  {filtered.map((item) => (
                    <option key={`${item.kind}-${item.id}`} value={item.id}>
                      {item.name}
                      {item.priceMinor !== null ? `（${formatTwd(item.priceMinor)}）` : ""}
                      {item.isActive ? "" : "（停用）"}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="flex min-w-0 items-end">
                <SmartButton
                  disabled={disabled}
                  onClick={() => setManual(true)}
                >
                  找不到？手動輸入
                </SmartButton>
              </div>
              {section?.message ? (
                <div className="min-w-0 min-[640px]:col-span-2">
                  <SmartBanner level="warn">{section.message}</SmartBanner>
                </div>
              ) : null}
              {selected ? (
                <p
                  className="min-w-0 break-words text-sm min-[640px]:col-span-2"
                  style={{ color: SMART.muted }}
                >
                  已選：{selected.name}
                  {selected.code ? `（代碼 ${selected.code}）` : ""}
                  {selected.priceMinor !== null
                    ? `，售價 ${formatTwd(selected.priceMinor)}`
                    : ""}
                  。名稱與代碼會自動帶入，不用手打。
                </p>
              ) : null}
            </>
          ) : null}

          {kind !== "CUSTOM" && section !== null && !sectionReady && section.message ? (
            <div className="min-w-0 space-y-2 min-[640px]:col-span-2">
              <SmartBanner level="warn">{section.message}</SmartBanner>
              <SmartButton disabled={catalogLoading} onClick={() => loadCatalog(true)}>
                重新讀取清單
              </SmartButton>
            </div>
          ) : null}
          {kind !== "CUSTOM" && sectionReady && items.length === 0 ? (
            <div className="min-w-0 min-[640px]:col-span-2">
              <SmartBanner level="info">
                目前沒有現有{COST_CATALOG_KIND_LABEL[kind]}，可先手動輸入。
              </SmartBanner>
            </div>
          ) : null}
          {kind !== "CUSTOM" && catalogLoading && !section ? (
            <p className="min-w-0 text-sm min-[640px]:col-span-2" style={{ color: SMART.muted }}>
              讀取現有項目中…
            </p>
          ) : null}

          {useManual ? (
            <>
              <Field label="項目名稱（和交易品名一樣）">
                <input
                  value={manualName}
                  onChange={(event) => setManualName(event.target.value)}
                  required
                  className={smartInputClass}
                  style={smartInputStyle}
                  disabled={disabled}
                />
              </Field>
              <Field label="項目代碼（可空）">
                <input
                  value={manualCode}
                  onChange={(event) => setManualCode(event.target.value)}
                  className={smartInputClass}
                  style={smartInputStyle}
                  disabled={disabled}
                />
              </Field>
              {kind !== "CUSTOM" && sectionReady && items.length > 0 ? (
                <div className="flex min-w-0 items-end">
                  <SmartButton disabled={disabled} onClick={() => setManual(false)}>
                    改回清單選擇
                  </SmartButton>
                </div>
              ) : null}
            </>
          ) : null}

          {kind === "PACKAGE" ? (
            <Field label="一套幾堂">
              <input
                value={unitsPerPackage}
                onChange={(event) => setUnitsPerPackage(event.target.value)}
                inputMode="numeric"
                required
                className={smartInputClass}
                style={smartInputStyle}
                disabled={disabled}
              />
            </Field>
          ) : null}
          <Field label="單位成本">
            <input
              value={unitCost}
              onChange={(event) => setUnitCost(event.target.value)}
              inputMode="numeric"
              required
              className={smartInputClass}
              style={smartInputStyle}
              disabled={disabled}
            />
          </Field>
          <Field label="耗材成本">
            <input
              value={consumables}
              onChange={(event) => setConsumables(event.target.value)}
              inputMode="numeric"
              className={smartInputClass}
              style={smartInputStyle}
              disabled={disabled}
            />
          </Field>
          <Field label="生效日">
            <input
              type="date"
              value={effectiveFrom}
              onChange={(event) => setEffectiveFrom(event.target.value)}
              required
              className={smartInputClass}
              style={smartInputStyle}
              disabled={disabled}
            />
          </Field>
          <div className="flex min-w-0 items-end">
            <button
              type="submit"
              disabled={disabled}
              className="smart-no-print min-h-11 shrink-0 rounded-full border px-4 text-sm font-medium disabled:opacity-50"
              style={{
                background: SMART.primary,
                borderColor: SMART.primary,
                color: "#FFFDF9",
              }}
            >
              儲存成本
            </button>
          </div>
        </form>

        <div className="min-w-0">
          <p className="mb-2 text-sm font-semibold">已設定成本</p>
          {settings === null ? (
            <p className="break-words text-sm" style={{ color: SMART.muted }}>
              成本清單載入中…
            </p>
          ) : !ready ? (
            <SmartBanner level="warn">
              目前無法讀取已設定成本（不是沒有設定）。
              {settings.message ? ` ${settings.message}` : ""}
            </SmartBanner>
          ) : costs.length === 0 ? (
            <p className="break-words text-sm" style={{ color: SMART.muted }}>
              還沒有設定成本。選上面的項目、填單位成本後儲存，這裡就會出現。
            </p>
          ) : (
            <ul className="min-w-0 divide-y" style={{ borderColor: SMART.border }}>
              {costs.map((cost, index) => (
                <li
                  key={cost.id ?? `${cost.subjectType}-${cost.subjectAppId ?? cost.nameSnapshot}-${cost.effectiveFrom}-${index}`}
                  className="min-w-0 py-2 text-sm"
                >
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span
                      className="shrink-0 rounded-full px-2 py-0.5 text-[12px]"
                      style={{ background: SMART.soft, color: SMART.primary }}
                    >
                      {costVersionKindLabel(cost)}
                    </span>
                    <span className="min-w-0 break-words font-medium">
                      {cost.nameSnapshot}
                    </span>
                    <span className="tabular-nums">
                      單位 {formatTwd(cost.unitCostMinor)}
                    </span>
                    <span className="tabular-nums" style={{ color: SMART.muted }}>
                      耗材 {formatTwd(cost.consumablesMinor)}
                    </span>
                    <span className="tabular-nums" style={{ color: SMART.muted }}>
                      {cost.effectiveFrom}
                      {cost.effectiveTo ? `～${cost.effectiveTo}` : " 起"}
                    </span>
                  </div>
                  {cost.subjectAppId ? (
                    <p
                      className="mt-0.5 min-w-0 break-all text-[12px]"
                      style={{ color: SMART.muted }}
                    >
                      代碼 {cost.subjectAppId}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </details>
  );
}

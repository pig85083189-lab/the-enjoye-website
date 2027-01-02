"use client";

import {
  useMemo,
  useState,
  useEffect,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { ChevronRight, PackageSearch, Plus, Search } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ProductFormModal, productFormFromRow, type ProductFormState } from "@/features/products/ProductFormModal";
import { ProductSalesPanel } from "@/features/products/ProductSalesPanel";
import { canCheckout } from "@/lib/staff-auth/operational-capabilities";
import { ProductQuickView } from "@/features/products/ProductQuickView";
import { formatTwd } from "@/lib/commerce/money";
import { loadFormalProducts, writeFormalProduct } from "@/lib/products/formal-product-client";
import {
  PRODUCT_FILTER_OPTIONS,
  PRODUCTS_WORKSPACE_GAP_PX,
  buildProductWorkspaceRows,
  countProductSummary,
  filterProductRows,
  isProductRowKeyboardActivation,
  isValidActualCount,
  mapProductMovementViews,
  resolveSelectedProductRow,
  shouldRenderProductQuickView,
  shouldResetProductSelection,
  type ProductListFilter,
  type ProductWorkspaceRow,
} from "@/lib/products/products-workspace-derived";
import { listProducts } from "@/lib/products/store";
import { shopListingWarnings } from "@/lib/shop/shop-listing";
import { shopVariantSummaryLabel } from "@/lib/products/shop-variants";
import type { FulfillmentType, Product } from "@/lib/products/domain";
import type { InventoryMovement } from "@/lib/inventory/domain";
import { useOrganization } from "@/lib/tenant/OrganizationContext";
import { PLATFORM_NAME } from "@/lib/tenant/constants";
import { useIsClient } from "@/lib/repositories/use-crm-store";
import { cn } from "@/lib/utils";

const EMPTY_PRODUCTS: Product[] = [];
const EMPTY_MOVEMENTS: InventoryMovement[] = [];

const STOCK_PILL: Record<ProductWorkspaceRow["status"]["stockKind"], string> = {
  in_stock: "bg-[#F3EEEA] text-[#7A7272]",
  low: "bg-[#F8F1E8] text-[#C4A06A]",
  sold_out: "bg-[#F6EEEE] text-[#C49A9A]",
};

const STOCK_NUMBER: Record<ProductWorkspaceRow["status"]["stockKind"], string> = {
  in_stock: "text-text",
  low: "text-[#C4A06A]",
  sold_out: "text-[#C49A9A]",
};

function ListSkeleton() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 4 }).map((_, index) => (
        <div key={index} className="h-[80px] animate-pulse rounded-2xl bg-primary-light/40" />
      ))}
    </div>
  );
}

function selectFromPointer(event: SyntheticEvent<HTMLElement>) {
  event.preventDefault();
}

export function ProductsPageClient({ historyOnly = false, checkoutOnly = false }: { historyOnly?: boolean; checkoutOnly?: boolean } = {}) {
  const { organization, currentLocation, locations, membership } = useOrganization();
  const isClient = useIsClient();
  const locationId = currentLocation?.id ?? locations[0]?.id ?? "";
  const catalogManager = membership?.role === "OWNER" || membership?.role === "MANAGER";

  const [catalog, setCatalog] = useState<(Awaited<ReturnType<typeof loadFormalProducts>> & { organizationId: string }) | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [reload, setReload] = useState(0);
  const [stockRequest, setStockRequest] = useState<{ signature: string; key: string } | null>(null);
  useEffect(() => {
    let current = true;
    loadFormalProducts(organization.id).then(data => {
      if (current) {
        setCatalog({...data, organizationId: organization.id});
        setCatalogError("");
      }
    }).catch(error => {
      if (current) setCatalogError(error instanceof Error ? error.message : "正式商品讀取失敗");
    });
    return () => { current = false; };
  }, [organization.id, reload]);

  const [filters, setFilters] = useState<{
    status: ProductListFilter;
    query: string;
  }>({
    status: "all",
    query: "",
  });
  const statusFilter = filters.status;
  const query = filters.query;
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [queueIds, setQueueIds] = useState<string[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [queueSavedCount, setQueueSavedCount] = useState(0);
  const [draftCache, setDraftCache] = useState<Record<string, ProductFormState>>({});
  const [queueRowSnapshots, setQueueRowSnapshots] = useState<Record<string, ProductWorkspaceRow>>({});
  const [batchMessage, setBatchMessage] = useState("");
  const [batchMessageOk, setBatchMessageOk] = useState(true);
  // One-shot bulk apply （一次套用到已勾選）: only fields whose
  // "套用這個欄位" box is ticked are overwritten on checked products.
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkStep, setBulkStep] = useState<"edit" | "confirm" | "result">("edit");
  const [bulkApply, setBulkApply] = useState({
    category: false,
    shopVisible: false,
    shopBadge: false,
    isActive: false,
    fulfillmentType: false,
  });
  const [bulkValues, setBulkValues] = useState<{
    category: string;
    shopVisible: boolean;
    shopBadge: string;
    isActive: boolean;
    fulfillmentType: FulfillmentType;
  }>({
    category: "",
    shopVisible: true,
    shopBadge: "",
    isActive: true,
    fulfillmentType: "virtual",
  });
  const [bulkError, setBulkError] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ done: 0, total: 0 });
  const [bulkResult, setBulkResult] = useState<{
    successCount: number;
    failures: { name: string; reason: string }[];
  } | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [inventoryBusy, setInventoryBusy] = useState(false);
  const [inventoryError, setInventoryError] = useState("");
  // One-click shop listing （一鍵上架/下架） per product row.
  const [categoryOptions, setCategoryOptions] = useState<string[]>([]);
  const [shopDraft, setShopDraft] = useState<Record<string, string>>({});
  const [shopBusy, setShopBusy] = useState<string | null>(null);
  const [shopMsg, setShopMsg] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  useEffect(() => {
    if (!catalogManager || !organization.id) return;
    let current = true;
    fetch(
      `/api/staff/shop/categories?organizationId=${encodeURIComponent(organization.id)}&locationId=${encodeURIComponent(locationId)}`,
      { cache: "no-store" },
    )
      .then(async (response) => {
        const data = (await response.json().catch(() => null)) as {
          categoryOptions?: string[];
        } | null;
        if (current && response.ok && data?.categoryOptions) {
          setCategoryOptions(data.categoryOptions);
        }
      })
      .catch(() => {
        // Dropdown suggestions only; typing a category still works.
      });
    return () => {
      current = false;
    };
  }, [catalogManager, organization.id, locationId]);


  const locationHints = useMemo(
    () => locations.map((row) => ({ id: row.id, name: row.name })),
    [locations],
  );

  const currentCatalog = catalog?.organizationId === organization.id ? catalog : null;
  const canManageCatalog = Boolean(currentCatalog) && catalogManager;
  const canManageInventory = canManageCatalog;
  const products = currentCatalog?.products ?? EMPTY_PRODUCTS;
  const movements = currentCatalog?.movements ?? EMPTY_MOVEMENTS;
  const hasLocalProducts = isClient && listProducts(organization.id).length > 0;

  const rows = useMemo(
    () =>
      buildProductWorkspaceRows({
        products,
        movements,
        locationId,
        locations: locationHints,
      }),
    [locationHints, locationId, movements, products],
  );

  const visible = useMemo(
    () => filterProductRows(rows, { status: statusFilter, query }),
    [query, rows, statusFilter],
  );

  // Current-location stock per product, from the inventory ledger (SUM of movements).
  const stockByProductId = useMemo(
    () => Object.fromEntries(rows.map(row => [row.productId, row.currentLocationStock])),
    [rows],
  );

  const summary = useMemo(() => countProductSummary(rows), [rows]);
  const shopCategoryOptions = useMemo(
    () => [
      ...new Set(
        [
          ...categoryOptions,
          ...rows.map((row) => row.category.trim()),
          "精油",
          "保養",
          "福袋",
          "沐浴",
          "新品",
        ].filter(Boolean),
      ),
    ],
    [categoryOptions, rows],
  );

  async function setShopVisible(row: ProductWorkspaceRow, visible: boolean) {
    if (!catalogManager || shopBusy) return;
    const category = (shopDraft[row.productId] ?? row.category).trim();
    if (visible && category.length > 20 && category !== row.category.trim()) {
      setShopMsg((prev) => ({
        ...prev,
        [row.productId]: { ok: false, text: "分類名稱請填 20 個字內，未上架" },
      }));
      return;
    }
    setShopBusy(row.productId);
    setShopMsg((prev) => {
      const next = { ...prev };
      delete next[row.productId];
      return next;
    });
    try {
      const response = await fetch("/api/staff/shop/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId: organization.id,
          action: "set-shop-visible",
          productId: row.productId,
          isShopVisible: visible,
          ...(visible ? { category } : {}),
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!response.ok) throw new Error(data?.error || "操作未完成，請稍後再試");
      const warnings = visible
        ? shopListingWarnings({
            imageUrl: row.imageUrl,
            priceMinor: row.priceMinor,
            category,
            tracksInventory: row.tracksInventory,
            stock: row.currentLocationStock,
            isActive: true,
          })
        : [];
      setShopMsg((prev) => ({
        ...prev,
        [row.productId]: {
          ok: true,
          text: visible
            ? warnings.length > 0
              ? `已上架到商城${category ? `「${category}」` : ""}；提醒：${warnings.join("、")}`
              : `已上架到商城${category ? `「${category}」` : ""}，會員站重新整理後顯示`
            : "已從商城下架（商品與分類保留）",
        },
      }));
      setReload((value) => value + 1);
    } catch (error) {
      setShopMsg((prev) => ({
        ...prev,
        [row.productId]: {
          ok: false,
          text: error instanceof Error ? error.message : "操作未完成，請稍後再試",
        },
      }));
    } finally {
      setShopBusy(null);
    }
  }

  const shopControlProps = {
    canManage: catalogManager,
    categoryOptions: shopCategoryOptions,
    draft: shopDraft,
    busyId: shopBusy,
    messages: shopMsg,
    onDraftChange: (productId: string, value: string) =>
      setShopDraft((prev) => ({ ...prev, [productId]: value })),
    onSetVisible: (row: ProductWorkspaceRow, visible: boolean) =>
      void setShopVisible(row, visible),
  };

  const selectedStillVisible = !shouldResetProductSelection({
    selectedProductId,
    visibleRows: visible,
  });
  const selectedRow = selectedStillVisible
    ? resolveSelectedProductRow(rows, selectedProductId)
    : null;
  const showQuickView = shouldRenderProductQuickView(selectedRow);

  const liveStock = selectedRow?.currentLocationStock ?? 0;

  const selectedMovements = useMemo(() => {
    if (!selectedProductId) return [];
    return mapProductMovementViews(movements, {
      productId: selectedProductId,
      locations: locationHints,
    });
  }, [locationHints, movements, selectedProductId]);

  function selectProduct(id: string) {
    setSelectedProductId(id);
    setInventoryError("");
  }

  function closeQuickView() {
    setSelectedProductId(null);
    setInventoryError("");
  }

  function applyFilters(next: { status?: ProductListFilter; query?: string }) {
    const merged = {
      status: next.status ?? filters.status,
      query: next.query ?? filters.query,
    };
    setFilters(merged);
    const nextVisible = filterProductRows(rows, merged);
    if (
      shouldResetProductSelection({
        selectedProductId,
        visibleRows: nextVisible,
      })
    ) {
      setSelectedProductId(null);
    }
  }

  function handleRowKeyDown(event: KeyboardEvent<HTMLElement>, id: string) {
    if (!isProductRowKeyboardActivation(event.key)) return;
    event.preventDefault();
    selectProduct(id);
  }

  function openCreate() {
    setFormMode("create");
    setFormOpen(true);
  }

  function openEdit() {
    if (!selectedRow || queueIds.length > 0) return;
    setFormMode("edit");
    setFormOpen(true);
  }

  const queueActive = queueIds.length > 0;
  const queueCurrentId = queueActive ? queueIds[queueIndex] : undefined;
  const queueCurrentRow = queueCurrentId
    ? rows.find((row) => row.productId === queueCurrentId) ?? queueRowSnapshots[queueCurrentId] ?? null
    : null;

  function toggleChecked(id: string, checked: boolean) {
    setCheckedIds((old) => checked ? Array.from(new Set([...old, id])) : old.filter((item) => item !== id));
  }

  function startQueue() {
    if (!canManageCatalog || queueActive) return;
    const queueRows = rows.filter((row) => checkedIds.includes(row.productId));
    if (!queueRows.length) return;
    setDraftCache((old) => {
      const next = { ...old };
      for (const row of queueRows) if (!next[row.productId]) next[row.productId] = productFormFromRow(row);
      return next;
    });
    setQueueRowSnapshots(Object.fromEntries(queueRows.map((row) => [row.productId, row])));
    setQueueIds(queueRows.map((row) => row.productId));
    setQueueIndex(0);
    setQueueSavedCount(0);
    setBatchMessage("");
    setSelectedProductId(queueRows[0]!.productId);
    setFormMode("edit");
    setFormOpen(true);
  }

  function finishQueue(saved: number) {
    setQueueIds([]);
    setQueueIndex(0);
    setCheckedIds([]);
    setDraftCache({});
    setQueueRowSnapshots({});
    setFormOpen(false);
    setBatchMessageOk(true);
    setBatchMessage(`依次編輯完成，已更新 ${saved} 項`);
  }

  function moveQueue(nextIndex: number, draft: ProductFormState) {
    const currentId = queueIds[queueIndex];
    if (currentId) setDraftCache((old) => ({ ...old, [currentId]: draft }));
    if (nextIndex >= queueIds.length) { finishQueue(queueSavedCount); return; }
    setQueueIndex(nextIndex);
    setSelectedProductId(queueIds[nextIndex]!);
    setFormOpen(true);
  }

  function endQueue(draft: ProductFormState) {
    const currentId = queueIds[queueIndex];
    if (currentId) setDraftCache((old) => ({ ...old, [currentId]: draft }));
    setQueueIds([]);
    setQueueIndex(0);
    setFormOpen(false);
    setBatchMessageOk(true);
    setBatchMessage(queueSavedCount ? `依次編輯結束，已更新 ${queueSavedCount} 項，勾選保留可再繼續` : "已結束依次編輯，勾選保留可再繼續");
  }

  function handleQueueSaved(productId: string) {
    const saved = queueSavedCount + 1;
    setQueueSavedCount(saved);
    setReload((value) => value + 1);
    void productId;
    if (queueIndex + 1 >= queueIds.length) finishQueue(saved);
    else {
      setQueueIndex(queueIndex + 1);
      setSelectedProductId(queueIds[queueIndex + 1]!);
      setFormOpen(true);
    }
  }

  const checkedRows = rows.filter((row) => checkedIds.includes(row.productId));

  function bulkSummaryLines(): string[] {
    const lines: string[] = [];
    if (bulkApply.category) lines.push(`分類 → 「${bulkValues.category.trim()}」`);
    if (bulkApply.shopVisible) {
      lines.push(bulkValues.shopVisible ? "商城 → 上架到會員商城" : "商城 → 從會員商城下架（商品與分類保留）");
    }
    if (bulkApply.shopBadge) {
      const badge = bulkValues.shopBadge.trim();
      lines.push(badge ? `商城標籤 → 「${badge}」` : "商城標籤 → 清空");
    }
    if (bulkApply.isActive) {
      lines.push(bulkValues.isActive ? "狀態 → 啟用" : "狀態 → 停用（停用後不可加入新結帳）");
    }
    if (bulkApply.fulfillmentType) {
      lines.push(bulkValues.fulfillmentType === "virtual"
        ? "商品類型 → 虛擬商品（免配送、免運費、只能銀行轉帳）"
        : "商品類型 → 實體商品（要配送、算運費）");
    }
    return lines;
  }

  // Shop-listing reminders for the values about to be applied (only when
  // bulk-listing onto the shop), using each row's own image/price/stock and
  // the category/active values that will actually be saved.
  const bulkShopWarnings = (() => {
    if (!bulkApply.shopVisible || !bulkValues.shopVisible) return null;
    const reasons = new Set<string>();
    let warnedCount = 0;
    for (const row of checkedRows) {
      const warnings = shopListingWarnings({
        imageUrl: row.imageUrl,
        priceMinor: row.priceMinor,
        category: bulkApply.category ? bulkValues.category.trim() : row.category,
        tracksInventory: row.tracksInventory,
        stock: row.currentLocationStock,
        isActive: bulkApply.isActive ? bulkValues.isActive : row.isActive,
      });
      if (warnings.length > 0) {
        warnedCount += 1;
        warnings.forEach((warning) => reasons.add(warning));
      }
    }
    return warnedCount > 0 ? { warnedCount, reasons: [...reasons] } : null;
  })();

  function openBulkApply() {
    if (!canManageCatalog || queueActive || checkedRows.length === 0 || bulkBusy) return;
    // Start every time with nothing ticked, so a previous run's field
    // choices can never silently overwrite products again.
    setBulkApply({ category: false, shopVisible: false, shopBadge: false, isActive: false, fulfillmentType: false });
    setBulkValues({ category: "", shopVisible: true, shopBadge: "", isActive: true, fulfillmentType: "virtual" });
    setBulkError("");
    setBulkResult(null);
    setBulkProgress({ done: 0, total: 0 });
    setBulkStep("edit");
    setBulkOpen(true);
  }

  function closeBulkApply() {
    if (bulkBusy) return;
    setBulkOpen(false);
  }

  function goBulkConfirm() {
    if (checkedRows.length === 0) {
      setBulkError("目前沒有已勾選的商品，請先勾選再套用");
      return;
    }
    if (!bulkApply.category && !bulkApply.shopVisible && !bulkApply.shopBadge && !bulkApply.isActive && !bulkApply.fulfillmentType) {
      setBulkError("請至少勾選一個「套用這個欄位」，沒勾的欄位不會被更改");
      return;
    }
    if (bulkApply.category) {
      const category = bulkValues.category.trim();
      if (!category) {
        setBulkError("已勾選套用分類，請填分類名稱（可選現有，或直接填新分類）");
        return;
      }
      if (category.length > 20) {
        setBulkError("分類名稱請填 20 個字內，未套用");
        return;
      }
    }
    setBulkError("");
    setBulkStep("confirm");
  }

  async function applyBulk() {
    if (!canManageCatalog || bulkBusy || bulkStep !== "confirm") return;
    // Snapshot the targets and values now: the list reloads after saving,
    // and that must not change what this run applies to.
    const targets = checkedRows;
    if (targets.length === 0) {
      setBulkError("目前沒有已勾選的商品，請先勾選再套用");
      setBulkStep("edit");
      return;
    }
    const organizationId = organization.id;
    const apply = { ...bulkApply };
    const values = { ...bulkValues, category: bulkValues.category.trim(), shopBadge: bulkValues.shopBadge.trim() };
    setBulkBusy(true);
    setBulkError("");
    setBulkProgress({ done: 0, total: targets.length });
    const successIds: string[] = [];
    const failures: { name: string; reason: string }[] = [];
    for (const row of targets) {
      try {
        // Same save path and payload shape as the single-item edit form:
        // start from the row's full current form values so name, price,
        // SKU, barcode, description, image, sort order, inventory tracking
        // and every unticked field keep their original value, then
        // overwrite only the ticked fields.
        const base = productFormFromRow(row);
        const shopSort = Number.parseInt(base.shopSort, 10);
        // 商品介紹 (description) rides along unchanged from the row;
        // 商品規格 is omitted on purpose — bulk apply never overwrites
        // variants, and the server keeps each product's own when absent.
        const { shopVariants: _preservedVariants, fulfillmentType: _ownFulfillmentType, ...baseWithoutVariants } = base;
        void _preservedVariants;
        void _ownFulfillmentType;
        await writeFormalProduct(organizationId, {
          action: "edit",
          productId: row.productId,
          product: {
            ...baseWithoutVariants,
            ...(apply.category ? { category: values.category } : {}),
            ...(apply.shopVisible ? { isShopVisible: values.shopVisible } : {}),
            ...(apply.shopBadge ? { shopBadge: values.shopBadge } : {}),
            ...(apply.isActive ? { isActive: values.isActive } : {}),
            ...(apply.fulfillmentType ? { fulfillmentType: values.fulfillmentType } : {}),
            priceMinor: row.priceMinor,
            shopSort: Number.isSafeInteger(shopSort) ? shopSort : 0,
          },
        });
        successIds.push(row.productId);
      } catch (error) {
        failures.push({
          name: row.name,
          reason: error instanceof Error ? error.message : "儲存失敗",
        });
      }
      setBulkProgress({ done: successIds.length + failures.length, total: targets.length });
    }
    // Keep failed items checked so they can be fixed and retried; clear
    // only the ones that actually saved.
    if (successIds.length > 0) {
      setCheckedIds((old) => old.filter((id) => !successIds.includes(id)));
      setReload((value) => value + 1);
    }
    setBulkResult({ successCount: successIds.length, failures });
    setBatchMessageOk(failures.length === 0);
    setBatchMessage(
      failures.length === 0
        ? `一次套用完成，已更新 ${successIds.length} 項`
        : `一次套用完成：成功 ${successIds.length} 項、失敗 ${failures.length} 項（失敗項目勾選保留，可修正後再試）`,
    );
    setBulkStep("result");
    setBulkBusy(false);
  }

  async function recordStock(action: "receive" | "stocktake", targetLocationId: string, quantity: number, reason: string) {
    if (!selectedRow || !canManageInventory || selectedRow.tracksInventory === false || inventoryBusy) return;
    setInventoryBusy(true);
    setInventoryError("");
    const operation = {
      action, productId: selectedRow.productId, locationId: targetLocationId || locationId, quantity, reason,
    };
    const signature = JSON.stringify(operation);
    const effectKey = stockRequest?.signature === signature ? stockRequest.key : crypto.randomUUID();
    setStockRequest({ signature, key: effectKey });
    try {
      await writeFormalProduct(organization.id, { ...operation, effectKey });
      setStockRequest(null);
      setReload(value => value + 1);
    } catch (error) {
      setInventoryError(error instanceof Error ? error.message : "庫存異動未完成");
    } finally {
      setInventoryBusy(false);
    }
  }

  function submitReceive(input: { locationId: string; quantity: number; note: string }) {
    return recordStock("receive", input.locationId, input.quantity, input.note.trim() || "商品進貨");
  }

  function submitAdjust(input: { locationId: string; actualCount: number; reason: string }) {
    if (!isValidActualCount(input.actualCount)) {
      setInventoryError("實際庫存須為非負整數");
      return;
    }
    return recordStock("stocktake", input.locationId, input.actualCount, input.reason);
  }

  const emptyAll = Boolean(currentCatalog) && rows.length === 0;
  const emptyFiltered = isClient && rows.length > 0 && visible.length === 0;
  const contextLabel = [organization.name, currentLocation?.name]
    .filter(Boolean)
    .join(" · ");

  if (historyOnly) {
    if (!canCheckout(membership)) return null;
    if (!currentCatalog) return <p role={catalogError ? "alert" : "status"}>{catalogError || "正在載入商品交易管理…"}</p>;
    return <ProductSalesPanel historyOnly
      key={organization.id + ":" + locationId} organizationId={organization.id} locationId={locationId}
      products={products} canRefund={catalogManager} onStockChanged={() => setReload(value => value + 1)} stockByProductId={stockByProductId}
    />;
  }

  if (checkoutOnly) {
    if (!canCheckout(membership)) return null;
    if (!currentCatalog) return <p role={catalogError ? "alert" : "status"}>{catalogError || "正在載入商品結帳…"}</p>;
    return (
      <div className="min-w-0">
        <header className="mb-3 flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-0.5">
            <p className="text-[11px] tracking-[0.18em] text-secondary-text">
              {PLATFORM_NAME}
            </p>
            <h1 className="text-xl font-semibold tracking-tight text-text sm:text-2xl">
              商品結帳
            </h1>
            <p className="text-sm text-secondary-text">
              查詢會員，選擇商品並完成結帳
            </p>
            {contextLabel ? (
              <p className="text-[12px] text-secondary-text/80">{contextLabel}</p>
            ) : null}
          </div>
        </header>
        <ProductSalesPanel defaultOpen
          key={organization.id + ":" + locationId} organizationId={organization.id} locationId={locationId}
          products={products} canRefund={catalogManager} onStockChanged={() => setReload(value => value + 1)} stockByProductId={stockByProductId}
        />
      </div>
    );
  }

  return (
    <div
      data-products-workspace
      data-has-quickview={showQuickView ? "true" : "false"}
      className="min-w-0"
    >
      <header className="mb-3 flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-0.5">
          <p className="text-[11px] tracking-[0.18em] text-secondary-text">
            {PLATFORM_NAME}
          </p>
          <h1 className="text-xl font-semibold tracking-tight text-text sm:text-2xl">
            商品
          </h1>
          <p className="text-sm text-secondary-text">
            管理商品目錄與目前分店庫存
          </p>
          {catalogManager ? (
            <p className="text-[12px] text-secondary-text">
              每列可直接選／填分類並一鍵上架到商城，分類會自動出現在會員站。
            </p>
          ) : null}
          {contextLabel ? (
            <p className="text-[12px] text-secondary-text/80">{contextLabel}</p>
          ) : null}
        </div>
        {canManageCatalog ? (
          <div className="hidden shrink-0 min-[720px]:block">
            <Button
              data-products-add
              className="h-9 min-h-9 rounded-full px-4 text-[13px]"
              onClick={openCreate}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              新增商品
            </Button>
          </div>
        ) : null}
      </header>

      <section className="mb-2.5 grid grid-cols-2 gap-2 min-[1200px]:grid-cols-4 min-[1200px]:gap-3">
        <SummaryCard
          label="目錄商品"
          value={currentCatalog ? summary.catalogCount : "—"}
          emphasis="count"
        />
        <SummaryCard
          label="目前分店庫存"
          value={currentCatalog ? summary.currentLocationStockTotal : "—"}
          emphasis="hero"
        />
        <SummaryCard
          label="低庫存"
          value={currentCatalog ? summary.lowStockCount : "—"}
          emphasis="count"
          accent="warning"
        />
        <SummaryCard
          label="售罄"
          value={currentCatalog ? summary.soldOutCount : "—"}
          emphasis="count"
          accent="danger"
        />
      </section>

      <div
        data-products-workspace-split
        data-products-gap={showQuickView ? PRODUCTS_WORKSPACE_GAP_PX : 0}
        className={cn("flex items-start", showQuickView && "min-[1200px]:gap-4")}
      >
        <div className="min-w-0 flex-1">
          <div
            data-products-toolbar
            className="mb-2.5 rounded-2xl border border-border bg-surface px-3 py-2"
          >
            <div className="flex flex-col gap-1.5 min-[720px]:flex-row min-[720px]:items-center min-[720px]:justify-between">
              <div className="flex min-w-0 flex-wrap gap-1">
                {PRODUCT_FILTER_OPTIONS.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    data-products-filter={entry.id}
                    onClick={() => applyFilters({ status: entry.id })}
                    className={cn(
                      "h-7 min-h-7 shrink-0 rounded-full px-2.5 text-[12px] font-medium transition-colors",
                      statusFilter === entry.id
                        ? "bg-primary text-white"
                        : "bg-[#F6F1EE] text-text hover:bg-primary-light",
                    )}
                  >
                    {entry.label}
                  </button>
                ))}
              </div>
              <div className="relative min-w-0 flex-1 min-[720px]:max-w-md">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary-text"
                  aria-hidden
                />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => applyFilters({ query: event.target.value })}
                  placeholder="搜尋名稱、SKU、Barcode 或分類"
                  className="h-9 min-h-9 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-[13px] text-text outline-none ring-primary/30 placeholder:text-secondary-text focus:ring-2"
                  aria-label="搜尋名稱、SKU、Barcode 或分類"
                />
              </div>
            </div>
          </div>

          {canManageCatalog ? (
            <div className="mb-2.5 flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-surface px-3 py-2">
              <button type="button" disabled={queueActive || visible.length === 0} onClick={() => setCheckedIds((old) => Array.from(new Set([...old, ...visible.map((row) => row.productId)])))} className="min-h-11 rounded-full border border-border bg-surface px-3 text-[13px] disabled:opacity-50">全選目前顯示</button>
              <button type="button" disabled={queueActive || checkedIds.length === 0} onClick={() => setCheckedIds([])} className="min-h-11 rounded-full border border-border bg-surface px-3 text-[13px] disabled:opacity-50">取消全選</button>
              <span className="text-[12px] text-secondary-text">已勾選 {checkedIds.length} 項（換篩選／搜尋勾選保留）</span>
              <button type="button" disabled={queueActive || checkedIds.length === 0} onClick={startQueue} className="min-h-11 rounded-full bg-primary px-4 text-[13px] font-medium text-white disabled:opacity-50">依次編輯已勾選</button>
              <button type="button" disabled={queueActive || bulkBusy || checkedRows.length === 0} onClick={openBulkApply} className="min-h-11 rounded-full border border-[#7a1f2b] bg-surface px-4 text-[13px] font-medium text-[#7a1f2b] disabled:opacity-50">一次套用到已勾選</button>
              {batchMessage ? <span className={`text-[12px] ${batchMessageOk ? "text-[#5C7F66]" : "text-danger"}`} role={batchMessageOk ? "status" : "alert"}>{batchMessage}</span> : null}
            </div>
          ) : batchMessage ? <p className={`mb-2.5 text-[12px] ${batchMessageOk ? "text-[#5C7F66]" : "text-danger"}`} role={batchMessageOk ? "status" : "alert"}>{batchMessage}</p> : null}

          {!currentCatalog && !catalogError ? (
            <ListSkeleton />
          ) : emptyAll ? (
            <Card data-products-empty padding="lg" className="text-center">
              <PackageSearch className="mx-auto h-10 w-10 text-primary/50" aria-hidden />
              <p className="mt-3 text-[15px] font-medium text-text">尚無商品</p>
              <p className="mt-1 text-sm text-secondary-text">
                先建立商品目錄，再使用「入庫」建立各分店的初始庫存。
              </p>
              {canManageCatalog ? (
                <div className="mt-4 inline-flex">
                  <Button
                    data-products-empty-add
                    className="h-10 min-h-10 rounded-full px-4 text-[13px]"
                    onClick={openCreate}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                    新增商品
                  </Button>
                </div>
              ) : null}
            </Card>
          ) : emptyFiltered ? (
            <Card padding="lg" className="text-center">
              <p className="text-[15px] font-medium text-text">找不到符合的商品</p>
              <p className="mt-1 text-sm text-secondary-text">
                試試調整搜尋或狀態篩選
              </p>
            </Card>
          ) : (
            <>
              <div
                data-products-list
                className="hidden overflow-hidden rounded-2xl border border-border bg-surface min-[1200px]:block"
              >
                <div className={cn("grid bg-[#FAF7F5]/80 px-4 py-2 text-[11px] text-secondary-text", canManageCatalog ? "grid-cols-[36px_minmax(160px,1.2fr)_76px_76px_84px_76px_minmax(240px,1fr)_24px]" : "grid-cols-[minmax(160px,1.2fr)_76px_76px_84px_76px_minmax(240px,1fr)_24px]")}>
                  {canManageCatalog ? <span className="sr-only">勾選</span> : null}
                  <span>商品</span>
                  <span>分類</span>
                  <span>售價</span>
                  <span>目前分店庫存</span>
                  <span>狀態</span>
                  <span>商城上架</span>
                  <span className="sr-only">開啟</span>
                </div>
                {visible.map((row) => (
                  <DesktopRow
                    key={row.productId}
                    row={row}
                    shop={shopControlProps}
                    selected={selectedProductId === row.productId}
                    checked={canManageCatalog ? checkedIds.includes(row.productId) : undefined}
                    onToggleChecked={canManageCatalog && !queueActive ? toggleChecked : undefined}
                    onSelect={selectProduct}
                    onPointerDown={selectFromPointer}
                    onKeyDown={handleRowKeyDown}
                  />
                ))}
              </div>

              <div
                data-products-mobile-list
                className="space-y-2.5 pb-[calc(8.75rem+env(safe-area-inset-bottom))] min-[720px]:pb-0 min-[1200px]:hidden"
              >
                {visible.map((row, index) => (
                  <MobileCard
                    key={row.productId}
                    row={row}
                    shop={shopControlProps}
                    last={index === visible.length - 1}
                    selected={selectedProductId === row.productId}
                    checked={canManageCatalog ? checkedIds.includes(row.productId) : undefined}
                    onToggleChecked={canManageCatalog && !queueActive ? toggleChecked : undefined}
                    onSelect={selectProduct}
                    onPointerDown={selectFromPointer}
                    onKeyDown={handleRowKeyDown}
                  />
                ))}
              </div>
            </>
          )}
        </div>

        {showQuickView && selectedRow ? (
          <div className="hidden min-[1200px]:block">
            <ProductQuickView
              key={selectedRow.productId}
              row={selectedRow}
              movements={selectedMovements}
              locations={locationHints}
              liveStock={liveStock}
              canManageCatalog={canManageCatalog}
              canManageInventory={canManageInventory && selectedRow.tracksInventory !== false}
              inventoryBusy={inventoryBusy}
              inventoryError={inventoryError}
              onClose={closeQuickView}
              onEdit={openEdit}
              onReceive={submitReceive}
              onAdjust={submitAdjust}
            />
          </div>
        ) : null}
      </div>

      {showQuickView && selectedRow ? (
        <div className="min-[1200px]:hidden">
          <ProductQuickView
            key={selectedRow.productId}
            row={selectedRow}
            movements={selectedMovements}
            locations={locationHints}
            liveStock={liveStock}
            canManageCatalog={canManageCatalog}
            canManageInventory={canManageInventory && selectedRow.tracksInventory !== false}
            inventoryBusy={inventoryBusy}
            inventoryError={inventoryError}
            onClose={closeQuickView}
            onEdit={openEdit}
            onReceive={submitReceive}
            onAdjust={submitAdjust}
          />
        </div>
      ) : null}

      {canManageCatalog && !showQuickView ? (
        <div
          data-products-add-mobile-wrap
          className="fixed inset-x-4 z-30 min-[720px]:hidden bottom-[calc(3.5rem+0.75rem+env(safe-area-inset-bottom))]"
        >
          <Button
            data-products-add-mobile
            className="h-12 min-h-12 w-full rounded-2xl text-[15px] shadow-[0_8px_24px_rgba(197,107,112,0.22)]"
            onClick={openCreate}
          >
            <Plus className="h-4 w-4" aria-hidden />
            新增商品
          </Button>
        </div>
      ) : null}

      {catalogError && <p role="alert" className="text-sm text-text">{catalogError} <button type="button" className="underline" onClick={() => setReload(value => value + 1)}>重新讀取</button></p>}
      {hasLocalProducts && <p className="text-sm text-secondary-text">此瀏覽器仍有舊商品資料。舊資料已保留，請先核對正式清單再建立商品。</p>}
      {bulkOpen && canManageCatalog ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center min-[720px]:items-center">
          <button
            type="button"
            className="absolute inset-0 bg-text/30"
            aria-label="關閉一次套用面板"
            disabled={bulkBusy}
            onClick={closeBulkApply}
          />
          <div
            data-products-bulk-apply-modal
            role="dialog"
            aria-modal="true"
            aria-label={`一次套用到已勾選的 ${checkedRows.length} 項商品`}
            className="relative z-10 max-h-[min(92vh,720px)] w-full overflow-y-auto rounded-t-3xl border border-border bg-surface px-5 py-5 min-[720px]:max-w-[480px] min-[720px]:rounded-3xl"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[16px] font-semibold text-text">
                一次套用到已勾選（{bulkStep === "result" && bulkResult ? bulkResult.successCount + bulkResult.failures.length : checkedRows.length} 項）
              </h2>
              <button
                type="button"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[18px] text-secondary-text hover:bg-primary-light/50 disabled:opacity-50"
                aria-label="關閉"
                disabled={bulkBusy}
                onClick={closeBulkApply}
              >
                ×
              </button>
            </div>

            {bulkStep === "edit" ? (
              <>
                <p className="mt-1 text-[12px] leading-relaxed text-secondary-text">
                  只有勾了「套用這個欄位」的欄位，才會覆寫所有已勾選商品；沒勾的欄位完全不動。
                  價格、庫存、名稱、圖片、商品介紹、商品規格不會批次更改，每件商品原本的介紹和規格都會保留；
                  要改請用「依次編輯已勾選」或單項編輯。
                </p>
                <div className="mt-4 grid gap-3">
                  <div className="rounded-2xl border border-border p-3">
                    <label className="flex min-h-11 items-center gap-2 text-[13px] font-medium text-text">
                      <input
                        type="checkbox"
                        className="h-6 w-6"
                        checked={bulkApply.category}
                        onChange={(event) => setBulkApply((prev) => ({ ...prev, category: event.target.checked }))}
                      />
                      分類 — 套用這個欄位
                    </label>
                    <input
                      className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text disabled:opacity-50"
                      value={bulkValues.category}
                      disabled={!bulkApply.category}
                      onChange={(event) => setBulkValues((prev) => ({ ...prev, category: event.target.value }))}
                      list="bulk-apply-categories"
                      placeholder="選現有分類，或直接填新分類"
                      aria-label="批次套用分類（可選現有，或直接填新分類）"
                    />
                    <datalist id="bulk-apply-categories">
                      {shopCategoryOptions.map((item) => (
                        <option key={item} value={item} />
                      ))}
                    </datalist>
                  </div>

                  <div className="rounded-2xl border border-border p-3">
                    <label className="flex min-h-11 items-center gap-2 text-[13px] font-medium text-text">
                      <input
                        type="checkbox"
                        className="h-6 w-6"
                        checked={bulkApply.shopVisible}
                        onChange={(event) => setBulkApply((prev) => ({ ...prev, shopVisible: event.target.checked }))}
                      />
                      商城上架／下架 — 套用這個欄位
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <label className={`flex min-h-11 items-center gap-2 rounded-full border border-border px-3 text-[13px] text-text ${bulkApply.shopVisible ? "" : "opacity-50"}`}>
                        <input
                          type="radio"
                          name="bulk-shop-visible"
                          className="h-5 w-5"
                          checked={bulkValues.shopVisible}
                          disabled={!bulkApply.shopVisible}
                          onChange={() => setBulkValues((prev) => ({ ...prev, shopVisible: true }))}
                        />
                        上架到商城
                      </label>
                      <label className={`flex min-h-11 items-center gap-2 rounded-full border border-border px-3 text-[13px] text-text ${bulkApply.shopVisible ? "" : "opacity-50"}`}>
                        <input
                          type="radio"
                          name="bulk-shop-visible"
                          className="h-5 w-5"
                          checked={!bulkValues.shopVisible}
                          disabled={!bulkApply.shopVisible}
                          onChange={() => setBulkValues((prev) => ({ ...prev, shopVisible: false }))}
                        />
                        從商城下架
                      </label>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-border p-3">
                    <label className="flex min-h-11 items-center gap-2 text-[13px] font-medium text-text">
                      <input
                        type="checkbox"
                        className="h-6 w-6"
                        checked={bulkApply.shopBadge}
                        onChange={(event) => setBulkApply((prev) => ({ ...prev, shopBadge: event.target.checked }))}
                      />
                      商城標籤 — 套用這個欄位
                    </label>
                    <input
                      className="mt-1 h-11 min-h-11 w-full rounded-xl border border-border px-3 text-[14px] text-text disabled:opacity-50"
                      value={bulkValues.shopBadge}
                      disabled={!bulkApply.shopBadge}
                      onChange={(event) => setBulkValues((prev) => ({ ...prev, shopBadge: event.target.value }))}
                      placeholder="例：熱賣、新品（留空＝清空標籤）"
                      maxLength={30}
                      aria-label="批次套用商城標籤（留空代表清空標籤）"
                    />
                  </div>

                  <div className="rounded-2xl border border-border p-3">
                    <label className="flex min-h-11 items-center gap-2 text-[13px] font-medium text-text">
                      <input
                        type="checkbox"
                        className="h-6 w-6"
                        checked={bulkApply.isActive}
                        onChange={(event) => setBulkApply((prev) => ({ ...prev, isActive: event.target.checked }))}
                      />
                      啟用／停用 — 套用這個欄位
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <label className={`flex min-h-11 items-center gap-2 rounded-full border border-border px-3 text-[13px] text-text ${bulkApply.isActive ? "" : "opacity-50"}`}>
                        <input
                          type="radio"
                          name="bulk-is-active"
                          className="h-5 w-5"
                          checked={bulkValues.isActive}
                          disabled={!bulkApply.isActive}
                          onChange={() => setBulkValues((prev) => ({ ...prev, isActive: true }))}
                        />
                        啟用
                      </label>
                      <label className={`flex min-h-11 items-center gap-2 rounded-full border border-border px-3 text-[13px] text-text ${bulkApply.isActive ? "" : "opacity-50"}`}>
                        <input
                          type="radio"
                          name="bulk-is-active"
                          className="h-5 w-5"
                          checked={!bulkValues.isActive}
                          disabled={!bulkApply.isActive}
                          onChange={() => setBulkValues((prev) => ({ ...prev, isActive: false }))}
                        />
                        停用
                      </label>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-secondary-text">停用後不可加入新結帳。</p>
                  </div>

                  <div className="rounded-2xl border border-border p-3">
                    <label className="flex min-h-11 items-center gap-2 text-[13px] font-medium text-text">
                      <input
                        type="checkbox"
                        className="h-6 w-6"
                        checked={bulkApply.fulfillmentType}
                        onChange={(event) => setBulkApply((prev) => ({ ...prev, fulfillmentType: event.target.checked }))}
                      />
                      商品類型（實體／虛擬）— 套用這個欄位
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <label className={`flex min-h-11 items-center gap-2 rounded-full border border-border px-3 text-[13px] text-text ${bulkApply.fulfillmentType ? "" : "opacity-50"}`}>
                        <input
                          type="radio"
                          name="bulk-fulfillment-type"
                          className="h-5 w-5"
                          checked={bulkValues.fulfillmentType === "virtual"}
                          disabled={!bulkApply.fulfillmentType}
                          onChange={() => setBulkValues((prev) => ({ ...prev, fulfillmentType: "virtual" }))}
                        />
                        虛擬商品（免配送）
                      </label>
                      <label className={`flex min-h-11 items-center gap-2 rounded-full border border-border px-3 text-[13px] text-text ${bulkApply.fulfillmentType ? "" : "opacity-50"}`}>
                        <input
                          type="radio"
                          name="bulk-fulfillment-type"
                          className="h-5 w-5"
                          checked={bulkValues.fulfillmentType === "physical"}
                          disabled={!bulkApply.fulfillmentType}
                          onChange={() => setBulkValues((prev) => ({ ...prev, fulfillmentType: "physical" }))}
                        />
                        實體商品（要配送）
                      </label>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-secondary-text">
                      一次把多個福袋／票券改虛擬用這個；價格、庫存、名稱、圖片不會被批次更改。
                    </p>
                  </div>
                </div>
                {bulkError ? (
                  <p className="mt-3 text-[13px] text-danger" role="alert">{bulkError}</p>
                ) : null}
                <div className="mt-4 flex gap-2">
                  <Button
                    className="h-11 min-h-11 flex-1 rounded-full text-[13px]"
                    onClick={goBulkConfirm}
                  >
                    下一步：確認摘要
                  </Button>
                  <Button
                    variant="outline"
                    className="h-11 min-h-11 rounded-full px-4 text-[13px]"
                    onClick={closeBulkApply}
                  >
                    取消
                  </Button>
                </div>
              </>
            ) : bulkStep === "confirm" ? (
              <>
                <div className="mt-3 rounded-2xl border border-border bg-primary-light/20 p-3">
                  <p className="text-[13px] font-semibold text-text">
                    將影響 {checkedRows.length} 項商品，只改以下欄位：
                  </p>
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[13px] text-text">
                    {bulkSummaryLines().map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <p className="mt-2 text-[12px] leading-relaxed text-secondary-text">
                    其他欄位（名稱、價格、庫存、圖片、SKU、說明、排序等）全部保留原值，不會被更改。
                  </p>
                  {bulkShopWarnings ? (
                    <p className="mt-2 text-[12px] leading-relaxed text-[#A67C3D]" role="status">
                      上架提醒：其中 {bulkShopWarnings.warnedCount} 項有「{bulkShopWarnings.reasons.join("、")}」，可以先上架，之後再補。
                    </p>
                  ) : null}
                </div>
                <p className="mt-3 text-[12px] font-medium text-secondary-text">受影響的商品：</p>
                <ul className="mt-1 max-h-36 list-disc space-y-0.5 overflow-y-auto rounded-2xl border border-border p-3 pl-8 text-[13px] text-text">
                  {checkedRows.map((row) => (
                    <li key={row.productId}>{row.name}</li>
                  ))}
                </ul>
                {bulkError ? (
                  <p className="mt-3 text-[13px] text-danger" role="alert">{bulkError}</p>
                ) : null}
                <div className="mt-4 flex gap-2">
                  <Button
                    className="h-11 min-h-11 flex-1 rounded-full text-[13px]"
                    disabled={bulkBusy}
                    onClick={() => void applyBulk()}
                  >
                    {bulkBusy ? `套用中… ${bulkProgress.done}／${bulkProgress.total} 項` : `確認套用到 ${checkedRows.length} 項`}
                  </Button>
                  <Button
                    variant="outline"
                    className="h-11 min-h-11 rounded-full px-4 text-[13px]"
                    disabled={bulkBusy}
                    onClick={() => setBulkStep("edit")}
                  >
                    返回修改
                  </Button>
                </div>
              </>
            ) : bulkResult ? (
              <>
                <p
                  className={`mt-3 text-[14px] font-medium ${bulkResult.failures.length === 0 ? "text-[#5C7F66]" : "text-danger"}`}
                  role={bulkResult.failures.length === 0 ? "status" : "alert"}
                >
                  成功 {bulkResult.successCount} 項
                  {bulkResult.failures.length > 0 ? `，失敗 ${bulkResult.failures.length} 項` : ""}
                </p>
                {bulkResult.successCount > 0 ? (
                  <p className="mt-1 text-[12px] text-secondary-text">商品列表已重新讀取，成功的項目勾選已清除。</p>
                ) : null}
                {bulkResult.failures.length > 0 ? (
                  <>
                    <p className="mt-3 text-[12px] font-medium text-secondary-text">
                      以下項目沒有套用成功，勾選保留，可修正後只重試這些項目：
                    </p>
                    <ul className="mt-1 max-h-48 space-y-1.5 overflow-y-auto rounded-2xl border border-border p-3 text-[13px] text-text">
                      {bulkResult.failures.map((failure, index) => (
                        <li key={`${failure.name}-${index}`}>
                          <span className="font-medium">{failure.name}</span>
                          <span className="text-danger">：{failure.reason}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button
                    className="h-11 min-h-11 flex-1 rounded-full text-[13px]"
                    onClick={closeBulkApply}
                  >
                    完成
                  </Button>
                  {bulkResult.failures.length > 0 ? (
                    <Button
                      variant="outline"
                      className="h-11 min-h-11 rounded-full px-4 text-[13px]"
                      onClick={() => {
                        setBulkResult(null);
                        setBulkError("");
                        setBulkStep("edit");
                      }}
                    >
                      只重試失敗項
                    </Button>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      <ProductFormModal
        key={formOpen ? `${formMode}-${queueCurrentId ?? selectedRow?.productId ?? "new"}-${queueActive ? queueIndex : "single"}` : "closed"}
        open={formOpen}
        mode={formMode}
        organizationId={organization.id}
        locationId={locationId}
        editing={formMode === "edit" ? (queueActive ? queueCurrentRow : selectedRow) : null}
        onClose={() => setFormOpen(false)}
        onSaved={(productId) => {
          if (queueActive) handleQueueSaved(productId);
          else { setSelectedProductId(productId); setReload(value => value + 1); }
        }}
        queue={queueActive && queueCurrentId ? {
          index: queueIndex,
          total: queueIds.length,
          savedCount: queueSavedCount,
          initialForm: draftCache[queueCurrentId],
          onPrevious: (draft) => moveQueue(queueIndex - 1, draft),
          onSkip: (draft) => moveQueue(queueIndex + 1, draft),
          onEnd: endQueue,
        } : undefined}
      />
    </div>
  );
}

function SummaryCard({
  label,
  value,
  accent = "default",
  emphasis = "count",
}: {
  label: string;
  value: number | string;
  accent?: "default" | "warning" | "danger";
  emphasis?: "hero" | "count";
}) {
  return (
    <div
      data-products-summary
      data-emphasis={emphasis}
      className="flex h-[72px] min-h-[72px] max-h-[76px] min-w-0 flex-col justify-center rounded-2xl border border-border bg-surface px-3.5 py-2 shadow-[0_1px_1px_rgba(48,43,43,0.025)]"
    >
      <p
        className={cn(
          "leading-none tracking-tight tabular-nums",
          emphasis === "hero"
            ? "text-[22px] font-semibold text-text sm:text-[26px]"
            : "text-[16px] font-medium sm:text-[18px]",
          emphasis === "count" && accent === "warning" && "text-[#C4A06A]",
          emphasis === "count" && accent === "danger" && "text-[#C49A9A]",
          emphasis === "count" && accent === "default" && "text-secondary-text",
        )}
      >
        {value}
      </p>
      <p className="mt-1.5 text-[10px] leading-tight text-secondary-text">{label}</p>
    </div>
  );
}

interface ShopControlProps {
  canManage: boolean;
  categoryOptions: string[];
  draft: Record<string, string>;
  busyId: string | null;
  messages: Record<string, { ok: boolean; text: string }>;
  onDraftChange: (productId: string, value: string) => void;
  onSetVisible: (row: ProductWorkspaceRow, visible: boolean) => void;
}

function ShopListingControl({
  row,
  shop,
}: {
  row: ProductWorkspaceRow;
  shop: ShopControlProps;
}) {
  if (!shop.canManage) return null;
  const category = shop.draft[row.productId] ?? row.category;
  const categoryChanged = category.trim() !== row.category.trim();
  const busy = shop.busyId === row.productId;
  const message = shop.messages[row.productId];
  const warnings = shopListingWarnings({
    imageUrl: row.imageUrl,
    priceMinor: row.priceMinor,
    category,
    tracksInventory: row.tracksInventory,
    stock: row.currentLocationStock,
    isActive: row.isActive,
  });
  const stop = (event: SyntheticEvent<HTMLElement>) => event.stopPropagation();
  return (
    <div
      data-shop-listing-control
      className="relative z-20 min-w-0"
      onClick={stop}
      onPointerDown={stop}
      onMouseDown={stop}
      onKeyDown={stop}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          className="h-11 min-h-11 w-28 min-w-0 flex-1 rounded-xl border border-border bg-surface px-2.5 text-[13px] text-text"
          value={category}
          disabled={busy}
          list={`shop-categories-${row.productId}`}
          placeholder="分類（可填新）"
          aria-label={`商品「${row.name}」商城分類（可選現有或填新分類）`}
          onChange={(event) => shop.onDraftChange(row.productId, event.target.value)}
        />
        <datalist id={`shop-categories-${row.productId}`}>
          {shop.categoryOptions.map((item) => (
            <option key={item} value={item} />
          ))}
        </datalist>
        {row.isShopVisible && categoryChanged ? (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => shop.onSetVisible(row, true)}
              className="inline-flex min-h-11 items-center rounded-full bg-[#7a1f2b] px-3 text-[12px] font-medium text-white disabled:opacity-50"
            >
              {busy ? "儲存中…" : "更新分類"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => shop.onSetVisible(row, false)}
              className="inline-flex min-h-11 items-center rounded-full border border-border bg-surface px-3 text-[12px] font-medium text-text disabled:opacity-50"
            >
              下架
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => shop.onSetVisible(row, !row.isShopVisible)}
            className={
              row.isShopVisible
                ? "inline-flex min-h-11 items-center rounded-full border border-border bg-surface px-3 text-[12px] font-medium text-text disabled:opacity-50"
                : "inline-flex min-h-11 items-center rounded-full bg-[#7a1f2b] px-3 text-[12px] font-medium text-white disabled:opacity-50"
            }
          >
            {busy
              ? "處理中…"
              : row.isShopVisible
                ? "一鍵下架"
                : "一鍵上架到商城"}
          </button>
        )}
      </div>
      {!row.isShopVisible && warnings.length > 0 ? (
        <p className="mt-1 text-[11px] leading-relaxed text-[#A67C3D]">
          提醒：{warnings.join("、")}（可先上架再補）
        </p>
      ) : null}
      {message ? (
        <p
          className={`mt-1 text-[12px] leading-relaxed ${message.ok ? "text-[#5C7F66]" : "text-danger"}`}
          role={message.ok ? "status" : "alert"}
        >
          {message.text}
        </p>
      ) : null}
    </div>
  );
}

interface RowProps {
  row: ProductWorkspaceRow;
  shop: ShopControlProps;
  selected: boolean;
  checked?: boolean;
  onToggleChecked?: (id: string, checked: boolean) => void;
  last?: boolean;
  onSelect: (id: string) => void;
  onPointerDown: (event: SyntheticEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>, id: string) => void;
}

function DesktopRow({
  row,
  shop,
  selected,
  checked,
  onToggleChecked,
  onSelect,
  onPointerDown,
  onKeyDown,
}: RowProps) {
  return (
    <div
      data-products-row
      data-product-id={row.productId}
      aria-pressed={selected}
      className={cn(
        "relative grid min-h-[74px] cursor-pointer items-center py-2 border-b border-[#EFE8E4]/80 px-4 last:border-b-0",
        checked !== undefined ? "grid-cols-[36px_minmax(160px,1.2fr)_76px_76px_84px_76px_minmax(240px,1fr)_24px]" : "grid-cols-[minmax(160px,1.2fr)_76px_76px_84px_76px_minmax(240px,1fr)_24px]",
        "hover:bg-[#F7F2F0]",
        selected && "bg-[#FBF4F3]",
      )}
      onPointerDown={onPointerDown}
      onMouseDown={onPointerDown}
      onClick={() => onSelect(row.productId)}
    >
      {selected ? (
        <span
          data-products-row-accent
          className="pointer-events-none absolute inset-y-0 left-0 z-20 w-[3px] bg-[#C56B70]"
          aria-hidden
        />
      ) : null}
      <button
        type="button"
        data-products-row-focus
        aria-label={`${row.name}，開啟商品詳情`}
        aria-pressed={selected}
        className="absolute inset-0 z-10 cursor-pointer rounded-none bg-transparent"
        onPointerDown={onPointerDown}
        onMouseDown={onPointerDown}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(row.productId);
        }}
        onKeyDown={(event) => onKeyDown(event, row.productId)}
      />
      {checked !== undefined ? (
        <span className="relative z-20 flex min-h-11 items-center" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
          <input type="checkbox" aria-label={`勾選 ${row.name}`} className="h-6 w-6" checked={checked} disabled={!onToggleChecked} onChange={(event) => onToggleChecked?.(row.productId, event.target.checked)} />
        </span>
      ) : null}
      <div className="pointer-events-none relative z-0 flex min-w-0 items-center gap-2.5 pr-2">
        <Avatar initials={row.initials} size="sm" className="gap-0" />
        <div className="min-w-0">
          <p className="truncate text-[14px] font-semibold text-text">{row.name}</p>
          <p className="truncate text-[12px] text-secondary-text">
            {row.sku || row.barcode || "—"}
          </p>
        </div>
      </div>
      <div className="pointer-events-none relative z-0 truncate pr-2 text-[12px] text-secondary-text">
        {row.category || "—"}
      </div>
      <div className="pointer-events-none relative z-0 pr-2">
        <p className="text-[14px] font-semibold tabular-nums text-text">
          {formatTwd(row.priceMinor)}
        </p>
      </div>
      <div className="pointer-events-none relative z-0 pr-2">
        <p
          data-products-row-stock
          className={cn(
            "text-[15px] font-semibold tabular-nums",
            STOCK_NUMBER[row.status.stockKind],
          )}
        >
          {row.currentLocationStock}
        </p>
        <p className="text-[11px] text-secondary-text">{row.status.stockTitle}</p>
      </div>
      <div className="pointer-events-none relative z-0 pr-1">
        <span
          className={cn(
            "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
            row.isActive ? "bg-[#E7F0EA] text-[#5C7F66]" : "bg-[#F1EEEC] text-[#7A7272]",
          )}
        >
          {row.status.catalogTitle}
        </span>
        {row.isShopVisible ? (
          <span className="ml-1 inline-flex rounded-full bg-[#F8F1E8] px-2 py-0.5 text-[11px] font-medium text-[#A67C3D]">
            商城上架{row.shopBadge ? `・${row.shopBadge}` : ""}
          </span>
        ) : null}
        {row.fulfillmentType === "virtual" ? (
          <span className="ml-1 inline-flex rounded-full bg-[#EAF0F6] px-2 py-0.5 text-[11px] font-medium text-[#4A6B8A]">
            虛擬商品・免配送
          </span>
        ) : null}
        {shopVariantSummaryLabel(row.shopVariants) ? (
          <span className="ml-1 mt-1 inline-flex max-w-full truncate rounded-full bg-[#F3EEEA] px-2 py-0.5 text-[11px] font-medium text-[#7A7272]">
            {shopVariantSummaryLabel(row.shopVariants)}
          </span>
        ) : null}
      </div>
      <div className="relative z-0 pr-1">
        <ShopListingControl row={row} shop={shop} />
      </div>
      <div className="pointer-events-none relative z-0 flex justify-end text-secondary-text">
        <ChevronRight className="h-4 w-4" aria-hidden />
      </div>
    </div>
  );
}

function MobileCard({
  row,
  shop,
  selected,
  checked,
  onToggleChecked,
  last = false,
  onSelect,
  onPointerDown,
  onKeyDown,
}: RowProps) {
  return (
    <div
      data-products-row
      data-products-last-row={last ? "true" : undefined}
      data-product-id={row.productId}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${row.name}，開啟商品詳情`}
      className={cn(
        "cursor-pointer rounded-2xl border border-border bg-surface px-3.5 py-3 outline-none transition-colors",
        "hover:border-primary/30 focus-visible:bg-primary-light/30",
        selected && "border-primary/40 bg-[#FBF4F3]",
      )}
      onPointerDown={onPointerDown}
      onMouseDown={onPointerDown}
      onClick={() => onSelect(row.productId)}
      onKeyDown={(event) => onKeyDown(event, row.productId)}
    >
      <div className="flex items-start justify-between gap-2">
        {checked !== undefined ? (
          <span className="flex min-h-11 shrink-0 items-center" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
            <input type="checkbox" aria-label={`勾選 ${row.name}`} className="h-6 w-6" checked={checked} disabled={!onToggleChecked} onChange={(event) => onToggleChecked?.(row.productId, event.target.checked)} />
          </span>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Avatar initials={row.initials} size="sm" className="gap-0" />
          <div className="min-w-0">
            <p className="truncate text-[14px] font-semibold text-text">{row.name}</p>
            <p className="truncate text-[12px] text-[#6E6666]">
              {[row.category || "未分類", row.sku].filter(Boolean).join(" · ")}
            </p>
          </div>
        </div>
        <p className="shrink-0 text-[14px] font-semibold tabular-nums text-text">
          {formatTwd(row.priceMinor)}
        </p>
      </div>
      <div className="mt-2 flex items-center justify-between">
        <p className="text-[12px] text-secondary-text">
          {row.currentLocationName || "目前分店"}庫存
          <span
            data-products-row-stock
            className={cn(
              "ml-1.5 font-semibold tabular-nums",
              STOCK_NUMBER[row.status.stockKind],
            )}
          >
            {row.currentLocationStock}
          </span>
        </p>
        <span
          className={cn(
            "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
            STOCK_PILL[row.status.stockKind],
          )}
        >
          {row.status.stockTitle}
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <span
          className={cn(
            "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
            row.isActive ? "bg-[#E7F0EA] text-[#5C7F66]" : "bg-[#F1EEEC] text-[#7A7272]",
          )}
        >
          {row.status.catalogTitle}
        </span>
        {row.isShopVisible ? (
          <span className="inline-flex rounded-full bg-[#F8F1E8] px-2 py-0.5 text-[11px] font-medium text-[#A67C3D]">
            商城上架{row.shopBadge ? `・${row.shopBadge}` : ""}
          </span>
        ) : null}
        {row.fulfillmentType === "virtual" ? (
          <span className="inline-flex rounded-full bg-[#EAF0F6] px-2 py-0.5 text-[11px] font-medium text-[#4A6B8A]">
            虛擬商品・免配送
          </span>
        ) : null}
        {shopVariantSummaryLabel(row.shopVariants) ? (
          <span className="inline-flex max-w-full truncate rounded-full bg-[#F3EEEA] px-2 py-0.5 text-[11px] font-medium text-[#7A7272]">
            {shopVariantSummaryLabel(row.shopVariants)}
          </span>
        ) : null}
        <span className="flex-1" />
        <ChevronRight className="h-4 w-4 text-secondary-text" aria-hidden />
      </div>
      {shop.canManage ? (
        <div className="mt-2 border-t border-border/60 pt-2">
          <ShopListingControl row={row} shop={shop} />
        </div>
      ) : null}
    </div>
  );
}


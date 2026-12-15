/**
 * Server reads for the cost-setting catalog. Read-only; organization-scoped.
 *
 * Sources (verified against the existing routes/checkout code):
 * - 課程/療程: Booking `services` (id, app_id, name, price_minor, is_active).
 *   Checkout SERVICE items carry referenceId = service app_id.
 * - 加購: Booking `booking_addons` (id, name, price_twd, is_active).
 *   Checkout add-on items are type CUSTOM, referenceId "booking-addon:<id>".
 * - 產品: Finance `products` (id, name, sku, price_minor, is_active).
 *   Checkout PRODUCT items carry referenceId = product id.
 * - 套票: Finance `package_definitions`
 *   (id, name, session_count, price_minor, is_active).
 *   Checkout PACKAGE_PURCHASE items carry referenceId = definition id.
 *
 * Each section fails independently with its real reason; a failed section is
 * never reported as an empty list. Permission checks live in the route
 * (OWNER/MANAGER/ACCOUNTANT read, same as finance settings list).
 */
import {
  makeCostCatalogItem,
  type CostCatalogItem,
  type CostCatalogKind,
  type CostCatalogPayload,
  type CostCatalogSection,
} from "./cost-catalog";

export type CostCatalogQueryResult = {
  data: Record<string, unknown>[] | null;
  error: { message?: string; code?: string } | null;
};

export interface CostCatalogQueryBuilder
  extends PromiseLike<CostCatalogQueryResult> {
  eq(column: string, value: string): CostCatalogQueryBuilder;
  order(column: string): CostCatalogQueryBuilder;
  limit(count: number): CostCatalogQueryBuilder;
}

export interface CostCatalogDb {
  from(table: string): {
    select(columns: string): CostCatalogQueryBuilder;
  };
}

const LIMIT = 500;

const str = (value: unknown): string =>
  typeof value === "string" ? value : value == null ? "" : String(value);
const numOrNull = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : Number(value);
  return value != null && value !== "" && Number.isFinite(parsed) ? parsed : null;
};

function sectionFromRows(
  label: string,
  result: CostCatalogQueryResult,
  map: (row: Record<string, unknown>) => CostCatalogItem | null,
): CostCatalogSection {
  if (result.error || !result.data) {
    const detail = result.error?.message?.trim();
    const code = result.error?.code?.trim();
    return {
      availability: "unavailable",
      message: `${label}清單讀取失敗${code ? `（${code}）` : ""}${detail ? `：${detail}` : ""}。可先手動輸入項目。`,
      items: [],
    };
  }
  const truncated = result.data.length > LIMIT;
  const items = result.data
    .slice(0, LIMIT)
    .map(map)
    .filter((item): item is CostCatalogItem => item !== null);
  return {
    availability: "ready",
    message: truncated
      ? `${label}超過 ${LIMIT} 筆，只顯示前 ${LIMIT} 筆；找不到的項目可手動輸入。`
      : undefined,
    items,
  };
}

function unavailableSection(label: string, reason: string): CostCatalogSection {
  return {
    availability: "unavailable",
    message: `${label}清單讀取失敗：${reason}。可先手動輸入項目。`,
    items: [],
  };
}

async function resolveOrganizationDbId(
  db: CostCatalogDb,
  organizationId: string,
): Promise<string> {
  const result = await db
    .from("organizations")
    .select("id")
    .eq("app_id", organizationId)
    .limit(2);
  if (result.error || !result.data || result.data.length !== 1) {
    throw new Error(
      result.error?.message?.trim() || "無法確認組織（organizations 查無或不唯一）",
    );
  }
  return str(result.data[0]!.id);
}

async function bookingSections(
  booking: CostCatalogDb | null,
  organizationId: string,
): Promise<Record<"SERVICE" | "ADDON", CostCatalogSection>> {
  if (!booking) {
    const reason = "Booking 資料庫連線尚未設定（service role）";
    return {
      SERVICE: unavailableSection("課程/療程", reason),
      ADDON: unavailableSection("加購", reason),
    };
  }
  let orgDbId: string;
  try {
    orgDbId = await resolveOrganizationDbId(booking, organizationId);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "無法確認組織";
    return {
      SERVICE: unavailableSection("課程/療程", reason),
      ADDON: unavailableSection("加購", reason),
    };
  }
  const [services, addons] = await Promise.all([
    booking
      .from("services")
      .select("id,app_id,name,price_minor,is_active")
      .eq("organization_id", orgDbId)
      .order("name")
      .limit(LIMIT + 1),
    booking
      .from("booking_addons")
      .select("id,name,price_twd,is_active,sort_order")
      .eq("organization_id", orgDbId)
      .order("sort_order")
      .limit(LIMIT + 1),
  ]);
  return {
    SERVICE: sectionFromRows("課程/療程", services, (row) =>
      // Checkout referenceId is the service app_id; rows without one cannot
      // be matched by code, so they are not offered for selection.
      makeCostCatalogItem({
        kind: "SERVICE",
        id: str(row.app_id),
        name: str(row.name),
        code: str(row.app_id) || null,
        priceMinor: numOrNull(row.price_minor),
        isActive: row.is_active !== false,
      }),
    ),
    ADDON: sectionFromRows("加購", addons, (row) =>
      makeCostCatalogItem({
        kind: "ADDON",
        id: str(row.id),
        name: str(row.name),
        priceMinor: numOrNull(row.price_twd),
        isActive: row.is_active !== false,
      }),
    ),
  };
}

async function financeSections(
  finance: CostCatalogDb | null,
  organizationId: string,
): Promise<Record<"PRODUCT" | "PACKAGE", CostCatalogSection>> {
  if (!finance) {
    const reason = "Finance 資料庫連線尚未設定完整";
    return {
      PRODUCT: unavailableSection("產品", reason),
      PACKAGE: unavailableSection("套票", reason),
    };
  }
  let orgDbId: string;
  try {
    orgDbId = await resolveOrganizationDbId(finance, organizationId);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "無法確認組織";
    return {
      PRODUCT: unavailableSection("產品", reason),
      PACKAGE: unavailableSection("套票", reason),
    };
  }
  const [products, packages] = await Promise.all([
    finance
      .from("products")
      .select("id,name,sku,price_minor,is_active")
      .eq("organization_id", orgDbId)
      .order("name")
      .limit(LIMIT + 1),
    finance
      .from("package_definitions")
      .select("id,name,session_count,price_minor,is_active")
      .eq("organization_id", orgDbId)
      .order("name")
      .limit(LIMIT + 1),
  ]);
  return {
    PRODUCT: sectionFromRows("產品", products, (row) =>
      makeCostCatalogItem({
        kind: "PRODUCT",
        id: str(row.id),
        name: str(row.name),
        code: str(row.sku) || null,
        priceMinor: numOrNull(row.price_minor),
        isActive: row.is_active !== false,
      }),
    ),
    PACKAGE: sectionFromRows("套票", packages, (row) =>
      makeCostCatalogItem({
        kind: "PACKAGE",
        id: str(row.id),
        name: str(row.name),
        priceMinor: numOrNull(row.price_minor),
        isActive: row.is_active !== false,
        unitsPerPackage: numOrNull(row.session_count),
      }),
    ),
  };
}

export async function loadCostCatalog(input: {
  organizationId: string;
  booking: CostCatalogDb | null;
  finance: CostCatalogDb | null;
}): Promise<CostCatalogPayload> {
  const [booking, finance] = await Promise.all([
    bookingSections(input.booking, input.organizationId),
    financeSections(input.finance, input.organizationId),
  ]);
  const sections: Record<CostCatalogKind, CostCatalogSection> = {
    SERVICE: booking.SERVICE,
    ADDON: booking.ADDON,
    PRODUCT: finance.PRODUCT,
    PACKAGE: finance.PACKAGE,
  };
  const anyReady = Object.values(sections).some(
    (section) => section.availability === "ready",
  );
  return {
    availability: anyReady ? "ready" : "unavailable",
    message: anyReady
      ? undefined
      : "現有項目清單目前都讀不到，可先手動輸入項目名稱與代碼。",
    sections,
  };
}

/**
 * Cost-setting catalog: existing courses / products / add-ons / packages a
 * store can pick from instead of hand-typing the item name and code.
 *
 * Matching contract (must stay aligned with costForItem in smart-metrics):
 * a cost version matches a sold transaction item when subjectType equals the
 * item type (PACKAGE_PURCHASE -> PACKAGE, stored-value top-ups never match)
 * and either subjectAppId/subjectId equals the item referenceId, or
 * nameSnapshot equals the item nameSnapshot. Checkout writes:
 *   SERVICE  referenceId = service app_id,        nameSnapshot = service name
 *   PRODUCT  referenceId = product id (uuid),     nameSnapshot = product name
 *   PACKAGE  referenceId = package definition id, nameSnapshot = package name
 *   add-on   item type CUSTOM, referenceId starts with "booking-addon:",
 *            nameSnapshot = add-on name
 * There is no ADDON subject type: parseSaveCostInput only accepts
 * PRODUCT / SERVICE / PACKAGE / CUSTOM and costForItem compares against the
 * transaction item type, so add-ons are saved as CUSTOM with
 * subjectAppId "booking-addon:<addon id>" (name match also applies).
 */

export type CostCatalogKind = "SERVICE" | "PRODUCT" | "ADDON" | "PACKAGE";

export type CostSubjectType = "SERVICE" | "PRODUCT" | "PACKAGE" | "CUSTOM";

export const COST_CATALOG_KIND_LABEL: Record<CostCatalogKind, string> = {
  SERVICE: "課程/療程",
  PRODUCT: "產品",
  ADDON: "加購",
  PACKAGE: "套票",
};

export const BOOKING_ADDON_REFERENCE_PREFIX = "booking-addon:";

export type CostCatalogItem = {
  kind: CostCatalogKind;
  /** Catalog row id (service app_id / product id / add-on id / package id). */
  id: string;
  /** Display name; also the nameSnapshot saved with the cost version. */
  name: string;
  /** Short human code shown next to the name (sku / app_id); may be null. */
  code: string | null;
  /** subjectType sent to saveCost (ADDON maps to CUSTOM). */
  subjectType: CostSubjectType;
  /** subjectAppId sent to saveCost; equals the checkout referenceId. */
  subjectAppId: string;
  priceMinor: number | null;
  isActive: boolean;
  /** PACKAGE only: sessions per package, prefilled as unitsPerPackage. */
  unitsPerPackage: number | null;
};

export type CostCatalogSection = {
  availability: "ready" | "unavailable";
  /** Real failure reason when unavailable; never shown as an empty list. */
  message?: string;
  items: CostCatalogItem[];
};

export type CostCatalogPayload = {
  availability: "ready" | "unavailable";
  message?: string;
  sections: Record<CostCatalogKind, CostCatalogSection>;
};

export function unavailableCostCatalog(message: string): CostCatalogPayload {
  const section = (): CostCatalogSection => ({
    availability: "unavailable",
    message,
    items: [],
  });
  return {
    availability: "unavailable",
    message,
    sections: {
      SERVICE: section(),
      PRODUCT: section(),
      ADDON: section(),
      PACKAGE: section(),
    },
  };
}

export function costSubjectTypeForKind(kind: CostCatalogKind): CostSubjectType {
  return kind === "ADDON" ? "CUSTOM" : kind;
}

export function costSubjectAppIdFor(kind: CostCatalogKind, id: string): string {
  return kind === "ADDON" ? `${BOOKING_ADDON_REFERENCE_PREFIX}${id}` : id;
}

/** Label for a saved cost version row in the 已設定成本 list. */
export function costVersionKindLabel(cost: {
  subjectType: string;
  subjectAppId: string | null;
}): string {
  if (cost.subjectType === "SERVICE") return COST_CATALOG_KIND_LABEL.SERVICE;
  if (cost.subjectType === "PRODUCT") return COST_CATALOG_KIND_LABEL.PRODUCT;
  if (cost.subjectType === "PACKAGE") return COST_CATALOG_KIND_LABEL.PACKAGE;
  if (cost.subjectAppId?.startsWith(BOOKING_ADDON_REFERENCE_PREFIX)) {
    return COST_CATALOG_KIND_LABEL.ADDON;
  }
  return "其他";
}

/** Case-insensitive substring search over name and code. */
export function filterCostCatalogItems(
  items: CostCatalogItem[],
  query: string,
): CostCatalogItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) ||
      (item.code ?? "").toLowerCase().includes(needle) ||
      item.subjectAppId.toLowerCase().includes(needle),
  );
}

export function makeCostCatalogItem(input: {
  kind: CostCatalogKind;
  id: string;
  name: string;
  code?: string | null;
  priceMinor?: number | null;
  isActive?: boolean;
  unitsPerPackage?: number | null;
}): CostCatalogItem | null {
  const id = input.id.trim();
  const name = input.name.trim();
  if (!id || !name) return null;
  return {
    kind: input.kind,
    id,
    name,
    code: input.code?.trim() ? input.code.trim() : null,
    subjectType: costSubjectTypeForKind(input.kind),
    subjectAppId: costSubjectAppIdFor(input.kind, id),
    priceMinor:
      typeof input.priceMinor === "number" && Number.isFinite(input.priceMinor)
        ? Math.round(input.priceMinor)
        : null,
    isActive: input.isActive !== false,
    unitsPerPackage:
      typeof input.unitsPerPackage === "number" &&
      Number.isInteger(input.unitsPerPackage) &&
      input.unitsPerPackage >= 1
        ? input.unitsPerPackage
        : null,
  };
}

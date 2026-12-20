/**
 * Shop product variants （商品規格） — Finance products.shop_variants contract:
 *   [{"id":"capacity","name":"容量","options":[
 *     {"id":"30ml","name":"30ml","price_delta_minor":0,"stock":null}]}]
 * At most 5 groups, 1-20 options per group. price_delta_minor is a
 * non-negative integer NT$ amount added to the product price; stock null
 * means the option shares the product stock, a number caps that option.
 * Ids are generated once and kept when a group/option is renamed, so carts
 * holding a selection do not break on a rename.
 */

export interface ShopVariantOption {
  id: string;
  name: string;
  price_delta_minor: number;
  stock: number | null;
}

export interface ShopVariantGroup {
  id: string;
  name: string;
  options: ShopVariantOption[];
}

/** Form state: price/stock stay strings so bad input can be flagged in place. */
export interface ShopVariantOptionForm {
  id: string;
  name: string;
  /** 加價 NT$ as typed; "" means no extra charge. */
  priceDelta: string;
  /** 逐選項庫存 as typed; "" means share the product stock. */
  stock: string;
}

export interface ShopVariantGroupForm {
  id: string;
  name: string;
  options: ShopVariantOptionForm[];
}

export const SHOP_VARIANT_MAX_GROUPS = 5;
export const SHOP_VARIANT_MAX_OPTIONS = 20;
/** shop_quote_internal only accepts 1-9 digit integers for delta/stock. */
export const SHOP_VARIANT_MAX_INTEGER = 999_999_999;

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function newShopVariantId(prefix: "g" | "o"): string {
  const uuid =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${uuid}`;
}

export function emptyShopVariantOptionForm(): ShopVariantOptionForm {
  return { id: newShopVariantId("o"), name: "", priceDelta: "", stock: "" };
}

export function emptyShopVariantGroupForm(): ShopVariantGroupForm {
  return {
    id: newShopVariantId("g"),
    name: "",
    options: [emptyShopVariantOptionForm()],
  };
}

/**
 * Defensive read of a stored shop_variants value. Malformed entries are
 * coerced into editable form rows (never dropped silently, never throws),
 * so an existing product without variants — or with odd legacy data —
 * still opens; validation then blocks saving until it is fixed or removed.
 */
export function shopVariantFormFromValue(value: unknown): ShopVariantGroupForm[] {
  if (!Array.isArray(value)) return [];
  return value.map((group) => {
    const row = (group ?? {}) as Record<string, unknown>;
    const options = Array.isArray(row.options) ? row.options : [];
    return {
      id: typeof row.id === "string" && row.id.trim() ? row.id.trim() : newShopVariantId("g"),
      name: typeof row.name === "string" ? row.name : "",
      options: options.map((option) => {
        const opt = (option ?? {}) as Record<string, unknown>;
        const delta = opt.price_delta_minor;
        const stock = opt.stock;
        return {
          id: typeof opt.id === "string" && opt.id.trim() ? opt.id.trim() : newShopVariantId("o"),
          name: typeof opt.name === "string" ? opt.name : "",
          priceDelta:
            typeof delta === "number" && Number.isFinite(delta) && delta !== 0
              ? String(delta)
              : "",
          stock:
            typeof stock === "number" && Number.isFinite(stock) ? String(stock) : "",
        };
      }),
    };
  });
}

export interface ShopVariantFormValidation {
  /** Keyed by field, e.g. "group:0:name", "option:0:1:priceDelta". */
  errors: Record<string, string>;
  /** Contract value when errors is empty, otherwise null (save nothing). */
  value: ShopVariantGroup[] | null;
}

function parseNonNegativeInteger(
  raw: string,
): { ok: true; value: number } | { ok: false } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value > SHOP_VARIANT_MAX_INTEGER) {
    return { ok: false };
  }
  return { ok: true, value };
}

/** Validate the edit form. An empty group list (no variants) is valid. */
export function validateShopVariantForm(
  groups: ShopVariantGroupForm[],
): ShopVariantFormValidation {
  const errors: Record<string, string> = {};
  if (groups.length > SHOP_VARIANT_MAX_GROUPS) {
    errors.groups = `規格最多 ${SHOP_VARIANT_MAX_GROUPS} 組，請刪掉多餘的組`;
  }
  const seenGroupIds = new Set<string>();
  const value: ShopVariantGroup[] = groups.map((group, groupIndex) => {
    const groupKey = `group:${groupIndex}`;
    if (!group.id || !ID_PATTERN.test(group.id)) {
      errors[`${groupKey}:id`] = "這一組規格編號有問題，請刪掉這一組再重新新增";
    } else if (seenGroupIds.has(group.id)) {
      errors[`${groupKey}:id`] = "這一組規格編號和另一組重複，請刪掉這一組再重新新增";
    } else {
      seenGroupIds.add(group.id);
    }
    const groupName = group.name.trim();
    if (!groupName) {
      errors[`${groupKey}:name`] = "請填規格名稱（例：容量、顏色）";
    } else if (groupName.length > 100) {
      errors[`${groupKey}:name`] = "規格名稱請填 100 個字內";
    }
    if (group.options.length === 0) {
      errors[`${groupKey}:options`] = "這一組至少要有一個選項，或刪掉這一組";
    } else if (group.options.length > SHOP_VARIANT_MAX_OPTIONS) {
      errors[`${groupKey}:options`] =
        `每一組最多 ${SHOP_VARIANT_MAX_OPTIONS} 個選項，請刪掉多餘的選項`;
    }
    const seenOptionIds = new Set<string>();
    const options: ShopVariantOption[] = group.options.map((option, optionIndex) => {
      const optionKey = `option:${groupIndex}:${optionIndex}`;
      if (!option.id || !ID_PATTERN.test(option.id)) {
        errors[`${optionKey}:id`] = "這個選項編號有問題，請刪掉這個選項再重新新增";
      } else if (seenOptionIds.has(option.id)) {
        errors[`${optionKey}:id`] = "這個選項編號和同組另一個選項重複，請刪掉再重新新增";
      } else {
        seenOptionIds.add(option.id);
      }
      const optionName = option.name.trim();
      if (!optionName) {
        errors[`${optionKey}:name`] = "請填選項名稱（例：30ml、紅色）";
      } else if (optionName.length > 100) {
        errors[`${optionKey}:name`] = "選項名稱請填 100 個字內";
      }
      let priceDelta = 0;
      if (option.priceDelta.trim() !== "") {
        const parsed = parseNonNegativeInteger(option.priceDelta);
        if (!parsed.ok) {
          errors[`${optionKey}:priceDelta`] = "加價請填 0 或正整數（NT$），不要填負數或小數";
        } else {
          priceDelta = parsed.value;
        }
      }
      let stock: number | null = null;
      if (option.stock.trim() !== "") {
        const parsed = parseNonNegativeInteger(option.stock);
        if (!parsed.ok) {
          errors[`${optionKey}:stock`] =
            "庫存請留空（共用商品庫存），或填 0 或正整數";
        } else {
          stock = parsed.value;
        }
      }
      return { id: option.id, name: optionName, price_delta_minor: priceDelta, stock };
    });
    return { id: group.id, name: groupName, options };
  });
  return { errors, value: Object.keys(errors).length === 0 ? value : null };
}

/**
 * Strict server-side validation of a contract value about to be written.
 * Returns the cleaned value (names trimmed, unknown keys stripped) or a
 * plain error message. Anything malformed is rejected whole — the caller
 * must not save a partial variant set.
 */
export function validateShopVariantsValue(
  raw: unknown,
): { ok: true; value: ShopVariantGroup[] } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!Array.isArray(raw)) return fail("商品規格格式有誤，未儲存");
  if (raw.length > SHOP_VARIANT_MAX_GROUPS) {
    return fail(`商品規格最多 ${SHOP_VARIANT_MAX_GROUPS} 組，未儲存`);
  }
  const seenGroupIds = new Set<string>();
  const value: ShopVariantGroup[] = [];
  for (const group of raw) {
    if (!group || typeof group !== "object" || Array.isArray(group)) {
      return fail("商品規格格式有誤，未儲存");
    }
    const row = group as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!ID_PATTERN.test(id)) return fail("商品規格編號有誤，未儲存");
    if (seenGroupIds.has(id)) return fail("商品規格編號重複，未儲存");
    seenGroupIds.add(id);
    if (!name || name.length > 100) {
      return fail("請填規格名稱（100 個字內），未儲存");
    }
    if (
      !Array.isArray(row.options) ||
      row.options.length < 1 ||
      row.options.length > SHOP_VARIANT_MAX_OPTIONS
    ) {
      return fail(
        `「${name}」每一組要有 1-${SHOP_VARIANT_MAX_OPTIONS} 個選項，未儲存`,
      );
    }
    const seenOptionIds = new Set<string>();
    const options: ShopVariantOption[] = [];
    for (const option of row.options) {
      if (!option || typeof option !== "object" || Array.isArray(option)) {
        return fail("商品規格選項格式有誤，未儲存");
      }
      const opt = option as Record<string, unknown>;
      const optionId = typeof opt.id === "string" ? opt.id.trim() : "";
      const optionName = typeof opt.name === "string" ? opt.name.trim() : "";
      if (!ID_PATTERN.test(optionId)) return fail("商品規格選項編號有誤，未儲存");
      if (seenOptionIds.has(optionId)) {
        return fail(`「${name}」選項編號重複，未儲存`);
      }
      seenOptionIds.add(optionId);
      if (!optionName || optionName.length > 100) {
        return fail(`「${name}」請填選項名稱（100 個字內），未儲存`);
      }
      const delta = opt.price_delta_minor;
      if (
        typeof delta !== "number" ||
        !Number.isSafeInteger(delta) ||
        delta < 0 ||
        delta > SHOP_VARIANT_MAX_INTEGER
      ) {
        return fail(`「${optionName}」加價須為非負整數（NT$），未儲存`);
      }
      const stock = opt.stock;
      if (
        stock !== null &&
        (typeof stock !== "number" ||
          !Number.isSafeInteger(stock) ||
          stock < 0 ||
          stock > SHOP_VARIANT_MAX_INTEGER)
      ) {
        return fail(`「${optionName}」庫存須留空或填非負整數，未儲存`);
      }
      options.push({
        id: optionId,
        name: optionName,
        price_delta_minor: delta,
        stock,
      });
    }
    value.push({ id, name, options });
  }
  return { ok: true, value };
}

/** True when a Finance error means shop_variants does not exist yet. */
export function isShopVariantsMissingError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  return /shop_variants|variant_snapshot|variant_key/.test(error.message ?? "");
}

export const SHOP_VARIANTS_NOT_ENABLED_MESSAGE =
  "商品規格尚未啟用，未儲存。請先在 Finance（the-enjoye-beauty-os）執行「2026-12-20-Finance-商城商品規格.sql」";

/** Short label for product lists, e.g. "有規格・容量／顏色"; "" when none. */
export function shopVariantSummaryLabel(value: unknown): string {
  const groups = shopVariantFormFromValue(value).filter(
    (group) => group.name.trim() !== "",
  );
  if (groups.length === 0) return "";
  return `有規格・${groups.map((group) => group.name.trim()).join("／")}`;
}

/**
 * Order variant_snapshot display, e.g. "容量：30ml・顏色：紅色".
 * Defensive: anything unexpected renders as "" instead of breaking the page.
 */
export function formatVariantSnapshot(snapshot: unknown): string {
  if (!Array.isArray(snapshot)) return "";
  const parts: string[] = [];
  for (const entry of snapshot) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const groupName = typeof row.group_name === "string" ? row.group_name.trim() : "";
    const optionName =
      typeof row.option_name === "string" ? row.option_name.trim() : "";
    if (!optionName) continue;
    parts.push(groupName ? `${groupName}：${optionName}` : optionName);
  }
  return parts.join("・");
}

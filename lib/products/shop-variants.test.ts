import { describe, expect, it } from "vitest";
import {
  formatVariantSnapshot,
  shopVariantFormFromValue,
  shopVariantSummaryLabel,
  validateShopVariantForm,
  validateShopVariantsValue,
  type ShopVariantGroupForm,
} from "./shop-variants";

const group = (
  overrides: Partial<ShopVariantGroupForm> = {},
): ShopVariantGroupForm => ({
  id: "g-capacity",
  name: "容量",
  options: [
    { id: "o-30ml", name: "30ml", priceDelta: "", stock: "" },
    { id: "o-50ml", name: "50ml", priceDelta: "100", stock: "3" },
  ],
  ...overrides,
});

describe("validateShopVariantForm", () => {
  it("accepts no variants (empty list is legal)", () => {
    expect(validateShopVariantForm([])).toEqual({ errors: {}, value: [] });
  });

  it("converts a valid form to the contract value, keeping ids", () => {
    const result = validateShopVariantForm([group()]);
    expect(result.errors).toEqual({});
    expect(result.value).toEqual([
      {
        id: "g-capacity",
        name: "容量",
        options: [
          { id: "o-30ml", name: "30ml", price_delta_minor: 0, stock: null },
          { id: "o-50ml", name: "50ml", price_delta_minor: 100, stock: 3 },
        ],
      },
    ]);
  });

  it("blocks an empty group name beside that field", () => {
    const result = validateShopVariantForm([group({ name: "  " })]);
    expect(result.value).toBeNull();
    expect(result.errors["group:0:name"]).toContain("規格名稱");
  });

  it("blocks an empty option name beside that field", () => {
    const form = group();
    form.options[1] = { ...form.options[1]!, name: "" };
    const result = validateShopVariantForm([form]);
    expect(result.value).toBeNull();
    expect(result.errors["option:0:1:name"]).toContain("選項名稱");
  });

  it("blocks negative, decimal and non-numeric price deltas", () => {
    for (const priceDelta of ["-100", "10.5", "abc", "1,000"]) {
      const form = group();
      form.options[0] = { ...form.options[0]!, priceDelta };
      const result = validateShopVariantForm([form]);
      expect(result.value).toBeNull();
      expect(result.errors["option:0:0:priceDelta"]).toContain("加價");
    }
  });

  it("blocks negative stock but allows 0 and empty (shared stock)", () => {
    const bad = group();
    bad.options[0] = { ...bad.options[0]!, stock: "-1" };
    expect(validateShopVariantForm([bad]).errors["option:0:0:stock"]).toContain(
      "庫存",
    );
    const ok = group();
    ok.options[0] = { ...ok.options[0]!, stock: "0" };
    expect(validateShopVariantForm([ok]).value?.[0]?.options[0]?.stock).toBe(0);
  });

  it("blocks duplicate group ids and duplicate option ids in a group", () => {
    const dupGroups = validateShopVariantForm([
      group(),
      group({ name: "顏色" }),
    ]);
    expect(dupGroups.value).toBeNull();
    expect(dupGroups.errors["group:1:id"]).toContain("重複");

    const form = group();
    form.options[1] = { ...form.options[1]!, id: "o-30ml" };
    const dupOptions = validateShopVariantForm([form]);
    expect(dupOptions.value).toBeNull();
    expect(dupOptions.errors["option:0:1:id"]).toContain("重複");
  });

  it("blocks more than 5 groups, 0 options and more than 20 options", () => {
    const many = Array.from({ length: 6 }, (_, index) =>
      group({ id: `g-${index}` }),
    );
    expect(validateShopVariantForm(many).errors.groups).toContain("最多 5 組");
    expect(
      validateShopVariantForm([group({ options: [] })]).errors["group:0:options"],
    ).toContain("至少要有一個選項");
    const options = Array.from({ length: 21 }, (_, index) => ({
      id: `o-${index}`,
      name: `選項${index}`,
      priceDelta: "",
      stock: "",
    }));
    expect(
      validateShopVariantForm([group({ options })]).errors["group:0:options"],
    ).toContain("最多 20 個選項");
  });
});

describe("validateShopVariantsValue (server write guard)", () => {
  it("accepts the contract example and an empty array", () => {
    expect(validateShopVariantsValue([])).toEqual({ ok: true, value: [] });
    expect(
      validateShopVariantsValue([
        {
          id: "capacity",
          name: "容量",
          options: [
            { id: "30ml", name: "30ml", price_delta_minor: 0, stock: null },
          ],
        },
      ]),
    ).toEqual({
      ok: true,
      value: [
        {
          id: "capacity",
          name: "容量",
          options: [
            { id: "30ml", name: "30ml", price_delta_minor: 0, stock: null },
          ],
        },
      ],
    });
  });

  it("rejects empty names, negative delta/stock and duplicate ids whole", () => {
    const base = {
      id: "capacity",
      name: "容量",
      options: [{ id: "30ml", name: "30ml", price_delta_minor: 0, stock: null }],
    };
    expect(validateShopVariantsValue([{ ...base, name: " " }]).ok).toBe(false);
    expect(
      validateShopVariantsValue([
        { ...base, options: [{ ...base.options[0], name: "" }] },
      ]).ok,
    ).toBe(false);
    expect(
      validateShopVariantsValue([
        { ...base, options: [{ ...base.options[0], price_delta_minor: -1 }] },
      ]).ok,
    ).toBe(false);
    expect(
      validateShopVariantsValue([
        { ...base, options: [{ ...base.options[0], price_delta_minor: 1.5 }] },
      ]).ok,
    ).toBe(false);
    expect(
      validateShopVariantsValue([
        { ...base, options: [{ ...base.options[0], stock: -2 }] },
      ]).ok,
    ).toBe(false);
    expect(validateShopVariantsValue([base, base]).ok).toBe(false);
    expect(
      validateShopVariantsValue([
        { ...base, options: [base.options[0], base.options[0]] },
      ]).ok,
    ).toBe(false);
    expect(validateShopVariantsValue("容量").ok).toBe(false);
    expect(validateShopVariantsValue(null).ok).toBe(false);
  });
});

describe("reading stored variants", () => {
  it("existing product without variants reads as an empty form", () => {
    expect(shopVariantFormFromValue([])).toEqual([]);
    expect(shopVariantFormFromValue(null)).toEqual([]);
    expect(shopVariantFormFromValue(undefined)).toEqual([]);
    expect(shopVariantFormFromValue("broken")).toEqual([]);
  });

  it("keeps stored ids so renaming does not break carts", () => {
    const form = shopVariantFormFromValue([
      {
        id: "capacity",
        name: "容量",
        options: [
          { id: "30ml", name: "30ml", price_delta_minor: 0, stock: null },
          { id: "50ml", name: "50ml", price_delta_minor: 100, stock: 3 },
        ],
      },
    ]);
    expect(form[0]?.id).toBe("capacity");
    expect(form[0]?.options.map((option) => option.id)).toEqual(["30ml", "50ml"]);
    form[0]!.name = "大小";
    form[0]!.options[0]!.name = "小瓶";
    const result = validateShopVariantForm(form);
    expect(result.value?.[0]?.id).toBe("capacity");
    expect(result.value?.[0]?.options[0]?.id).toBe("30ml");
  });

  it("summary label and order snapshot formatting are defensive", () => {
    expect(shopVariantSummaryLabel([])).toBe("");
    expect(shopVariantSummaryLabel(null)).toBe("");
    expect(
      shopVariantSummaryLabel([
        { id: "capacity", name: "容量", options: [] },
        { id: "color", name: "顏色", options: [] },
      ]),
    ).toBe("有規格・容量／顏色");
    expect(
      formatVariantSnapshot([
        { group_name: "容量", option_name: "30ml" },
        { group_name: "顏色", option_name: "紅色" },
      ]),
    ).toBe("容量：30ml・顏色：紅色");
    expect(formatVariantSnapshot([])).toBe("");
    expect(formatVariantSnapshot(null)).toBe("");
    expect(formatVariantSnapshot([{ broken: true }])).toBe("");
  });
});

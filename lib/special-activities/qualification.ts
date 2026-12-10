import { parseTopUpAmount, type TopUpAmount, type TopUpTierDraft } from "./top-up-amount";

export const ruleKinds = {
  line_member: "有效 LINE 會員",
  product: "購買指定商品",
  service: "完成指定療程",
  package: "購買指定套票",
  top_up: "指定儲值金額",
  single_spend: "單筆消費滿額（元）",
  total_spend: "累積消費滿額（元）",
  treatment_count: "完成療程次數",
  check_in: "完成指定簽到任務",
  birthday: "當月生日",
  member: "指定會員",
  group: "指定會員群組",
  manual: "人工核發",
} as const;
export type Kind = keyof typeof ruleKinds;
export type Condition = {kind: Kind; value: string; reference?: string; alternatives?: {value: string; reference?: string}[]} & Partial<Omit<TopUpAmount,"value">>;
export type Rule = {
  mode: "manual" | "automatic" | "mixed" | "all_members";
  runtimeVersion?: 2;
  logic: "AND" | "OR";
  checkoutActive?: boolean;
  conditions: Condition[];
  perGrant: number;
  dailyCap: number;
  monthlyCap: number;
  activityCap: number;
  validDays: number;
  topUpTiers?: TopUpTierDraft[];
  oilBag?: { productId: string; eligibleProducts: string[] };
  courseBag?: { productId: string };
};
export const catalogKinds = ["product", "service", "package", "member"] as const;
export type CatalogKind = typeof catalogKinds[number];
export type Catalog = Partial<Record<CatalogKind, { id: string; name: string; reference?: string; active?: boolean; price?: number; tracksInventory?: boolean; category?: string }[]>>;
export const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const draftRule: Rule = {
  mode: "manual", logic: "AND", conditions: [{kind:"manual",value:""}],
  perGrant: 1, dailyCap: 1, monthlyCap: 1, activityCap: 1, validDays: 30,
};

export function parseRule(input: unknown, catalogs: Catalog, currentRuntime = false): Rule | null {
  if (!input || typeof input !== "object") return null;
  const r = input as Record<string, unknown>;
  const {mode, logic, perGrant, dailyCap, monthlyCap, activityCap, validDays} = r;
  if ((mode !== "manual" && mode !== "automatic" && mode !== "mixed" && !(currentRuntime && mode === "all_members")) || (logic !== "AND" && logic !== "OR")) return null;
  const amount = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;
  if (!amount(perGrant,100) || !amount(dailyCap,100) || !amount(monthlyCap,100) || !amount(activityCap,100) ||
      perGrant > dailyCap || dailyCap > monthlyCap || monthlyCap > activityCap || !amount(validDays,3650)) return null;
  if (!Array.isArray(r.conditions) || r.conditions.length < 1 || r.conditions.length > 12) return null;
  const conditions: Condition[] = [];
  for (const input of r.conditions) {
    if (!input || typeof input !== "object" || typeof input.kind !== "string" ||
        !Object.hasOwn(ruleKinds,input.kind) || typeof input.value !== "string") return null;
    const kind = input.kind as Kind;
    const value = input.value.trim();
    if (catalogKinds.some(k => k === kind)) {
      const option = catalogs[kind as CatalogKind]?.find(item => item.id === value || item.reference === value);
      if (!option) return null;
      const alternatives: NonNullable<Condition["alternatives"]> = [];
      if (Object.hasOwn(input, "alternatives")) {
        if (!currentRuntime || kind === "member" || !Array.isArray(input.alternatives) || input.alternatives.length > 20) return null;
        for (const item of input.alternatives) {
          const match = catalogs[kind as CatalogKind]?.find(row => row.id === item?.value && row.active !== false);
          if (!match || match.id === option.id || alternatives.some(row => row.value === match.id)) return null;
          alternatives.push({value:match.id,...(match.reference ? {reference:match.reference} : {})});
        }
      }
      conditions.push({kind,value:option.id,...(currentRuntime && option.reference ? {reference:option.reference} : {}),
        ...(alternatives.length ? {alternatives} : {})});
      continue;
    } else if (kind === "single_spend" || kind === "total_spend") {
      if (!/^\d{1,8}(\.\d{1,2})?$/.test(value) || !(Number(value) > 0)) return null;
    } else if (kind === "treatment_count") {
      if (!/^\d{1,5}$/.test(value) || !(Number(value) > 0)) return null;
    } else if (kind === "top_up") {
      if (!currentRuntime || (mode !== "automatic" && mode !== "mixed")) return null;
      const amountRule = parseTopUpAmount({amountMode:input.amountMode,value,maximum:input.maximum});
      if (!amountRule || Object.hasOwn(input,"alternatives")) return null;
      conditions.push({kind,...amountRule});
      continue;
    } else if (kind === "check_in" || kind === "group") {
      // Waiting for a verified catalog and event contract for these conditions.
      return null;
    } else if (value) return null;
    conditions.push({kind,value});
  }
  const checkoutActive = currentRuntime ? mode === "automatic" || mode === "mixed" : r.checkoutActive === true;
  if (currentRuntime && mode === "all_members" && (conditions.length !== 1 || conditions[0].kind !== "line_member")) return null;
  if (checkoutActive && (mode === "manual" || conditions.some(c => ![
    "line_member","product","package","single_spend","member","manual",
    ...(currentRuntime ? ["service","top_up"] : []),
  ].includes(c.kind)))) return null;
  return {mode,logic,conditions,perGrant,dailyCap,monthlyCap,activityCap,validDays,checkoutActive,...(currentRuntime ? {runtimeVersion:2} : {})};
}

export function evaluateRule(rule: Rule, matches: readonly (boolean | null)[]): boolean | null {
  if (matches.length !== rule.conditions.length) return null;
  if (rule.logic === "AND" && matches.includes(false)) return false;
  if (rule.logic === "OR" && matches.includes(true)) return true;
  if (matches.includes(null)) return null;
  return rule.logic === "AND";
}

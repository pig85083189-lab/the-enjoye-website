export const ruleKinds = {
  line_member: "有效 LINE 會員",
  product: "購買指定商品",
  service: "完成指定療程",
  package: "購買指定套票",
  top_up: "購買指定儲值方案",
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
export type Condition = {kind: Kind; value: string};
export type Rule = {
  mode: "manual" | "automatic" | "mixed";
  logic: "AND" | "OR";
  checkoutActive?: boolean;
  conditions: Condition[];
  perGrant: number;
  dailyCap: number;
  monthlyCap: number;
  activityCap: number;
  validDays: number;
};
export const catalogKinds = ["product", "service", "package", "member"] as const;
export type CatalogKind = typeof catalogKinds[number];
export type Catalog = Partial<Record<CatalogKind, { id: string; name: string }[]>>;
export const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const draftRule: Rule = {
  mode: "manual", logic: "AND", conditions: [{kind:"manual",value:""}],
  perGrant: 1, dailyCap: 1, monthlyCap: 1, activityCap: 1, validDays: 30,
};

export function parseRule(input: unknown, catalogs: Catalog): Rule | null {
  if (!input || typeof input !== "object") return null;
  const r = input as Record<string, unknown>;
  const {mode, logic, perGrant, dailyCap, monthlyCap, activityCap, validDays} = r;
  if ((mode !== "manual" && mode !== "automatic" && mode !== "mixed") || (logic !== "AND" && logic !== "OR")) return null;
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
      if (!catalogs[kind as CatalogKind]?.some(option => option.id === value)) return null;
    } else if (kind === "single_spend" || kind === "total_spend") {
      if (!/^\d{1,8}(\.\d{1,2})?$/.test(value) || !(Number(value) > 0)) return null;
    } else if (kind === "treatment_count") {
      if (!/^\d{1,5}$/.test(value) || !(Number(value) > 0)) return null;
    } else if (kind === "top_up" || kind === "check_in" || kind === "group") {
      // Waiting for a verified catalog and event contract for these conditions.
      return null;
    } else if (value) return null;
    conditions.push({kind,value});
  }
  const checkoutActive = r.checkoutActive === true;
  if (checkoutActive && (mode === "manual" || conditions.some(c => ![
    "line_member","product","package","single_spend","member","manual",
  ].includes(c.kind)))) return null;
  return {mode,logic,conditions,perGrant,dailyCap,monthlyCap,activityCap,validDays,checkoutActive};
}

export function evaluateRule(rule: Rule, matches: readonly (boolean | null)[]): boolean | null {
  if (matches.length !== rule.conditions.length) return null;
  if (rule.logic === "AND" && matches.includes(false)) return false;
  if (rule.logic === "OR" && matches.includes(true)) return true;
  if (matches.includes(null)) return null;
  return rule.logic === "AND";
}

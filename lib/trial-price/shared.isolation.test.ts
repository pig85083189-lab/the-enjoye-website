import { describe, expect, it } from "vitest";
import {
  buildTrialPriceStatus,
  parseTrialTotalLimit,
  trialPriceErrorMessage,
} from "./shared";

const base = {
  enabled: true,
  trialPriceMinor: 999,
  originalPriceMinor: 2000,
  totalLimit: 4,
  used: 1,
  remaining: 3,
  alreadyTried: false,
  currentUnitPriceMinor: 2000,
};

describe("trial price status", () => {
  it("eligible when enabled, quota remains, not tried", () => {
    const s = buildTrialPriceStatus(base);
    expect(s.eligible).toBe(true);
    expect(s.applied).toBe(false);
    expect(s.reason).toBe("");
  });
  it("applied when unit price is trial price", () => {
    expect(buildTrialPriceStatus({ ...base, currentUnitPriceMinor: 999 }).applied).toBe(true);
  });
  it("not applied when trial equals original", () => {
    expect(
      buildTrialPriceStatus({ ...base, trialPriceMinor: 2000, currentUnitPriceMinor: 2000 }).applied,
    ).toBe(false);
  });
  it("grey reasons: disabled / tried / no limit / exhausted", () => {
    expect(buildTrialPriceStatus({ ...base, enabled: false }).reason).toContain("尚未開啟");
    expect(buildTrialPriceStatus({ ...base, alreadyTried: true }).reason).toContain("已體驗過");
    expect(buildTrialPriceStatus({ ...base, totalLimit: 0, remaining: 0 }).reason).toContain("尚未設定");
    expect(buildTrialPriceStatus({ ...base, remaining: 0 }).reason).toContain("已用完");
  });
  it("package: eligible with component names, tried component greys out", () => {
    const pkg = {
      ...base,
      isTrialPackage: true,
      componentNames: ["深層釋壓 SPA", "暖陽舒心 SPA"],
    };
    const ok = buildTrialPriceStatus(pkg);
    expect(ok.eligible).toBe(true);
    expect(ok.isTrialPackage).toBe(true);
    expect(ok.componentNames).toEqual(["深層釋壓 SPA", "暖陽舒心 SPA"]);
    const tried = buildTrialPriceStatus({
      ...pkg,
      alreadyTried: true,
      triedComponentNames: ["深層釋壓 SPA"],
    });
    expect(tried.eligible).toBe(false);
    expect(tried.reason).toContain("深層釋壓 SPA");
    expect(tried.reason).toContain("只能原價");
  });
  it("package: invalid components grey out before quota", () => {
    const s = buildTrialPriceStatus({
      ...base,
      isTrialPackage: true,
      componentNames: ["深層釋壓 SPA"],
      componentsInvalid: true,
    });
    expect(s.eligible).toBe(false);
    expect(s.reason).toContain("包含的課程設定不完整");
  });
});

describe("trial price errors", () => {
  it("maps database codes to plain messages", () => {
    expect(trialPriceErrorMessage("duplicate key", "23505")).toContain("先不要重複收款");
    expect(trialPriceErrorMessage("duplicate key", "23505")).not.toContain("重新整理");
    expect(trialPriceErrorMessage("trial_price_quota_exhausted")).toContain("已用完");
    expect(trialPriceErrorMessage("trial_price_already_tried")).toContain("已體驗過");
    expect(trialPriceErrorMessage("trial_price_not_available")).toContain("已關閉");
    expect(trialPriceErrorMessage("trial_price_amount_mismatch")).toContain("不符");
    expect(trialPriceErrorMessage("trial_package_components_invalid")).toContain("包含的課程設定不完整");
  });
  it("missing repair RPC (PGRST202) fails closed with run-SQL message", () => {
    expect(
      trialPriceErrorMessage(
        "Could not find the function public.settle_checkout_with_trial(p_actor_auth_user_id, p_checkout_app_id, p_expected_updated_at, p_service_id) in the schema cache",
        "PGRST202",
      ),
    ).toContain("修復尚未完成");
    expect(trialPriceErrorMessage("anything", "PGRST202")).toContain("先不要收款");
  });
  it("permission errors explain identity/role/location, not just 沒有權限", () => {
    expect(trialPriceErrorMessage("trial_checkout_actor_not_authorized")).toContain("員工身分或角色");
    const msg = trialPriceErrorMessage("沒有權限結帳");
    expect(msg).toContain("登入帳號");
    expect(msg).toContain("分店範圍");
    expect(msg).not.toBe("沒有權限結帳");
  });
  it("parses total limit", () => {
    expect(parseTrialTotalLimit(4)).toBe(4);
    expect(parseTrialTotalLimit("4")).toBe(4);
    expect(parseTrialTotalLimit(-1)).toBeNull();
    expect(parseTrialTotalLimit(1.5)).toBeNull();
    expect(parseTrialTotalLimit("x")).toBeNull();
  });
});

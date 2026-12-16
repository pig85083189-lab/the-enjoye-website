// @vitest-environment node
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LineAutomationCard } from "@/features/line/automations/LineAutomationCard";
import {
  LINE_AUTOMATION_CATALOG,
  lineAutomationById,
} from "@/lib/line/automations/catalog";
import { createDefaultLineAutomationDraft } from "@/lib/line/automations/draft";
import { LINE_AUTOMATION_SEND_OPEN } from "@/lib/line/automations/production-safe-flags";
import {
  lineAutomationStatusLabel,
  previewLineAutomationTemplate,
  renderLineAutomationTemplate,
  unresolvedTemplateTokens,
} from "@/lib/line/automations/template-variables";

const FOUR = [
  "birthday_greeting",
  "holiday_greeting",
  "satisfaction_survey",
  "coupon_expiry",
] as const;

describe("four customer-care automations setup defaults", () => {
  it("keeps the legacy send flag closed; all five have gated senders", () => {
    // LINE_AUTOMATION_SEND_OPEN is the legacy phase-3 flag and stays
    // false; real sending is gated per sender by env + rule switch.
    expect(LINE_AUTOMATION_SEND_OPEN).toBe(false);
    for (const definition of LINE_AUTOMATION_CATALOG) {
      expect(definition.sendLive).toBe(true);
    }
  });

  it("defaults every automation off with a usable template and timing", () => {
    for (const id of FOUR) {
      const draft = createDefaultLineAutomationDraft(id);
      expect(draft.enabled).toBe(false);
      expect(draft.template.trim().length).toBeGreaterThan(0);
      expect(draft.selectedTimingIds.length).toBeGreaterThan(0);
      const definition = lineAutomationById(id);
      for (const timingId of draft.selectedTimingIds) {
        expect(definition.timings.map((timing) => timing.id)).toContain(timingId);
      }
      expect(definition.setupHint).toContain("正式發送");
      expect(definition.templateVariables.length).toBeGreaterThan(0);
      // Default templates only use declared variables.
      expect(
        unresolvedTemplateTokens(draft.template, definition.templateVariables),
      ).toEqual([]);
      // No hard-coded store name in defaults (multi-store wording).
      expect(draft.template).not.toContain("THE ENJOYE");
    }
  });

  it("uses non-spammy default timings", () => {
    expect(createDefaultLineAutomationDraft("birthday_greeting").selectedTimingIds).toEqual([
      "birthday_morning",
    ]);
    // One holiday by default: the same template must not blast every festival.
    expect(createDefaultLineAutomationDraft("holiday_greeting").selectedTimingIds).toEqual([
      "cny",
    ]);
    // Ask once after a treatment, not again the next day.
    expect(
      createDefaultLineAutomationDraft("satisfaction_survey").selectedTimingIds,
    ).toEqual(["hours_after_2"]);
    expect(createDefaultLineAutomationDraft("coupon_expiry").selectedTimingIds).toEqual([
      "days_before_7",
      "days_before_1",
    ]);
  });

  it("labels status honestly: on-but-not-sending is not 'already sending'", () => {
    expect(lineAutomationStatusLabel({ enabled: false, sendLive: false })).toBe("未開啟");
    expect(lineAutomationStatusLabel({ enabled: true, sendLive: false })).toBe(
      "已開啟（尚未發送）",
    );
    expect(lineAutomationStatusLabel({ enabled: true, sendLive: true })).toBe("已開啟");

    const definition = lineAutomationById("birthday_greeting");
    const on = renderToStaticMarkup(
      createElement(LineAutomationCard, {
        definition,
        draft: { ...createDefaultLineAutomationDraft("birthday_greeting"), enabled: true },
        onToggle: () => undefined,
        onOpenSettings: () => undefined,
      }),
    );
    expect(on).toContain("已開啟");
    expect(on).not.toContain("尚未發送");
    expect(on).toContain("生日當天早上 10:00");
    expect(on).not.toContain("尚未啟用");

    const off = renderToStaticMarkup(
      createElement(LineAutomationCard, {
        definition,
        draft: createDefaultLineAutomationDraft("birthday_greeting"),
        onToggle: () => undefined,
        onOpenSettings: () => undefined,
      }),
    );
    expect(off).toContain("未開啟");
  });

  it("renders variables, drops missing-value lines, flags unknown tokens", () => {
    const definition = lineAutomationById("coupon_expiry");
    const preview = previewLineAutomationTemplate(
      definition,
      definition.demoTemplate,
      "THE ENJOYE",
    );
    expect(preview).toContain("小美您好");
    expect(preview).toContain("到期日：2027-01-31");
    expect(preview).not.toContain("{{");

    const missing = renderLineAutomationTemplate(
      definition.demoTemplate,
      definition.templateVariables,
      { "{{顧客姓名}}": "小美", "{{店名}}": "THE ENJOYE" },
    );
    expect(missing).not.toContain("到期日");
    expect(missing).not.toContain("{{");

    expect(
      unresolvedTemplateTokens("hi {{未知變數}} {{顧客姓名}}", definition.templateVariables),
    ).toEqual(["{{未知變數}}"]);
  });
});

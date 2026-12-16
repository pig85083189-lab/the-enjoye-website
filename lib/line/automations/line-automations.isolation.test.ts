// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LineAutomationCard } from "@/features/line/automations/LineAutomationCard";
import { LineAutomationRuleEditor } from "@/features/line/automations/LineAutomationRuleEditor";
import { LineAutomationPhonePreview } from "@/features/line/automations/LineAutomationPhonePreview";
import { LineAutomationMonthlyStats } from "@/features/line/automations/LineAutomationStats";
import { LineAppointmentReminderDryRunCard } from "@/features/line/automations/LineAppointmentReminderDryRunCard";
import { LineTestPushAcceptanceCard } from "@/features/line/automations/LineTestPushAcceptanceCard";
import { LineTestPushPrepCard } from "@/features/line/automations/LineTestPushPrepCard";
import { LineAppointmentReminderPlanCard } from "@/features/line/automations/LineAppointmentReminderPlanCard";
import { LineDeliveryMockWorkerCard } from "@/features/line/automations/LineDeliveryMockWorkerCard";
import { LineDeliveryRecordsCard } from "@/features/line/automations/LineDeliveryRecordsCard";
import { LineOwnerSelfReminderCard } from "@/features/line/automations/LineOwnerSelfReminderCard";
import { canShowLineAutomations, LINE_AUTOMATION_ROLES } from "@/lib/line/automations/access";
import { LINE_AUTOMATION_CATALOG, LINE_AUTOMATION_TABS } from "@/lib/line/automations/catalog";
import {
  LINE_AUTOMATION_EMPTY_STAT,
  LINE_AUTOMATION_FLAG_CLOSED,
  LINE_AUTOMATION_LOCAL_ONLY_BADGE,
  LINE_AUTOMATION_NOT_LIVE_HINT,
  LINE_AUTOMATION_PREVIEW_MODE_LABEL,
  LINE_AUTOMATION_REMINDER_DEV_HINT,
  LINE_AUTOMATION_SAVE_LABEL,
  LINE_AUTOMATION_STATS_EMPTY_HINT,
  LINE_OWNER_SELF_DISABLED_HINT,
  LINE_OWNER_SELF_GRANT_LABEL,
  LINE_OWNER_SELF_TITLE,
} from "@/lib/line/automations/copy";
import {
  LINE_AUTOMATION_KILL_SWITCH,
  LINE_AUTOMATION_SEND_OPEN,
  LINE_OWNER_SELF_GRANT_PERSIST_OPEN,
  LINE_OWNER_SELF_PUSH_OPEN,
} from "@/lib/line/automations/production-safe-flags";
import {
  addLineAutomationCustomTiming,
  allLineAutomationsDefaultOff,
  applyLineAutomationEditor,
  createDefaultLineAutomationDrafts,
  createEmptyLineAutomationStats,
  formatLineAutomationStat,
  resetLineAutomationDraftsOnOrganizationChange,
  setLineAutomationEnabled,
} from "@/lib/line/automations/draft";
import { STAFF_LINE_ROLES } from "@/lib/staff/staff-role-page-access";
import { ORG_ENJOYE_ID, ORG_LUMIERE_ID } from "@/lib/tenant/constants";

const ROOT = process.cwd();

function source(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

const AUTOMATION_FILES = [
  "app/staff/(app)/line/automations/page.tsx",
  "app/staff/(app)/line/automations/history/page.tsx",
  "app/staff/(app)/line/automations/lab/page.tsx",
  "app/staff/(app)/line/layout.tsx",
  "features/line/automations/LineAutomationsWorkspace.tsx",
  "features/line/automations/LineAutomationHistoryWorkspace.tsx",
  "features/line/automations/LineAutomationLabWorkspace.tsx",
  "features/line/automations/LineAutomationCard.tsx",
  "features/line/automations/LineAutomationRuleEditor.tsx",
  "features/line/automations/LineAutomationPhonePreview.tsx",
  "features/line/automations/LineAutomationStats.tsx",
  "features/line/automations/LineAutomationSwitch.tsx",
  "features/line/automations/LineOwnerSelfReminderCard.tsx",
  "features/line/automations/LineAppointmentReminderPlanCard.tsx",
  "features/line/automations/LineAppointmentReminderDryRunCard.tsx",
  "features/line/automations/LineTestPushPrepCard.tsx",
  "features/line/automations/LineTestPushAcceptanceCard.tsx",
  "features/line/automations/LineCustomerBindingsCard.tsx",
  "features/line/automations/LineDeliveryRecordsCard.tsx",
  "features/line/automations/LineDeliveryMockWorkerCard.tsx",
  "lib/line/automations/access.ts",
  "lib/line/automations/actions.ts",
  "lib/line/automations/catalog.ts",
  "lib/line/automations/copy.ts",
  "lib/line/automations/draft.ts",
  "lib/line/automations/production-safe-flags.ts",
  "lib/line/automations/rules.ts",
  "lib/line/automations/types.ts",
] as const;

describe("LINE automation catalog and draft defaults", () => {
  it("defines five automations and keeps every send switch off", () => {
    expect(LINE_AUTOMATION_CATALOG.map((item) => item.id)).toEqual([
      "appointment_reminder",
      "birthday_greeting",
      "holiday_greeting",
      "satisfaction_survey",
      "coupon_expiry",
    ]);
    const drafts = createDefaultLineAutomationDrafts();
    expect(allLineAutomationsDefaultOff(drafts)).toBe(true);
    expect(Object.values(drafts).every((row) => row.enabled === false)).toBe(true);
  });

  it("resets local drafts when the organization changes", () => {
    const enabled = setLineAutomationEnabled(
      createDefaultLineAutomationDrafts(),
      "appointment_reminder",
      true,
    );
    expect(enabled.appointment_reminder.enabled).toBe(true);
    const sameOrg = resetLineAutomationDraftsOnOrganizationChange({
      previousOrganizationId: ORG_ENJOYE_ID,
      nextOrganizationId: ORG_ENJOYE_ID,
      drafts: enabled,
    });
    expect(sameOrg.reset).toBe(false);
    expect(sameOrg.drafts.appointment_reminder.enabled).toBe(true);
    const switched = resetLineAutomationDraftsOnOrganizationChange({
      previousOrganizationId: ORG_ENJOYE_ID,
      nextOrganizationId: ORG_LUMIERE_ID,
      drafts: enabled,
    });
    expect(switched.reset).toBe(true);
    expect(allLineAutomationsDefaultOff(switched.drafts)).toBe(true);
  });

  it("keeps custom timings local and never invents monthly stats", () => {
    const drafts = createDefaultLineAutomationDrafts();
    const withCustom = addLineAutomationCustomTiming(
      drafts.appointment_reminder,
      "預約前6小時",
    );
    const applied = applyLineAutomationEditor(drafts, {
      ...withCustom,
      template: "本機預覽文字",
    });
    expect(applied.appointment_reminder.customTimings).toHaveLength(1);
    expect(applied.appointment_reminder.template).toBe("本機預覽文字");
    const stats = createEmptyLineAutomationStats();
    expect(stats).toEqual({
      sentThisMonth: null,
      plannedThisMonth: null,
      successRate: null,
      pendingTasks: null,
    });
    expect(formatLineAutomationStat(null)).toBe(LINE_AUTOMATION_EMPTY_STAT);
  });
});

describe("LINE automation access and page wiring", () => {
  it("is Owner-only and reuses the staff role page gate", () => {
    expect(LINE_AUTOMATION_ROLES).toEqual(["OWNER"]);
    expect(STAFF_LINE_ROLES).toEqual(["OWNER"]);
    expect(canShowLineAutomations({ role: "OWNER", isActive: true })).toBe(true);
    for (const role of ["MANAGER", "STAFF", "RECEPTIONIST", "ACCOUNTANT"] as const) {
      expect(canShowLineAutomations({ role, isActive: true })).toBe(false);
    }
    expect(canShowLineAutomations({ role: "OWNER", isActive: false })).toBe(false);
    expect(source("app/staff/(app)/line/layout.tsx")).toMatch(/STAFF_LINE_ROLES/);
    expect(source("app/staff/(app)/line/automations/page.tsx")).toMatch(
      /LineAutomationsWorkspace/,
    );
    expect(source("app/staff/(app)/line/automations/history/page.tsx")).toMatch(
      /LineAutomationHistoryWorkspace/,
    );
    expect(source("features/line/automations/LineAutomationHistoryWorkspace.tsx")).toMatch(
      /canShowLineAutomations/,
    );
    expect(source("features/line/automations/LineAutomationsWorkspace.tsx")).toMatch(
      /\/staff\/line\/automations\/history/,
    );
    expect(source("features/line/automations/LineAutomationsWorkspace.tsx")).not.toMatch(/setView/);
  });

  it("renders default-off cards, empty stats, and a phone preview", () => {
    const definition = LINE_AUTOMATION_CATALOG[0];
    const draft = createDefaultLineAutomationDrafts()[definition.id];
    const card = renderToStaticMarkup(
      createElement(LineAutomationCard, {
        definition,
        draft,
        onToggle: () => undefined,
        onOpenSettings: () => undefined,
      }),
    );
    expect(card).toContain(definition.title);
    expect(card).toContain(definition.description);
    expect(card).toContain(LINE_AUTOMATION_LOCAL_ONLY_BADGE);
    expect(card).toContain('data-checked="false"');
    expect(card).not.toMatch(
      /<button[^>]*data-line-automation-switch="true"[^>]*\sdisabled[\s>]|<button[^>]*\sdisabled[\s>][^>]*data-line-automation-switch/,
    );
    expect(card).not.toMatch(/預約前1天|建置啟用中|本月已發送/);
    expect(card).not.toMatch(/>28<|>12<|>51</);

    const preview = renderToStaticMarkup(
      createElement(LineAutomationPhonePreview, {
        officialName: "THE ENJOYE",
        templateTitle: definition.previewTitle,
        textBody: definition.demoTemplate,
        quickReplies: definition.quickReplies,
        selectedId: definition.id,
      }),
    );
    expect(preview).toContain("訊息範本預覽");
    expect(preview).toContain("方便前來");
    expect(preview).toContain("不方便，需改期");

    const stats = renderToStaticMarkup(
      createElement(LineAutomationMonthlyStats, {
        stats: createEmptyLineAutomationStats(),
      }),
    );
    expect(stats).toContain(LINE_AUTOMATION_STATS_EMPTY_HINT);
    expect(stats).toContain(LINE_AUTOMATION_EMPTY_STAT);
    expect(stats).not.toContain("+35%");
    expect(LINE_AUTOMATION_TABS.map((tab) => tab.id)).toContain("history");

    const editor = renderToStaticMarkup(
      createElement(LineAutomationRuleEditor, {
        definition,
        draft,
        organizationId: ORG_ENJOYE_ID,
        onClose: () => undefined,
      }),
    );
    expect(editor).toContain("發送時間");
    expect(editor).toContain("訊息範本");
    expect(editor).toContain("訊息範本預覽");
    expect(editor).toContain(LINE_AUTOMATION_PREVIEW_MODE_LABEL);
    expect(editor).toContain(LINE_AUTOMATION_SAVE_LABEL);
    expect(editor).toContain('data-line-automation-save="true"');
    expect(editor).not.toMatch(
      /<button[^>]*data-line-automation-save="true"[^>]*\sdisabled[\s>]|<button[^>]*\sdisabled[\s>][^>]*data-line-automation-save/,
    );
    expect(editor).not.toMatch(
      /<button[^>]*data-line-automation-switch="true"[^>]*\sdisabled[\s>]|<button[^>]*\sdisabled[\s>][^>]*data-line-automation-switch/,
    );
    expect(source("features/line/automations/LineAutomationRuleEditor.tsx")).toMatch(
      /Escape|FOCUSABLE/,
    );

    const plan = renderToStaticMarkup(
      createElement(LineAppointmentReminderPlanCard, { enabled: true }),
    );
    expect(plan).toContain("預約提醒本機排程");
    expect(plan).toContain("data-line-reminder-status=\"planned\"");
    expect(plan).not.toMatch(/cust-|U[0-9a-f]{32}/i);

    const dryRun = renderToStaticMarkup(createElement(LineAppointmentReminderDryRunCard));
    expect(dryRun).toContain("模擬模式，不會發送 LINE");
    expect(dryRun).toContain("未發送任何真實 LINE 訊息");
    expect(dryRun).toContain("data-line-dry-run-sent=\"false\"");
    expect(dryRun).toContain("模擬完成（未發送 LINE）");

    const prep = renderToStaticMarkup(createElement(LineTestPushPrepCard));
    expect(prep).toContain("測試 LINE 單次發送準備");
    expect(prep).toContain("發送按鈕已停用");
    expect(prep).toContain("data-line-test-push-send-open=\"false\"");
    expect(prep).toMatch(/disabled[^>]*data-line-test-push-send|data-line-test-push-send[^>]*disabled/);

    const accept = renderToStaticMarkup(createElement(LineTestPushAcceptanceCard));
    expect(accept).toContain("Preview 綁定與單次發送安全驗收");
    expect(accept).toContain("未知則不通過");
    expect(accept).toContain('data-line-preview-bind="unknown"');
    expect(accept).toContain('data-line-preview-schema="unknown"');
    expect(accept).toContain('data-line-test-push-send-open="false"');
    expect(accept).toMatch(
      /disabled[^>]*data-line-test-push-accept-send|data-line-test-push-accept-send[^>]*disabled/,
    );

    const records = renderToStaticMarkup(
      createElement(LineDeliveryRecordsCard, { organizationId: ORG_ENJOYE_ID }),
    );
    expect(records).toContain("發送任務紀錄");
    expect(records).toContain("Mock 接受不代表真實 LINE 已送達");
    expect(records).toContain('data-line-delivery-sent="false"');
    expect(records).not.toMatch(/U[A-Za-z0-9]{32}|channel_secret|line_user_id/);

    const worker = renderToStaticMarkup(
      createElement(LineDeliveryMockWorkerCard, { organizationId: ORG_ENJOYE_ID }),
    );
    expect(worker).toContain("Mock 發送 Worker");
    expect(worker).toContain("Mock 模式，不會發送 LINE");
    expect(worker).toContain("未發送任何真實 LINE 訊息");
    expect(worker).toContain('data-line-delivery-sent="false"');
  });
});

describe("LINE automation safety", () => {
  it("does not call LINE send APIs or open the send flag", () => {
    const joined = AUTOMATION_FILES.map((file) => source(file)).join("\n");
    expect(joined).toMatch(/尚未正式啟用|不會發送 LINE 訊息/);
    expect(joined).toContain(LINE_AUTOMATION_NOT_LIVE_HINT);
    expect(joined).not.toMatch(/api\.line\.me|\/v2\/bot\/message/);
    expect(joined).not.toMatch(/sendLineBroadcastAction|sendLineTestPushAction/);
    expect(joined).not.toMatch(/multicast|LINE_BROADCAST_SEND_OPEN|LINE_TEST_PUSH_OPEN/);
    expect(joined).not.toMatch(/createServiceRoleClient|SUPABASE_SERVICE_ROLE_KEY/);
    expect(joined).not.toMatch(/localStorage|indexedDB/);
    expect(source("features/line/automations/LineAutomationsWorkspace.tsx")).toMatch(
      /loadLineAutomationRules|saveLineAutomationRule|setLineAutomationEnabled|shouldApplyLineAutomationClientResult/,
    );
    expect(source("features/line/automations/LineAutomationsWorkspace.tsx")).not.toMatch(
      /loadLineOfficialAccountAction|loadLineBroadcastPrepareAction|LineTestPush|DryRun|OwnerSelf|PlanCard/,
    );
    expect(source("features/line/automations/LineAutomationLabWorkspace.tsx")).toMatch(
      /LineTestPushPrepCard|LineAppointmentReminderDryRunCard|LineOwnerSelfReminderCard|LineDeliveryMockWorkerCard/,
    );
    expect(source("features/line/automations/LineAutomationHistoryWorkspace.tsx")).toMatch(
      /LineDeliveryRecordsCard/,
    );
    expect(source("features/line/automations/LineAutomationRuleEditor.tsx")).toMatch(
      /saveLineAutomationRule|data-line-automation-save/,
    );
    expect(source("app/staff/(app)/line/automations/lab/page.tsx")).toMatch(/LineAutomationLabWorkspace/);
    expect(source("app/staff/(app)/line/automations/history/page.tsx")).toMatch(
      /LineAutomationHistoryWorkspace/,
    );
    expect(source("app/staff/(app)/line/page.tsx")).toMatch(/LineBroadcastCenter/);
    expect(source("app/staff/(app)/line/page.tsx")).not.toMatch(/redirect/);
  });

  it("keeps Production automations UI closed and free of Preview TEST runtime", () => {
    expect(LINE_AUTOMATION_SEND_OPEN).toBe(false);
    expect(LINE_OWNER_SELF_PUSH_OPEN).toBe(false);
    expect(LINE_AUTOMATION_KILL_SWITCH).toBe(false);
    expect(LINE_OWNER_SELF_GRANT_PERSIST_OPEN).toBe(false);

    const joined = AUTOMATION_FILES.map((file) => source(file)).join("\n");
    expect(joined).toContain(LINE_AUTOMATION_REMINDER_DEV_HINT);
    expect(joined).toContain(LINE_OWNER_SELF_TITLE);
    expect(joined).not.toMatch(/bfzquejrtgqzzarhkiya/);
    expect(joined).not.toMatch(/appointment-reminder-actions|appointment-reminder-owner-self-persist/);
    expect(joined).not.toMatch(/appointment-reminder-owner-self-preview|arm_line_owner_self/);
    expect(joined).not.toMatch(/grant_line_owner_self_reminder|issue_line_owner_self_reminder/);
    expect(joined).not.toMatch(/loadAppointmentReminderWorkspaceAction|prepareOwnerSelfReminderGrantAction/);
    expect(joined).not.toMatch(/loadOwnerSelfReminderViewAction|evaluateOwnerSelfReminderPushAction/);
    expect(source("lib/line/line-flag.ts")).toMatch(/LINE_BROADCAST_SEND_OPEN = false/);

    const panel = renderToStaticMarkup(createElement(LineOwnerSelfReminderCard));
    expect(panel).toContain(LINE_OWNER_SELF_TITLE);
    expect(panel).toContain(LINE_OWNER_SELF_DISABLED_HINT);
    expect(panel).toContain(LINE_OWNER_SELF_GRANT_LABEL);
    expect(panel).toContain(LINE_AUTOMATION_FLAG_CLOSED);
    expect(panel).toMatch(/data-line-owner-self-persist-open="false"/);
    expect(panel).toMatch(/disabled[^>]*data-line-owner-self-intent="grant"|data-line-owner-self-intent="grant"[^>]*disabled/);
    expect(panel).toMatch(/disabled[^>]*data-line-owner-self-intent="issue"|data-line-owner-self-intent="issue"[^>]*disabled/);
    expect(panel).toMatch(/disabled[^>]*data-line-owner-self-intent="revoke"|data-line-owner-self-intent="revoke"[^>]*disabled/);
    expect(panel).toMatch(/disabled[^>]*data-line-owner-self-check|data-line-owner-self-check[^>]*disabled/);
    expect(source("features/line/automations/LineOwnerSelfReminderCard.tsx")).not.toMatch(
      /onClick|useEffect|createClient|\.rpc\(/,
    );
  });
});

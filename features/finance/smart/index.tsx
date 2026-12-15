"use client";

/**
 * Finance Smart Center UI entry points.
 * Each page accepts the existing FinanceWorkspaceContext plus optional
 * analytics/settings payloads (undefined = auto-fetch contract routes,
 * null = unavailable). Optional allRefunds unlocks preset/YoY/annual
 * refund-complete calculations beyond ctx.range.
 */
export { OverviewSmart } from "./OverviewSmart";
export { IncomeSmart } from "./IncomeSmart";
export { ExpensesSmart, type ExpensesSmartProps } from "./ExpensesSmart";
export { ReportsSmart } from "./ReportsSmart";
export { SmartSettingsPanel, type SmartSettingsSection } from "./settings-panel";
export {
  fetchSmartAnalytics,
  fetchSmartSettings,
  postSmartSettingsAction,
  useSmartAnalytics,
  useSmartSettings,
  SMART_SQL_NEEDED_MESSAGE,
} from "./smart-client";
export type { SmartPageProps } from "./shared";

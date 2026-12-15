"use client";

/**
 * 營運報表 2.0 entry (formerly 月報表 Smart six tabs).
 * Implementation lives in OpsReport.tsx: 總覽 + 十入口.
 */
import { OpsReport } from "./OpsReport";
import type { SmartPageProps } from "./shared";

export function ReportsSmart(props: SmartPageProps) {
  return <OpsReport {...props} />;
}

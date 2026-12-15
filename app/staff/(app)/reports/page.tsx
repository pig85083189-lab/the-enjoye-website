import { redirect } from "next/navigation";

/**
 * Legacy 營運報表 route.
 *
 * The old page (features/reports/ReportsPageClient) only aggregated
 * browser-local stores (lib/commerce/transaction-store localStorage),
 * so formal Finance transactions never appeared and it showed NT$0.
 * The canonical 營運報表 is the Finance 營運報表 2.0 at
 * /staff/finance/reports, gated server-side by the finance layout
 * (OWNER / MANAGER / ACCOUNTANT — same roles the old page allowed,
 * so this redirect does not widen access for STAFF).
 */
export default function LegacyReportsPage() {
  redirect("/staff/finance/reports");
}

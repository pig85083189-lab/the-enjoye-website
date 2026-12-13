import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { LeaveManagementCalendar } from "@/features/staff/LeaveManagementCalendar";

export const dynamic = "force-dynamic";

export default async function LeaveManagementPage() {
  const auth = await getAuthenticatedStaffMembership();
  if (auth.status !== "ok") redirect("/staff/login");
  const membership = auth.membership;
  if (!["OWNER", "MANAGER", "ADMIN"].includes(membership.role)) {
    return (
      <main style={{ padding: 32, display: "grid", gap: 16 }}>
        <p>排休管理是店長查看全員休假的功能，您的帳號沒有這個權限。自己的休假請到「我的排休」申請與查看。</p>
        <p style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <Link href="/staff/my-leave">前往我的排休</Link>
          <Link href="/staff/calendar">返回行事曆</Link>
        </p>
      </main>
    );
  }
  const locationId = membership.locationIds[0];
  if (!locationId) return <main style={{padding:32}}>尚未授權任何分店，無法查看休假管理。</main>;
  return <LeaveManagementCalendar locationId={locationId} />;
}

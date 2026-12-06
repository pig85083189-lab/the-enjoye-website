import { notFound } from "next/navigation";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import PackageAcceptance from "./PackageAcceptance";

export default async function Page() {
  const auth = await getAuthenticatedStaffMembership({ organizationId: "org-the-enjoye" });
  if (auth.status !== "ok" || !auth.membership.isActive || !["OWNER", "MANAGER"].includes(auth.membership.role)) notFound();
  return <PackageAcceptance />;
}

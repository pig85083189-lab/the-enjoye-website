import type { ReactNode } from "react";
import { StaffRolePageLayout } from "@/lib/staff/StaffRolePageLayout";
import { STAFF_PRODUCT_CHECKOUT_ROLES } from "@/lib/staff/staff-role-page-access";

export default async function ProductCheckoutLayout({ children }: { children: ReactNode }) {
  return <StaffRolePageLayout allowedRoles={STAFF_PRODUCT_CHECKOUT_ROLES}>{children}</StaffRolePageLayout>;
}

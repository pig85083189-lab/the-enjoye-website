import { StaffRolePageLayout } from "@/lib/staff/StaffRolePageLayout";
import { STAFF_SETTINGS_ROLES } from "@/lib/staff/staff-role-page-access";
import MemberCareWorkspace from "./MemberCareWorkspace";
export const dynamic="force-dynamic";
export default function Page(){return <StaffRolePageLayout allowedRoles={STAFF_SETTINGS_ROLES}><MemberCareWorkspace/></StaffRolePageLayout>}

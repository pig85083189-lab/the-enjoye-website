import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { CONSULTATION_STAFF_ORG } from "./server";

export async function readConsultationRoster(membershipId?: string) {
  const authDb = createServiceRoleClient();
  if (!authDb) throw new Error("Staff roster unavailable");

  // A consultation can only be assigned to an active staff account that can sign in.
  let query = authDb.from("staff_auth_memberships")
    .select("id,display_name,role")
    .eq("organization_id", CONSULTATION_STAFF_ORG)
    .eq("is_active", true)
    .not("auth_user_id", "is", null)
    .in("role", ["OWNER", "MANAGER", "STAFF"]);
  if (membershipId !== undefined) query = query.eq("id", membershipId);
  const { data, error } = await query.order("display_name");
  if (error) throw error;
  return data ?? [];
}

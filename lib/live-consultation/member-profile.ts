import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CONSULTATION_STAFF_ORG } from "./server";

export async function readConsultationCustomer(
  db: SupabaseClient,
  organizationId: string,
  hash: string,
  finance: boolean,
) {
  const bindingColumns = "customer_uuid,status,unbound_at" + (finance ? ",blocked_at" : "");
  const [owners, bindings] = await Promise.all([
    db.from("member_line_customer_links").select("customer_id,verified_at")
      .eq("organization_id", organizationId).eq("line_subject_hash", hash).limit(2),
    db.from("line_customer_bindings").select(bindingColumns)
      .eq("organization_id", CONSULTATION_STAFF_ORG).eq("line_user_id_hash", hash).limit(51),
  ]);
  if (owners.error || bindings.error) throw new Error("LINE identity unavailable");
  if (owners.data.length > 1 || bindings.data.length > 50) return { status: "invalid" } as const;

  const owner = owners.data[0];
  const legacy = bindings.data as unknown as {
    customer_uuid: string | null;
    status: string | null;
    unbound_at: string | null;
    blocked_at?: string | null;
  }[];
  if (legacy.some(binding =>
    binding.unbound_at || binding.blocked_at || binding.status === "unbound" ||
    binding.status === "blocked" ||
    (owner && binding.customer_uuid && binding.customer_uuid !== owner.customer_id)
  )) return { status: "invalid" } as const;
  if (!owner) return { status: "missing" } as const;
  if (!owner.verified_at) return { status: "invalid" } as const;

  const [reverse, customer] = await Promise.all([
    db.from("member_line_customer_links").select("line_subject_hash")
      .eq("organization_id", organizationId).eq("customer_id", owner.customer_id).limit(2),
    db.from("customers").select("id,full_name,preferred_name,phone,last_visit_date")
      .eq("organization_id", organizationId).eq("id", owner.customer_id)
      .eq("status", "ACTIVE").maybeSingle(),
  ]);
  if (reverse.error || customer.error) throw new Error("Customer identity unavailable");
  if (reverse.data.length !== 1 || reverse.data[0].line_subject_hash !== hash || !customer.data) {
    return { status: "invalid" } as const;
  }
  return { status: "verified", customer: customer.data } as const;
}

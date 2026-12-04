import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";

const bookingOrg = "f59c48df-68d1-4718-822c-f03e21aa5d9d";
const financeOrg = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
type Db = NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;

export async function readCareBookingSource(db: Db) {
  if (process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/$/, "") !== "https://knccefcxncglgpmvgqlp.supabase.co") throw new Error("care booking source mismatch");
  const booking = createServiceRoleClient();
  if (!booking) throw new Error("care booking source unavailable");
  const observedAt = new Date().toISOString();
  const links = await db.from("member_booking_finance_identity_links")
    .select("booking_customer_id,finance_customer_id")
    .eq("organization_id", financeOrg).eq("booking_organization_id", bookingOrg)
    .is("revoked_at", null).not("verified_at", "is", null).limit(1000);
  if (links.error || links.data.length >= 1000) throw new Error("care identity source incomplete");
  const rows = links.data.filter(l => links.data.filter(x => x.booking_customer_id === l.booking_customer_id).length === 1 && links.data.filter(x => x.finance_customer_id === l.finance_customer_id).length === 1);
  const appointments: {id:string; booking_customer_id:string; starts_at:string}[] = [];
  for (const link of rows) {
    const result = await booking.from("appointments").select("id,customer_id,starts_at")
      .eq("organization_id", bookingOrg).eq("customer_id", link.booking_customer_id)
      .eq("status", "BOOKED").gt("starts_at", observedAt).limit(1000);
    if (result.error || result.data.length >= 1000) throw new Error("care appointment source incomplete");
    for (const a of result.data) appointments.push({id:a.id,booking_customer_id:a.customer_id,starts_at:a.starts_at});
  }
  return {observedAt, links:rows, appointments};
}

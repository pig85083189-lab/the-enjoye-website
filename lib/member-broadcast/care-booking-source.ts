import "server-only";
import { courseBookingCatalog, COURSE_BOOKING_ORG as bookingOrg } from "@/lib/course-cms/access";
import type { SupabaseClient } from "@supabase/supabase-js";
import { LINE_AUTOMATION_SEND_OPEN } from "@/lib/line/automations/production-safe-flags";

const financeOrg = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
const pageSize = 200;
const hashPattern = /^[a-f0-9]{64}$/;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function readPages<T extends { id: string }>(
  load: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown; count: number | null }>,
) {
  const rows: T[] = [];
  const ids = new Set<string>();
  let expected: number | null = null;
  for (let offset = 0; offset < 5000; offset += pageSize) {
    const result = await load(offset, offset + pageSize - 1);
    if (result.error || !result.data || result.count === null || result.count >= 5000 ||
        (expected !== null && expected !== result.count)) throw new Error("care booking source incomplete");
    expected = result.count;
    for (const row of result.data) {
      if (ids.has(row.id)) throw new Error("care booking source changed during pagination");
      ids.add(row.id);
      rows.push(row);
    }
    if (rows.length === expected) return rows;
    if (result.data.length < pageSize || rows.length > expected) throw new Error("care booking source incomplete");
  }
  throw new Error("care booking source exceeds safe limit");
}

type Pair = { id: string; booking_customer_id: string; finance_customer_id: string; revoked_at: string | null; verified_at: string | null };
type Source = { id: string; source_customer_key: string; finance_booking_customer_id: string; evidence_kind: string; status: string; revoked_at: string | null };
type Link = { id: string; customer_id: string; line_subject_hash: string; verified_at: string | null };
type Binding = { id: string; line_user_id_hash: string; customer_uuid: string | null; status: string; unbound_at: string | null; blocked_at?: string | null };
type Treatment = { id: string; customer_id: string; suggested_date: string | null };
type Appointment = { id: string; customer_id: string; starts_at: string };

export function resolveCareBookingIdentities(
  pairs: Pair[], sources: Source[], bookingLinks: Link[], financeLinks: Link[],
  bookingBindings: Binding[], financeBindings: Binding[],
) {
  const activePairs = pairs.filter(p => !p.revoked_at && p.verified_at);
  const activeSources = sources.filter(s => !s.revoked_at && s.status === "ACTIVE" && s.evidence_kind === "LINE_VERIFIED_SESSION");
  const ids = new Set([...pairs.map(p => p.booking_customer_id), ...sources.map(s => s.source_customer_key)].filter(id => uuidPattern.test(id)));
  const mappings: { booking_id: string; finance_id: string; subject_hash: string; match_kind: string }[] = [];
  const diagnostics = { unmapped: 0, conflicting: 0, unverifiedOrRevoked: 0 };

  const validLink = (rows: Link[], bindings: Binding[], customer: string) => {
    const owned = rows.filter(l => l.customer_id === customer);
    if (owned.length !== 1 || !owned[0].verified_at || !hashPattern.test(owned[0].line_subject_hash)) return null;
    const hash = owned[0].line_subject_hash;
    if (rows.filter(l => l.line_subject_hash === hash).length !== 1) return null;
    if (bindings.some(b => b.line_user_id_hash === hash &&
      (b.unbound_at || b.blocked_at || b.status === "blocked" || b.status === "unbound" ||
       (b.customer_uuid && b.customer_uuid !== customer)))) return null;
    return hash;
  };

  for (const bookingId of ids) {
    const allPrimary = pairs.filter(p => p.booking_customer_id === bookingId);
    const primary = activePairs.filter(p => p.booking_customer_id === bookingId);
    const source = activeSources.filter(s => s.source_customer_key === bookingId);
    if (primary.length > 1 || (!allPrimary.length && source.length > 1)) { diagnostics.conflicting++; continue; }
    const financeId = primary[0]?.finance_customer_id ?? (!allPrimary.length ? source[0]?.finance_booking_customer_id : null);
    if (!financeId) { if (allPrimary.length) diagnostics.unverifiedOrRevoked++; else diagnostics.unmapped++; continue; }
    if (primary.length
      ? activePairs.filter(p => p.finance_customer_id === financeId).length !== 1
      : pairs.some(p => p.finance_customer_id === financeId) ||
        activeSources.filter(s => s.finance_booking_customer_id === financeId).length !== 1) {
      diagnostics.conflicting++;
      continue;
    }
    const bookingHash = validLink(bookingLinks, bookingBindings, bookingId);
    const financeHash = validLink(financeLinks, financeBindings, financeId);
    if (!bookingHash || bookingHash !== financeHash) { diagnostics.unverifiedOrRevoked++; continue; }
    mappings.push({ booking_id: bookingId, finance_id: financeId, subject_hash: bookingHash, match_kind: primary.length ? "confirmed" : "session" });
  }
  diagnostics.unmapped += bookingLinks.filter(l => l.verified_at && !ids.has(l.customer_id)).length;
  return { mappings, diagnostics };
}

export async function readCareBookingSource(db: SupabaseClient, observedAt: string) {
  // The existing catalog client pins the official booking host and server credential.
  const booking = courseBookingCatalog();
  if (!booking) throw new Error("care booking source unavailable");

  const [pairs, sources, bookingLinks, financeLinks, bookingBindings, financeBindings, line] = await Promise.all([
    readPages<Pair>((from, to) => db.from("member_booking_finance_identity_links")
      .select("id,booking_customer_id,finance_customer_id,revoked_at,verified_at", { count: "exact" })
      .eq("organization_id", financeOrg).eq("booking_organization_id", bookingOrg).order("id").range(from, to)),
    readPages<Source>((from, to) => db.from("booking_source_customer_links")
      .select("id,source_customer_key,finance_booking_customer_id,evidence_kind,status,revoked_at", { count: "exact" })
      .eq("organization_id", financeOrg).order("id").range(from, to)),
    readPages<Link>((from, to) => booking.from("member_line_customer_links")
      .select("id,customer_id,line_subject_hash,verified_at", { count: "exact" }).eq("organization_id", bookingOrg).order("id").range(from, to)),
    readPages<Link>((from, to) => db.from("member_line_customer_links")
      .select("id,customer_id,line_subject_hash,verified_at", { count: "exact" }).eq("organization_id", financeOrg).order("id").range(from, to)),
    readPages<Binding>((from, to) => booking.from("line_customer_bindings")
      .select("id,line_user_id_hash,customer_uuid,status,unbound_at", { count: "exact" }).eq("organization_id", "org-the-enjoye").order("id").range(from, to)),
    readPages<Binding>((from, to) => db.from("line_customer_bindings")
      .select("id,line_user_id_hash,customer_uuid,status,unbound_at,blocked_at", { count: "exact" }).eq("organization_id", "org-the-enjoye").order("id").range(from, to)),
    booking.from("line_automation_rules").select("automation_id")
      .eq("organization_id", "org-the-enjoye").eq("enabled", true)
      .or("automation_type.eq.appointment_reminder,automation_id.eq.appointment_reminder").limit(1),
  ]);
  if (line.error || !line.data) throw new Error("care LINE ownership unavailable");
  const { mappings, diagnostics } = resolveCareBookingIdentities(pairs, sources, bookingLinks, financeLinks, bookingBindings, financeBindings);
  const appointments: Appointment[] = [];
  const treatments: Treatment[] = [];
  for (let offset = 0; offset < mappings.length; offset += 100) {
    const customers = mappings.slice(offset, offset + 100).map(m => m.booking_id);
    const [booked, completed] = await Promise.all([
      readPages<Appointment>((from, to) => booking.from("appointments")
        .select("id,customer_id,starts_at", { count: "exact" }).eq("organization_id", bookingOrg)
        .in("customer_id", customers).eq("status", "BOOKED").gt("starts_at", observedAt)
        .order("id").range(from, to)),
      readPages<Treatment>((from, to) => booking.from("treatments")
        .select("id,customer_id,suggested_date:follow_up->>suggestedDate", { count: "exact" })
        .eq("organization_id", bookingOrg).in("customer_id", customers).eq("status", "COMPLETED")
        .not("completed_at", "is", null).lte("completed_at", observedAt)
        .order("completed_at", { ascending: false }).order("id").range(from, to)),
    ]);
    appointments.push(...booked);
    const latest = new Map<string, Treatment>();
    for (const treatment of completed) {
      if (!latest.has(treatment.customer_id)) latest.set(treatment.customer_id, treatment);
    }
    for (const row of latest.values()) {
      if (row.suggested_date && /^\d{4}-\d{2}-\d{2}$/.test(row.suggested_date)) treatments.push(row);
    }
  }
  return { mappings, appointments, treatments, lineActive: LINE_AUTOMATION_SEND_OPEN && line.data.length > 0, diagnostics };
}

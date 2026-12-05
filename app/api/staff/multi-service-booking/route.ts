import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { canCreateAppointment } from "@/lib/staff-auth/operational-capabilities";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin ||
      !request.headers.get("content-type")?.startsWith("application/json"))
    return reply({ error: "ORIGIN_DENIED" }, 403);

  const auth = await getAuthenticatedStaffMembership();
  if (auth.status !== "ok") return reply({ error: "UNAUTHORIZED" }, 401);
  const actor = auth.membership;
  if (!canCreateAppointment(actor)) return reply({ error: "SCOPE_DENIED" }, 403);

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 8192) return reply({ error: "TOO_LARGE" }, 413);
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value))
      return reply({ error: "INVALID_INPUT" }, 400);
    body = value as Record<string, unknown>;
  } catch {
    return reply({ error: "INVALID_INPUT" }, 400);
  }

  const { customerId, locationId, serviceIds, addonIds, staffId, start, requestId,
    customerNote = "", internalNote = "" } = body;
  const isKey = (value: unknown): value is string =>
    typeof value === "string" && /^[\w-]{1,128}$/.test(value);
  if (!isKey(customerId) || !isKey(locationId) || !isKey(staffId) ||
      !isKey(requestId) || !uuid.test(requestId) || !actor.locationIds.includes(locationId) ||
      typeof start !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(start) ||
      !Number.isFinite(Date.parse(start)) ||
      typeof customerNote !== "string" || customerNote.length > 500 ||
      typeof internalNote !== "string" || internalNote.length > 500 ||
      !Array.isArray(serviceIds) || serviceIds.length < 1 || serviceIds.length > 12 ||
      !serviceIds.every(isKey) || new Set(serviceIds).size !== serviceIds.length ||
      !Array.isArray(addonIds) || addonIds.length > 20 ||
      !addonIds.every(id => typeof id === "string" && uuid.test(id)) ||
      new Set(addonIds.map(id => id.toLowerCase())).size !== addonIds.length)
    return reply({ error: "INVALID_INPUT" }, 400);

  const db = createServiceRoleClient();
  if (!db) return reply({ error: "DATABASE_UNAVAILABLE" }, 503);
  const org = await db.from("organizations").select("id")
    .eq("app_id", actor.organizationId).maybeSingle();
  if (org.error || !org.data) return reply({ error: "ORG_UNAVAILABLE" }, 503);
  const organizationId = org.data.id;
  const [location, customer, services] = await Promise.all([
    db.from("locations").select("id").eq("organization_id", organizationId)
      .eq("app_id", locationId).maybeSingle(),
    db.from("customers").select("id").eq("organization_id", organizationId)
      .eq("app_id", customerId).maybeSingle(),
    db.from("services").select("id,app_id").eq("organization_id", organizationId)
      .in("app_id", serviceIds),
  ]);
  if (location.error || customer.error || services.error ||
      !location.data || !customer.data || services.data?.length !== serviceIds.length)
    return reply({ error: "BOOKING_SCOPE_UNAVAILABLE" }, 409);
  const canonicalServices = serviceIds.map(id => services.data!.find(row => row.app_id === id)?.id);
  if (canonicalServices.some(id => !id)) return reply({ error: "SERVICE_UNAVAILABLE" }, 409);
  const addons = [...addonIds].map(id => id.toLowerCase()).sort();
  const fingerprint = createHash("sha256").update(JSON.stringify([
    "staff", organizationId, actor.userId, customer.data.id, location.data.id,
    canonicalServices, staffId, start, addons, customerNote, internalNote,
  ])).digest("hex");
  const result = await db.rpc("staff_booking_submit_services_v1", {
    p_organization_id: organizationId, p_customer_id: customer.data.id,
    p_location_id: location.data.id, p_service_ids: canonicalServices,
    p_staff_id: staffId, p_start: start, p_request_key: requestId,
    p_fingerprint: fingerprint, p_addon_ids: addons, p_actor: actor.userId,
    p_customer_note: customerNote, p_internal_note: internalNote,
  });
  if (result.error || typeof result.data !== "string") {
    const code = result.error?.code;
    if (code === "42501") return reply({ error: "SCOPE_DENIED" }, 403);
    if (code === "23P01" || code === "23505" || code === "22023" || code === "P0001")
      return reply({ error: "BOOKING_REJECTED" }, 409);
    return reply({ error: "BOOKING_UNAVAILABLE" }, 503);
  }
  return reply({ appointmentId: result.data });
}

export async function GET(request: Request) {
  const auth = await getAuthenticatedStaffMembership();
  if (auth.status !== "ok") return reply({ error: "UNAUTHORIZED" }, 401);
  const actor = auth.membership;
  const params = new URL(request.url).searchParams;
  const locationId = params.get("locationId") ?? "";
  const staffId = params.get("staffId") ?? "";
  if (!canCreateAppointment(actor) || !actor.locationIds.includes(locationId))
    return reply({ error: "SCOPE_DENIED" }, 403);
  if (!/^[\w-]{1,128}$/.test(staffId)) return reply({ error: "INVALID_INPUT" }, 400);
  const db = createServiceRoleClient();
  if (!db) return reply({ error: "DATABASE_UNAVAILABLE" }, 503);
  const org = await db.from("organizations").select("id")
    .eq("app_id", actor.organizationId).maybeSingle();
  if (org.error || !org.data) return reply({ error: "ORG_UNAVAILABLE" }, 503);
  const id = org.data.id;
  const [qualified, assigned] = await Promise.all([
    db.from("booking_staff_service_qualifications").select("service_id")
      .eq("organization_id", id).eq("location_id", locationId).eq("staff_id", staffId).limit(501),
    db.from("booking_addon_staff").select("addon_id")
      .eq("organization_id", id).eq("location_id", locationId).eq("staff_id", staffId).limit(501),
  ]);
  if (qualified.error || assigned.error || !qualified.data || !assigned.data ||
      qualified.data.length > 500 || assigned.data.length > 500)
    return reply({ error: "CATALOG_UNAVAILABLE" }, 503);
  const qualifiedIds = qualified.data.map(row => row.service_id);
  const addonIds = assigned.data.map(row => row.addon_id);
  const [services, addons, eligibility] = await Promise.all([
    qualifiedIds.length ? db.from("services").select("id,app_id").eq("organization_id", id)
      .eq("is_active", true).in("id", qualifiedIds) : { data: [], error: null },
    addonIds.length ? db.from("booking_addons").select("id,name,price_twd,duration_minutes,all_services")
      .eq("organization_id", id).eq("is_active", true).eq("online_enabled", true).in("id", addonIds)
      : { data: [], error: null },
    addonIds.length ? db.from("booking_addon_services").select("addon_id,service_id")
      .eq("organization_id", id).in("addon_id", addonIds).limit(501) : { data: [], error: null },
  ]);
  if (services.error || addons.error || eligibility.error || !services.data || !addons.data ||
      !eligibility.data || eligibility.data.length > 500)
    return reply({ error: "CATALOG_UNAVAILABLE" }, 503);
  const serviceMap = new Map(services.data.map(row => [row.id, row.app_id]));
  return reply({
    serviceIds: services.data.map(row => row.app_id).filter(Boolean),
    addons: addons.data.map(row => ({
      id: row.id,
      name: row.name,
      price: row.price_twd,
      minutes: row.duration_minutes,
      allServices: row.all_services,
      serviceIds: eligibility.data.filter(link => link.addon_id === row.id)
        .map(link => serviceMap.get(link.service_id)).filter(Boolean),
    })),
  });
}

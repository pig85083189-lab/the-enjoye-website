import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import {
  isStaffMultiServiceBookingErrorCode,
  StaffMultiServiceBookingError,
  type StaffMultiServiceBookingErrorCode,
} from "@/lib/appointments/staff-multi-service-booking-errors";
import { canCreateAppointment } from "@/lib/staff-auth/operational-capabilities";
import { getAuthenticatedStaffMembership } from "@/lib/staff-auth/server";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { evaluateBookingRules, taipeiDate } from "@/lib/staff-schedule/booking-rules";
import { loadBookingDayState } from "@/lib/staff-schedule/booking-day-context";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function reject(code: StaffMultiServiceBookingErrorCode, status: number) {
  return reply({ error: code, message: new StaffMultiServiceBookingError(code).message }, status);
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin ||
      !request.headers.get("content-type")?.startsWith("application/json"))
    return reject("ORIGIN_DENIED", 403);

  const auth = await getAuthenticatedStaffMembership();
  if (auth.status !== "ok") return reject("UNAUTHORIZED", 401);
  const actor = auth.membership;
  if (!canCreateAppointment(actor)) return reject("SCOPE_DENIED", 403);

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 8192) return reject("TOO_LARGE", 413);
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value))
      return reject("INVALID_INPUT", 400);
    body = value as Record<string, unknown>;
  } catch {
    return reject("INVALID_INPUT", 400);
  }

  const { customerId, locationId, serviceIds, addonIds, staffId, start, requestId,
    customerNote = "", internalNote = "" } = body;
  const isKey = (value: unknown): value is string =>
    typeof value === "string" && /^[\w-]{1,128}$/.test(value);
  if (!isKey(customerId) || !isKey(locationId) || !isKey(staffId) ||
      !isKey(requestId) || !uuid.test(requestId) ||
      typeof start !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(start) ||
      !Number.isFinite(Date.parse(start)) ||
      typeof customerNote !== "string" || customerNote.length > 500 ||
      typeof internalNote !== "string" || internalNote.length > 500 ||
      !Array.isArray(serviceIds) || serviceIds.length < 1 || serviceIds.length > 12 ||
      !serviceIds.every(isKey) || new Set(serviceIds).size !== serviceIds.length ||
      !Array.isArray(addonIds) || addonIds.length > 20 ||
      !addonIds.every(id => typeof id === "string" && uuid.test(id)) ||
      new Set(addonIds.map(id => id.toLowerCase())).size !== addonIds.length)
    return reject("INVALID_INPUT", 400);

  if (!actor.locationIds.includes(locationId)) return reject("SCOPE_DENIED", 403);

  const db = createServiceRoleClient();
  if (!db) return reject("BOOKING_UNAVAILABLE", 503);
  const org = await db.from("organizations").select("id")
    .eq("app_id", actor.organizationId).maybeSingle();
  if (org.error || !org.data) return reject("BOOKING_UNAVAILABLE", 503);
  const organizationId = org.data.id;
  // The staff picker uses app_id when present and the database UUID for LINE
  // customers without one. Check both in this organization and reject collisions.
  const customerQuery = db.from("customers").select("id,app_id,status").eq("organization_id", organizationId);
  const customerLookup = uuid.test(customerId)
    ? customerQuery.or(`app_id.eq.${customerId},id.eq.${customerId}`)
    : customerQuery.eq("app_id", customerId);
  const [location, customers, services] = await Promise.all([
    db.from("locations").select("id").eq("organization_id", organizationId)
      .eq("app_id", locationId).eq("is_active", true).maybeSingle(),
    customerLookup.limit(3),
    db.from("services").select("id,app_id,duration_minutes").eq("organization_id", organizationId)
      .in("app_id", serviceIds),
  ]);
  if (location.error || customers.error || services.error)
    return reject("BOOKING_UNAVAILABLE", 503);
  if (!location.data) return reject("LOCATION_UNAVAILABLE", 409);
  const matchingCustomers = customers.data.filter(row =>
    row.app_id === customerId || (!row.app_id?.trim() && row.id === customerId.toLowerCase()),
  );
  const [customer] = matchingCustomers;
  if (matchingCustomers.length !== 1 || customer.status !== "ACTIVE")
    return reject("CUSTOMER_UNAVAILABLE", 409);
  if (services.data?.length !== serviceIds.length) return reject("SERVICE_UNAVAILABLE", 409);
  const canonicalServices = serviceIds.map(id => services.data!.find(row => row.app_id === id)?.id);
  if (canonicalServices.some(id => !id)) return reject("SERVICE_UNAVAILABLE", 409);
  const addons = [...addonIds].map(id => id.toLowerCase()).sort();
  // Booking rules submit validation (same evaluation as form display and
  // the Booking SQL helper): 10:00–20:30 default open, last start 19:00,
  // course + 30-minute buffer, day off/leave unbookable, no-overtime
  // evening closed, buffer protected in both directions.
  {
    let totalMinutes = services.data.reduce(
      (sum, row) => sum + (Number(row.duration_minutes) || 0), 0);
    if (addons.length) {
      const addonRows = await db.from("booking_addons")
        .select("id,duration_minutes").in("id", addons);
      if (addonRows.error || addonRows.data?.length !== addons.length)
        return reject("ADDON_UNAVAILABLE", 409);
      totalMinutes += addonRows.data.reduce(
        (sum, row) => sum + (Number(row.duration_minutes) || 0), 0);
    }
    if (!Number.isInteger(totalMinutes) || totalMinutes <= 0)
      return reject("SERVICE_UNAVAILABLE", 409);
    const endIso = new Date(Date.parse(start) + totalMinutes * 60000).toISOString();
    let dayState;
    try {
      dayState = await loadBookingDayState(db, {
        organizationId: actor.organizationId,
        locationId,
        staffId,
        date: taipeiDate(start),
      });
    } catch {
      return reject("BOOKING_UNAVAILABLE", 503);
    }
    const ruleResult = evaluateBookingRules(dayState.context, start, endIso);
    if (!ruleResult.ok) {
      const code = ruleResult.codes[0];
      return reject(
        code === "DAY_OFF_OR_LEAVE" ? "STAFF_DAY_OFF_OR_LEAVE"
        : code === "BEFORE_OPEN" ? "BOOKING_BEFORE_OPEN"
        : code === "AFTER_LAST_START" ? "BOOKING_AFTER_LAST_START"
        : code === "END_AFTER_CLOSE" ? "BOOKING_END_AFTER_CLOSE"
        : code === "NO_OVERTIME_EVENING" ? "BOOKING_NO_OVERTIME"
        : code === "BREAK_CONFLICT" ? "STAFF_BREAK_OR_LEAVE"
        : "BOOKING_BUFFER_CONFLICT",
        409,
      );
    }
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([
    "staff", organizationId, actor.userId, customer.id, location.data.id,
    canonicalServices, staffId, start, addons, customerNote, internalNote,
  ])).digest("hex");
  const result = await db.rpc("staff_booking_submit_services_v1", {
    p_organization_id: organizationId, p_customer_id: customer.id,
    p_location_id: location.data.id, p_service_ids: canonicalServices,
    p_staff_id: staffId, p_start: start, p_request_key: requestId,
    p_fingerprint: fingerprint, p_addon_ids: addons, p_actor: actor.userId,
    p_customer_note: customerNote, p_internal_note: internalNote,
  });
  if (result.error || typeof result.data !== "string") {
    const code = result.error?.code;
    const reason = result.error?.message;
    if (code === "42501") return reject("SCOPE_DENIED", 403);
    if (code === "23P01") return reject("STAFF_TIME_CONFLICT", 409);
    if ((code === "23505" || code === "22023" || code === "P0001") && isStaffMultiServiceBookingErrorCode(reason))
      return reject(reason, 409);
    return reject("BOOKING_UNAVAILABLE", 503);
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

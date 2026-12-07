// @vitest-environment node
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { POST as adjust } from "../service-adjustment/route";
import { POST as create } from "./route";

type Pg = { query: (sql: string, args?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

const fixture = vi.hoisted(() => ({
  db: [] as Pg[],
  authenticated: true,
  writer: 0,
}));

vi.mock("@/lib/staff-auth/server", () => ({
  getAuthenticatedStaffMembership: async () => fixture.authenticated
    ? { status: "ok", membership: { organizationId: "org", locationIds: ["loc"], userId: "staff", role: "OWNER", isActive: true } }
    : { status: "unauthenticated" },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createServiceRoleClient: () => {
    const pg = fixture.db[fixture.writer++ % fixture.db.length];
    return {
      from(table: string) {
        let columns = "*";
        let order = "";
        let limit = 100;
        const filters: string[] = [];
        const args: unknown[] = [];
        const match = (column: string, value: unknown) => {
          args.push(value);
          return `${column}=$${args.length}`;
        };
        async function read(single = false) {
          try {
            const { rows } = await pg.query(
              `select ${columns} from public.${table}${filters.length ? " where " + filters.join(" and ") : ""}${order} limit ${limit}`, args,
            );
            if (single && rows.length > 1) return { error: { code: "PGRST116" } };
            return { data: single ? rows[0] ?? null : rows, error: null };
          } catch (error) { return { error }; }
        }
        const query = {
          select(value: string) { columns = value; return query; },
          eq(column: string, value: unknown) { filters.push(match(column, value)); return query; },
          in(column: string, values: unknown[]) {
            args.push(values);
            filters.push(`${column}=any($${args.length})`);
            return query;
          },
          or(value: string) {
            filters.push(`(${value.split(",").map(condition => {
              const [column, , key] = condition.split(".");
              return match(column, key);
            }).join(" or ")})`);
            return query;
          },
          order(column: string, options?: { ascending: boolean }) {
            order = ` order by ${column}${options?.ascending === false ? " desc" : ""}`;
            return query;
          },
          limit(value: number) { limit = value; return query; },
          maybeSingle: () => read(true),
          then: (resolve: (result: unknown) => unknown) => read().then(resolve),
        };
        return query;
      },
      rpc: async (name: string, params: Record<string, unknown>) => {
        const args = Object.keys(params).map((key, i) => `${key} => $${i + 1}`).join(",");
        try {
          const { rows } = await pg.query(`select public.${name}(${args}) data`, Object.values(params));
          return { data: rows[0]?.data, error: null };
        } catch (error) { return { data: null, error }; }
      },
    };
  },
}));

it.skipIf(!process.env.TEST_PG_DRIVER)("resolves real booking customer IDs and preserves appointment transactions over HTTP", async () => {
  const { Client, types } = (await import(process.env.TEST_PG_DRIVER!)).default;
  const dbName = "staff_multi_http_" + randomUUID().replaceAll("-", "");
  async function connect(database: string) {
    const client = new Client({
      host: "127.0.0.1", port: 55432, user: "postgres", database,
      // PostgREST keeps timestamp precision in the API; JS Dates truncate it.
      types: { getTypeParser: (oid: number, format: "text" | "binary") => oid === 1184
        ? (value: string) => value : types.getTypeParser(oid, format) },
    });
    await client.connect();
    return client;
  }
  const admin = await connect("postgres");
  const connections: Array<Pg & { end: () => Promise<void> }> = [];
  let origin = "";
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const request = new Request(origin + incoming.url, {
        method: "POST", headers: new Headers(incoming.headers as Record<string, string>),
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const response = await (incoming.url?.endsWith("service-adjustment") ? adjust(request) : create(request));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(await response.text());
    } catch {
      outgoing.writeHead(500);
      outgoing.end();
    }
  });
  const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");
  try {
    vi.stubEnv("ONSITE_SERVICE_ADJUSTMENT_ENABLED", "true");
    for (const role of ["anon", "authenticated", "service_role"]) {
      await admin.query(`do $$ begin create role ${role}; exception when duplicate_object then null; end $$`);
    }
    await admin.query("create database " + dbName);
    const db = await connect(dbName);
    connections.push(db, await connect(dbName));
    fixture.db = connections;
    await db.query(read("../../../../supabase/tests/multi-service-member-booking.fixture.sql"));
    await db.query(`
      alter table appointments alter updated_at set default now();
      alter table booking_appointment_addons add unique (appointment_id, addon_id);
      create table booking_service_adjustment_history (
        appointment_id uuid, organization_id uuid, actor_staff_id text, request_id uuid,
        before_snapshot jsonb, after_snapshot jsonb, reason text, created_at timestamptz default now(),
        primary key (appointment_id, request_id)
      );
      create table checkout_drafts (id uuid, appointment_id uuid, organization_id uuid, created_at timestamptz);
      create table treatments (id uuid, appointment_id uuid, organization_id uuid)
    `);
    for (const file of ["20261206050000_multi_service_member_booking", "20261206052000_staff_multi_service_create", "20261206053000_staff_multi_service_adjustment"]) {
      await db.query(read(`../../../../supabase/booking/${file}.sql`));
    }

    const [org, loc, customer, legacy, otherOrg, outsider, first, second, third, addon] = Array.from({ length: 10 }, randomUUID);
    await db.query("insert into organizations(id,app_id) values($1,'org'),($2,'other')", [org, otherOrg]);
    await db.query("insert into locations(id,organization_id,is_active,app_id) values($1,$2,true,'loc')", [loc, org]);
    await db.query(`insert into customers(id,organization_id,app_id,status,full_name) values
      ($1,$2,null,'ACTIVE','Verified member'),($3,$2,'legacy-customer','ACTIVE','Legacy customer'),
      ($4,$5,null,'ACTIVE','Outsider')`, [customer, org, legacy, outsider, otherOrg]);
    await db.query(`insert into services(id,organization_id,app_id,name,is_active,duration_minutes,price_minor,currency) values
      ($1,$4,'main-a','Main A',true,60,1850,'TWD'),($2,$4,'main-b','Main B',true,90,3499,'TWD'),($3,$4,'main-c','Main C',true,30,1000,'TWD')`, [first, second, third, org]);
    await db.query(`insert into booking_staff_service_qualifications(organization_id,location_id,staff_id,service_id)
      select $1,'loc','staff',id from services`, [org]);
    await db.query("insert into staff_auth_memberships(id,organization_id,user_id,role,is_active,display_name) values('staff-membership','org','staff','OWNER',true,'Staff')");
    await db.query("insert into staff_auth_membership_locations(membership_id,location_id) values('staff-membership','loc')");
    await db.query(`insert into booking_staff_working_hours(organization_id,location_id,staff_id,day_of_week,is_working,start_time,end_time)
      select 'org','loc','staff',d,true,'08:00','20:00' from generate_series(0,6) d`);
    await db.query(`insert into booking_addons(id,organization_id,name,price_twd,duration_minutes,is_active,online_enabled,all_services)
      values($1,$2,'Add-on',1299,30,true,true,false)`, [addon, org]);
    await db.query("insert into booking_addon_services(organization_id,addon_id,service_id) values($1,$2,$3)", [org, addon, second]);
    await db.query("insert into booking_addon_staff(organization_id,addon_id,location_id,staff_id) values($1,$2,'loc','staff')", [org, addon]);
    const { rows: [dates] } = await db.query("select ((now() at time zone 'Asia/Taipei')::date+1)::text d, ((now() at time zone 'Asia/Taipei')::date+2)::text next");
    const date = dates.d as string;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("HTTP fixture failed to start");
    origin = `http://127.0.0.1:${address.port}`;

    async function post(input: object, route = "multi-service-booking", headerOrigin = origin) {
      const response = await fetch(origin + "/api/staff/" + route, {
        method: "POST", headers: { origin: headerOrigin, "Content-Type": "application/json" }, body: JSON.stringify(input),
      });
      return { status: response.status, body: await response.json() };
    }
    const input = (time: string, serviceIds: string[], extra: object = {}) => ({
      customerId: customer, locationId: "loc", serviceIds, staffId: "staff",
      start: `${date}T${time}:00+08:00`, requestId: randomUUID(), addonIds: [], ...extra,
    });
    async function snapshot(id: string) {
      const { rows: [row] } = await db.query(`select duration_minutes, customer_id, updated_at,
        (select coalesce(sum(price_minor),0) from booking_appointment_services where appointment_id=a.id)::int +
        (select coalesce(sum(price_twd),0) from booking_appointment_addons where appointment_id=a.id)::int as total,
        array(select service_id from booking_appointment_services where appointment_id=a.id order by position) as services
        from appointments a where id=$1`, [id]);
      return row;
    }

    // Replay the reported 13:00 / 150-minute case with the same kind of UUID-only customer.
    const pair = input("13:00", ["main-a", "main-b"]);
    const booked = await post(pair);
    expect(booked, "UUID-only customer in the staff booking picker").toMatchObject({ status: 200, body: { appointmentId: expect.any(String) } });
    expect(await snapshot(booked.body.appointmentId)).toMatchObject({ duration_minutes: 150, total: 5349, services: [first, second], customer_id: customer });
    expect(await post(pair)).toEqual(booked);
    expect((await post({ ...pair, internalNote: "changed" })).body.error).toBe("IDEMPOTENCY_KEY_REUSED");

    const single = await post(input("08:00", ["main-a"], { customerId: "legacy-customer" }));
    expect(single.status).toBe(200);
    expect(await snapshot(single.body.appointmentId)).toMatchObject({ duration_minutes: 60, total: 1850, customer_id: legacy });
    const triple = await post(input("09:00", ["main-a", "main-b", "main-c"], { addonIds: [addon] }));
    expect(triple.status).toBe(200);
    expect(await snapshot(triple.body.appointmentId)).toMatchObject({ duration_minutes: 210, total: 7648, services: [first, second, third] });

    const old = await snapshot(booked.body.appointmentId);
    await db.query("update services set price_minor=2550 where id=$1", [second]);
    const edit = {
      appointmentId: booked.body.appointmentId, serviceId: second, serviceIds: [second, third],
      addonIds: [addon], requestId: randomUUID(), version: old.updated_at, reason: "add service and add-on",
    };
    expect(await post(edit, "service-adjustment")).toMatchObject({ status: 200, body: { ok: true } });
    expect(await snapshot(booked.body.appointmentId)).toMatchObject({ duration_minutes: 150, total: 5798, services: [second, third] });
    expect((await post(edit, "service-adjustment")).status).toBe(200);

    const requests = [
      input("16:00", ["main-a", "main-b"]),
      input("17:00", ["main-c"], { customerId: "legacy-customer" }),
    ];
    const concurrent = await Promise.all(requests.map(item => post(item)));
    expect(concurrent.map(item => item.status).sort()).toEqual([200, 409]);
    const conflict = concurrent.find(item => item.status === 409)!;
    expect(conflict.body).toEqual({ error: "STAFF_TIME_CONFLICT", message: "此時段美容師已有預約，請改選時間。" });
    expect((await post(input("15:00", ["main-a"], { customerId: outsider }))).body.error).toBe("CUSTOMER_UNAVAILABLE");
    expect((await post(input("15:00", ["main-a"], { customerId: legacy }))).body.error).toBe("CUSTOMER_UNAVAILABLE");
    expect((await post(input("15:00", ["main-a"], { locationId: "other-location" }))).status).toBe(403);
    expect((await post(input("19:00", ["main-a", "main-b"]))).body.error).toBe("OUTSIDE_STAFF_WORKING_HOURS");
    expect((await post(input("08:00", ["main-c"], { start: `${dates.next}T08:15:00+08:00` }))).body.error).toBe("SLOT_OUTSIDE_SUPPORTED_SCHEDULE");

    // Both keys resolve, but to different customers. Fail closed instead of guessing.
    await db.query("update customers set app_id=$1 where id=$2", [customer, legacy]);
    expect((await post(input("15:00", ["main-a"]))).body.error).toBe("CUSTOMER_UNAVAILABLE");
    expect((await post(pair, "multi-service-booking", "https://other.example")).status).toBe(403);
    fixture.authenticated = false;
    expect((await post(pair)).status).toBe(401);

    // Actual member RPC, with original half-hour slots and idempotency.
    const memberArgs = [org, customer, loc, [first, second], "staff", `${dates.next}T10:30:00+08:00`, randomUUID(), "d".repeat(64), [addon]];
    const memberSql = "select public.member_booking_submit_services_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) id";
    const member = (await db.query(memberSql, memberArgs)).rows[0];
    expect((await db.query(memberSql, memberArgs)).rows[0]).toEqual(member);
    expect(await snapshot(member.id)).toMatchObject({ duration_minutes: 180, total: 5699, services: [first, second] });
    const badSlot = [...memberArgs];
    badSlot[5] = `${dates.next}T15:15:00+08:00`;
    badSlot[6] = randomUUID();
    await expect(db.query(memberSql, badSlot)).rejects.toMatchObject({ message: "SLOT_OUTSIDE_SUPPORTED_SCHEDULE" });
  } finally {
    server.close();
    fixture.authenticated = true;
    vi.unstubAllEnvs();
    await Promise.all(connections.map(client => client.end()));
    await admin.query("drop database if exists " + dbName);
    await admin.end();
  }
}, 15000);

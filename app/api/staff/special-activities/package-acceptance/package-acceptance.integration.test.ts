// @vitest-environment node
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const fixture = vi.hoisted(() => ({
  role: "OWNER",
  active: true,
  loseResponse: false,
  pool: null as any,
}));

vi.mock("@/lib/staff-auth/server", () => ({
  getAuthenticatedStaffMembership: async () => ({
    status: "ok",
    membership: { id: "fixture-staff", isActive: fixture.active, role: fixture.role },
  }),
}));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      try {
        const params = Object.values(args).map((_, index) => "$" + (index + 1)).join(",");
        const result = await fixture.pool.query("select public." + name + "(" + params + ") as result", Object.values(args));
        if (fixture.loseResponse && name.endsWith("_apply")) {
          fixture.loseResponse = false;
          return { error: { code: "TRANSPORT" } };
        }
        return { data: result.rows[0].result };
      } catch (error) { return { error }; }
    },
  }),
}));

it.skipIf(!process.env.TEST_PG_DRIVER)("isolates the supervised HTTP workflow and atomically posts and recovers simulated purchases and deductions", async () => {
  const { Client, Pool } = (await import(process.env.TEST_PG_DRIVER!)).default;
  const config = { host: "127.0.0.1", port: 55432, user: "postgres" };
  const database = "bag_acceptance_" + randomUUID().replaceAll("-", "");
  const admin = new Client({ ...config, database: "postgres" });
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const result = req.method === "POST"
        ? await POST(new Request("http://" + req.headers.host + req.url, {
          method: "POST", headers: new Headers(req.headers as Record<string, string>), body: Buffer.concat(chunks),
        }))
        : await GET();
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(await result.text());
    } catch { res.writeHead(500).end(); }
  });
  await admin.connect();

  try {
    await admin.query("create database " + database);
    fixture.pool = new Pool({ ...config, database, max: 3 });
    const db = fixture.pool;
    await db.query(`
      create table public.customers(id uuid primary key, organization_id uuid not null, status text not null);
      create table public.member_line_customer_links(id uuid primary key, customer_id uuid not null references public.customers(id),
        organization_id uuid not null, line_subject_hash text, verified_at timestamptz);
      create function public.customer_line_membership_is_current(uuid,uuid)
        returns boolean language sql stable as 'select true';
      create table public.transactions(id uuid primary key);
      create table public.customer_packages(id uuid primary key);
      create table public.special_activity_prize_inventory(id uuid primary key,remaining integer);
      insert into public.special_activity_prize_inventory values(gen_random_uuid(),100);
    `);
    const migration = await readFile(new URL("../../../../../supabase/migrations/20261206110000_course_bag_package_acceptance.sql", import.meta.url), "utf8");
    await db.query(migration);
    const member = randomUUID(), other = randomUUID(), binding = randomUUID(), unapproved = randomUUID();
    const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";
    await db.query("insert into public.customers values ($1,$2,'ACTIVE'),($3,$2,'ACTIVE')", [member,org,other]);
    await db.query("insert into public.member_line_customer_links values ($1,$2,$3,$4,now()),($5,$6,$3,$7,now())",
      [binding,member,org,"a".repeat(64),unapproved,other,"b".repeat(64)]);
    await db.query("insert into public.course_bag_package_acceptance_member values(true,$1,$2,true)", [member,binding]);
    const read = async (id: string) => (await db.query("select public.course_bag_package_acceptance_read($1) as state",[id])).rows[0].state;

    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No HTTP listener");
    const origin = "http://127.0.0.1:" + address.port;
    const url = origin + "/api/staff/special-activities/package-acceptance";
    const buy = (sessions: number) => ({ requestId: randomUUID(), kind: "buy", sessions, packageId: null });
    const send = (body: object, source = origin) => fetch(url, {
      method: "POST", headers: { origin: source, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const five = buy(5), eight = buy(8), seven = buy(7);
    fixture.role = "THERAPIST";
    expect((await fetch(url)).status).toBe(403);
    expect((await send(five)).status).toBe(403);
    fixture.role = "OWNER";
    fixture.active = false;
    expect((await send(five)).status).toBe(403);
    fixture.active = true;
    expect((await send(five, "https://invalid.example")).status).toBe(403);
    expect((await send({ ...five, member: other })).status).toBe(400);
    expect(await read(other)).toBeNull();
    expect(await (await fetch(url)).json()).toMatchObject({ unitPrice: 1340, limit: 20, purchased: 0 });

    await db.query(`create function fixture_transaction_error() returns trigger language plpgsql as
      $$ begin raise exception 'fixture rollback'; end; $$;
      create trigger fixture_transaction_error after insert on public.course_bag_package_acceptance_events
      for each row execute function fixture_transaction_error()`);
    expect((await send(five)).status).toBe(503);
    expect(await read(member)).toMatchObject({ remainingQuota: 20, remainingSessions: 0, packages: [] });
    await db.query("drop trigger fixture_transaction_error on public.course_bag_package_acceptance_events");

    fixture.loseResponse = true;
    expect((await send(five)).status).toBe(503);
    expect(await (await send(five)).json()).toEqual({ requestId: five.requestId, replayed: true });
    expect((await send({ ...five, sessions: 4 })).status).toBe(409);
    expect((await send(eight)).status).toBe(200);
    const [purchase, replay] = await Promise.all([send(seven), send(seven)]);
    expect([purchase.status,replay.status]).toEqual([200,200]);
    expect((await Promise.all([purchase.json(),replay.json()])).map(value => value.replayed).sort()).toEqual([false,true]);
    expect(await read(member)).toMatchObject({ purchased: 20, remainingQuota: 0, remainingSessions: 20,
      packages: [{sessions:5,amount:6700},{sessions:8,amount:10720},{sessions:7,amount:9380}] });
    expect((await send(buy(1))).status).toBe(409);

    const use = { requestId: randomUUID(), kind: "use", sessions: 1, packageId: five.requestId };
    expect((await send(use)).status).toBe(200);
    expect(await (await send(use)).json()).toEqual({ requestId: use.requestId, replayed: true });
    expect(await read(member)).toMatchObject({ remainingQuota: 0, remainingSessions: 19,
      packages: [{remaining:4},{remaining:8},{remaining:7}] });
    expect((await db.query(`select (select count(*) from public.transactions)::int as revenue,
      (select count(*) from public.customer_packages)::int as packages,
      (select remaining from public.special_activity_prize_inventory) as pool`)).rows[0]).toEqual({ revenue:0, packages:0, pool:100 });
    expect((await db.query(`select has_table_privilege('authenticated','public.course_bag_package_acceptance_events','SELECT') as readable,
      has_function_privilege('anon','public.course_bag_package_acceptance_read(uuid)','EXECUTE') as executable`)).rows[0])
      .toEqual({ readable:false, executable:false });

    await db.query("update public.member_line_customer_links set verified_at=null where id=$1",[binding]);
    expect(await read(member)).toBeNull();
    expect((await send({ ...use, requestId: randomUUID() })).status).toBe(409);
  } finally {
    server.close();
    await fixture.pool?.end();
    await admin.query("drop database if exists " + database);
    await admin.end();
  }
}, 20000);

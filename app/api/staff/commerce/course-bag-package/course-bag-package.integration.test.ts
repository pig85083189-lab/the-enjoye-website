// @vitest-environment node
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const test = vi.hoisted(() => ({ fixture: null as any, actor: true, loseResponse: false, nextConnection: null as any }));

function client(db: any, rpc = false) {
  return {
    from(table: string) {
      const where: string[] = [];
      const params: unknown[] = [];
      let projection = "*";
      let limit = 100;
      async function rows(single = false) {
        try {
          const result = await db.query(`select ${projection} from ${table} ${where.length ? "where " + where.join(" and ") : ""} limit ${limit}`, params);
          return single && result.rows.length > 1
            ? { error: { code: "PGRST116" } } : { data: single ? result.rows[0] ?? null : result.rows };
        } catch (error) { return { error }; }
      }
      const chain = {
        select: (columns: string) => { projection = columns; return chain; },
        eq: (column: string, value: unknown) => { params.push(value); where.push(`${column}=$${params.length}`); return chain; },
        is: (column: string, value: null) => { if (value !== null) throw Error("Unsupported filter"); where.push(`${column} is null`); return chain; },
        limit: (count: number) => { limit = count; return chain; },
        maybeSingle: () => rows(true),
        then: (accept: (result: unknown) => unknown, reject: (reason: unknown) => unknown) => rows().then(accept, reject),
      };
      return chain;
    },
    async rpc(name: string, params: Record<string, unknown>) {
      if (!rpc) throw Error("Unexpected RPC");
      const financialWrite = name === "course_bag_settle_finance_package";
      const conn = financialWrite && test.nextConnection ? test.nextConnection : db;
      if (financialWrite) test.nextConnection = null;
      try {
        // The RPCs perform all finance logic in PostgreSQL, including the real
        // settlement, original package RPCs, and verification of payment rows.
        const args = Object.values(params).map(value => Array.isArray(value) ? JSON.stringify(value) : value);
        const named = Object.keys(params).map((key, i) => `${key} => $${i + 1}`).join(",");
        const { rows } = await conn.query(`select public.${name}(${named}) as value`, args);
        if (financialWrite && test.loseResponse) {
          test.loseResponse = false;
          return { error: { code: "TRANSPORT" } };
        }
        return { data: rows[0]?.value };
      } catch (error) { return { error }; }
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client(test.fixture.booking) }));
vi.mock("@/lib/supabase/admin", () => ({ createServiceRoleClient: () => client(test.fixture.booking) }));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({ createBeautyOsFinanceClient: () => client(test.fixture.finance, true) }));
vi.mock("@/lib/staff-auth/server", () => ({ getAuthenticatedStaffMembership: async () => test.actor
  ? { status: "ok", membership: { role: "MANAGER", isActive: true, authUserId: test.fixture.actor, locationIds: ["test-branch"] } }
  : { status: "unauthenticated" } }));

it.skipIf(!process.env.TEST_PG_DRIVER)("runs package sales through HTTP, with original finance settlement in isolated PostgreSQL", async () => {
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method, headers: new Headers(req.headers as Record<string, string>),
        body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
      });
      const response = await (req.method === "POST" ? POST(request) : GET(request));
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(await response.text());
    } catch (error) { res.writeHead(500); res.end(String(error)); }
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing listener");
    const origin = `http://127.0.0.1:${address.port}`;
    const url = origin + "/api/staff/commerce/course-bag-package";
    expect((await fetch(url)).status).toBe(404);
    vi.stubEnv("COURSE_BAG_FORMAL_PACKAGE_PURCHASE_ENABLED", "true");
    vi.stubEnv("BEAUTY_OS_PACKAGE_FINANCE_BRIDGE_ENABLED", "1");
    const { withFinancePackageFixture } = await import("../../../../../scripts/course-bag-finance-package-fixture.mjs");
    await withFinancePackageFixture(async (fixture: any) => {
      test.fixture = fixture;
      const { finance, second, booking, member, award, course1, course2 } = fixture;
      const intent = (sessions: number, courseId = course1, amount = 1140 * sessions) => ({
        draft: "booked", requestId: randomUUID(), purchaseId: award, position: 1,
        courseId, sessions, amount, payments: [{ method: "CASH", amount }],
      });
      const send = (body: ReturnType<typeof intent>) => fetch(url, {
        method: "POST", headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const purchase = async (body: ReturnType<typeof intent>) => {
        const response = await send(body);
        const json = await response.json();
        expect(response.status, JSON.stringify(json)).toBe(200);
        return json.purchase;
      };
      const quote = await (await fetch(url + "?draft=booked")).json();
      expect(quote.awards?.[0]?.remainingPurchaseSessions, JSON.stringify(quote)).toBe(20);
      expect((await finance.query("select * from course_bag_available_checkout_awards($1)", [member])).rows).toEqual([]);
      test.actor = false;
      expect((await send(intent(5))).status).toBe(403);
      test.actor = true;
      expect((await send({ ...intent(5), purchaseId: randomUUID() })).status).toBe(409);
      expect((await send(intent(5, course1, 500))).status).toBe(409);
      expect((await finance.query("select count(*)::int as n from course_bag_package_purchases")).rows[0].n).toBe(0);
      const first = intent(5);
      await finance.query(`create function fail_package_confirmation() returns trigger language plpgsql as
        $$ begin raise exception 'test finance outage'; end; $$;
        create trigger fail_package_confirmation before insert on course_bag_finance_package_checkouts
        for each row execute function fail_package_confirmation()`);
      expect((await send(first)).status).toBe(503);
      expect((await finance.query("select count(*)::int as n from transaction_payments")).rows[0].n).toBe(0);
      expect((await finance.query("select count(*)::int as n from customer_packages")).rows[0].n).toBe(0);
      expect((await finance.query("select count(*)::int as n from course_bag_package_purchases")).rows[0].n).toBe(0);
      await finance.query("drop trigger fail_package_confirmation on course_bag_finance_package_checkouts");
      test.loseResponse = true;
      expect((await send(first)).status).toBe(503);
      const result = await purchase(first);
      expect(result.amount).toBe(5700);
      expect(await purchase(first)).toEqual(result);
      expect((await finance.query("select count(*)::int as n from course_bag_finance_package_checkouts")).rows[0].n).toBe(1);
      expect((await purchase(intent(8, course2))).amount).toBe(9120);

      // Finish the seven-session sale in one session while another attempts
      // to spend the same remaining allowance through an independent connection.
      await finance.query("begin");
      const last = await purchase(intent(7));
      test.nextConnection = second;
      const excess = send(intent(1));
      let waiting = false;
      for (let attempts = 0; attempts < 50; attempts++) {
        const state = await finance.query("select wait_event_type from pg_stat_activity where pid=$1", [second.processID]);
        if (state.rows[0]?.wait_event_type === "Lock") { waiting = true; break; }
        await delay(10);
      }
      expect(waiting).toBe(true);
      await finance.query("commit");
      expect((await excess).status).toBe(409);
      expect(last.amount).toBe(7980);

      const query = "select course_bag_member_package_rights($1) as value";
      const rights = (await finance.query(query, [member])).rows[0].value.records[0];
      expect(rights.remainingPurchaseSessions).toBe(0);
      expect(rights.paidSessions).toBe(20);
      expect(rights.purchaseHistory.map((line: any) => line.remainingPackageSessions)).toEqual([5, 8, 7]);
      expect((await finance.query(query, [randomUUID()])).rows[0].value.records).toEqual([]);
      expect((await finance.query("select count(*)::int as n from package_definitions where is_active")).rows[0].n).toBe(0);
      expect((await finance.query("select sum(amount_minor)::int as amount from transaction_payments")).rows[0].amount).toBe(22800);
      expect((await finance.query("select count(*)::int as n from customer_packages")).rows[0].n).toBe(3);
      expect((await booking.query("select status from checkout_drafts")).rows[0].status).toBe("OPEN");
      expect((await finance.query(`select has_function_privilege('authenticated',
        'course_bag_settle_finance_package(uuid,uuid,integer,uuid,uuid,uuid,text,integer,uuid,text,jsonb)','execute') as allowed`)).rows[0].allowed).toBe(false);
    });
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
}, 25000);

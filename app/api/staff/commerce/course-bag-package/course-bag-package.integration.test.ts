// @vitest-environment node
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { GET, POST } from "./route";
import * as editorApi from "../../special-activities/course-bag-award-editor/route";

const test = vi.hoisted(() => ({ fixture: null as any, actor: true, role: "MANAGER", loseResponse: false, nextConnection: null as any }));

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
        order: () => chain,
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
  ? { status: "ok", membership: { id: "fixture", role: test.role, isActive: true, authUserId: test.fixture.actor, locationIds: ["test-branch"] } }
  : { status: "unauthenticated" } }));

vi.mock("@/lib/course-cms/access", () => ({
  COURSE_BOOKING_ORG: "f59c48df-68d1-4718-822c-f03e21aa5d9d",
  courseBookingCatalog: () => client(test.fixture.booking),
}));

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

it.skipIf(!process.env.TEST_PG_DRIVER)("publishes UUID-keyed custom awards and buys packages through HTTP with both PostgreSQL databases", async () => {
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const request = new Request("http://" + incoming.headers.host + incoming.url, {
        method: incoming.method,
        headers: new Headers(incoming.headers as Record<string, string>),
        body: incoming.method === "POST" ? Buffer.concat(chunks) : undefined,
      });
      const editor = incoming.url?.startsWith("/editor");
      const result = incoming.method === "POST"
        ? await (editor ? editorApi.POST(request) : POST(request))
        : await (editor ? editorApi.GET() : GET(request));
      outgoing.writeHead(result.status, { "content-type": "application/json" });
      outgoing.end(await result.text());
    } catch (error) {
      outgoing.writeHead(500);
      outgoing.end(String(error));
    }
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing listener");
    const origin = "http://127.0.0.1:" + address.port;
    vi.stubEnv("COURSE_BAG_FORMAL_PACKAGE_PURCHASE_ENABLED", "true");
    vi.stubEnv("BEAUTY_OS_PACKAGE_FINANCE_BRIDGE_ENABLED", "1");
    const post = (path: string, payload: object) => fetch(origin + path, {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    async function read(response: Response, status = 200) {
      const raw = await response.text();
      expect(response.status, raw).toBe(status);
      return JSON.parse(raw);
    }

    const { verifyCourseBagLaunch } = await import("../../../../../scripts/course-bag-launch.integration.mjs");
    await verifyCourseBagLaunch(undefined, async (fixture: any) => {
      test.fixture = fixture;
      const { finance, second, booking, member, course1, course2, paid, draw, sale, status, release, actor } = fixture;
      await booking.query("alter table services add column name text, add column is_active boolean default true");
      await booking.query("update services set name=app_id");
      await finance.query("alter table member_booking_finance_identity_links add column id uuid default gen_random_uuid()");
      const oldRecords = (await finance.query("select course_bag_member_package_rights($1) as rights", [member])).rows[0].rights;
      const legacyPool = () => finance.query("select id,remaining from special_activity_prize_inventory where course_bag_release_id is null order by id");
      await finance.query(await readFile("supabase/migrations/20261207150000_course_bag_custom_awards.sql", "utf8"));
      const initialPool = (await legacyPool()).rows;
      const initial = await read(await fetch(origin + "/editor"));
      expect(initial.settings.awards).toHaveLength(4);
      const award = (name: string, courseId: string) => ({
        awardId: randomUUID(), name, coursePrice: 1235, initialStock: 1,
        courses: [{ id: courseId }], purchaseRule: { mode: "cumulative", limit: 6 },
      });
      const first = award("金色優惠", course1);
      const secondAward = award("酒紅優惠", course2);
      const draft = { title: "限定課程禮遇", subtitle: "新版本", drawDays: 15, awards: [first, secondAward] };
      await read(await post("/editor", { action: "save", revision: null, settings: { ...draft, awards: [first, first] } }), 409);
      const saved = await read(await post("/editor", { action: "save", revision: null, settings: draft }));
      expect(saved.settings.awards.map((award: any) => award.name)).toEqual([first.name, secondAward.name]);
      const reorder = { ...draft, awards: [secondAward, { ...first, name: "金色限定", initialStock: 1 }] };
      const revised = await read(await post("/editor", { action: "save", revision: saved.revision, settings: reorder }));
      expect((await read(await fetch(origin + "/editor"))).settings.awards[0].awardId).toBe(secondAward.awardId);
      await read(await post("/editor", { action: "save", revision: saved.revision, settings: draft }), 409);
      const locked = await read(await post("/editor", { action: "lock", revision: revised.revision }));
      expect((await read(await post("/editor", { action: "lock", revision: revised.revision }))).candidateId).toBe(locked.candidateId);
      await read(await post("/editor", { action: "approve", revision: revised.revision, confirmed: true }), 403);
      test.role = "OWNER";
      await read(await post("/editor", { action: "approve", revision: revised.revision, confirmed: true }), 409);
      const current = await status();
      await sale(false, current.revision, release);
      const approved = await read(await post("/editor", { action: "approve", revision: revised.revision, confirmed: true }));
      expect(approved.releaseId).toBe(locked.candidateId);
      expect((await status()).state).toBe("paused");
      expect((await status()).display.title).toBe(draft.title);
      expect((await status()).terms).toContain("購買後 15 天內有效");
      expect((await legacyPool()).rows).toEqual(initialPool);

      const opened = await sale(true, (await status()).revision, approved.releaseId);
      expect(opened.state).toBe("open");
      const purchaseKey = randomUUID();
      await finance.query("begin");
      const receipt = await paid(purchaseKey, 2);
      const compete = second.query(`select course_bag_atomic_unit_checkout(
        t.organization_id,t.location_id,t.customer_id,'staff',gen_random_uuid(),$2,'CASH',500)
        from transactions t where t.id=$1`,
        [oldRecords.records[0].purchaseId, JSON.stringify([{ productId: fixture.bag, quantity: 1 }])]);
      const blocked = expect(compete).rejects.toThrow("course_bag_reservation_rejected");
      await finance.query("commit");
      await blocked;
      expect(await paid(purchaseKey, 2)).toBe(receipt);
      await expect(paid(randomUUID())).rejects.toThrow("course_bag_reservation_rejected");
      const deadline = await finance.query(`select extract(epoch from (u.draw_deadline - t.completed_at))/86400 as days
        from course_bag_units u join transactions t on t.id=u.transaction_id where u.transaction_id=$1`, [receipt]);
      expect(deadline.rows.map((item: { days: string }) => Number(item.days))).toEqual([15, 15]);
      const drawKey = randomUUID();
      const draws = await Promise.all([draw(finance, drawKey), draw(second, drawKey)]);
      expect(draws[0]).toEqual(draws[1]);
      await draw(finance, randomUUID());
      expect((await finance.query("select count(distinct prize_id)::int as count from course_bag_units where transaction_id=$1", [receipt])).rows[0].count).toBe(2);
      expect((await legacyPool()).rows).toEqual(initialPool);

      let rights = (await finance.query("select course_bag_member_package_rights($1) as rights", [member])).rows[0].rights.records;
      expect(rights.filter((record: any) => record.purchaseId !== receipt)).toEqual(oldRecords.records);
      const offer = rights.find((record: any) => record.purchaseId === receipt && record.courses[0].id === course1);
      expect(offer.unitPrice).toBe(1235);
      expect(offer.remainingPurchaseSessions).toBe(6);
      const payment = {
        draft: "booked", requestId: randomUUID(), purchaseId: receipt, position: offer.awardPosition,
        courseId: course1, sessions: 2, amount: 2470, payments: [{ method: "CASH", amount: 2470 }],
      };
      await read(await post("/package", { ...payment, courseId: course2 }), 409);
      const sold = await read(await post("/package", payment));
      expect(sold.purchase.amount).toBe(2470);
      expect(await read(await post("/package", payment))).toEqual(sold);
      rights = (await finance.query("select course_bag_member_package_rights($1) as rights", [member])).rows[0].rights.records;
      const bought = rights.find((record: any) => record.awardId === offer.awardId);
      expect(bought.remainingPurchaseSessions).toBe(4);
      expect(bought.purchaseHistory[0].remainingPackageSessions).toBe(2);
      const treatmentReceipt = (await finance.query(`insert into transactions(
        organization_id,location_id,customer_id,app_id,transaction_number,status,subtotal_minor,
        discount_total_minor,total_minor,currency,created_by_staff_id,completed_at)
        select organization_id,location_id,customer_id,'test-treatment','TEST-REDEEM','COMPLETED',0,0,0,'TWD','staff-fixture',now()
        from transactions where id=$1 returning id`, [receipt])).rows[0].id;
      await finance.query(`insert into transaction_items(organization_id,transaction_id,type,reference_id,name_snapshot,
        quantity,unit_price_minor,line_subtotal_minor,discount_amount_minor,line_total_minor,sort_order)
        select organization_id,id,'SERVICE','course-a','A',1,0,0,0,0,0 from transactions where id=$1`, [treatmentReceipt]);
      await finance.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
      const redeem = async () => (await finance.query(`select atomic_redeem_customer_package(
        $1,$2,(select id from services where app_id='course-a'),'custom-award-redemption') id`,
        [sold.purchase.packageId,treatmentReceipt])).rows[0].id;
      expect(await redeem()).toBe(await redeem());
      rights = (await finance.query("select course_bag_member_package_rights($1) as rights", [member])).rows[0].rights.records;
      expect(rights.find((record: any) => record.awardId === offer.awardId).purchaseHistory[0].remainingPackageSessions).toBe(1);

      const later = await read(await post("/editor", { action: "save", revision: revised.revision,
        settings: { ...draft, awards: [{ ...first, coursePrice: 1105 }] },
      }));
      expect(later.settings.awards).toHaveLength(1);
      expect(later.candidateId).toBe(null);
      expect((await status()).display.title).toBe(draft.title);
      const next = await read(await post("/editor", { action: "lock", revision: later.revision }));
      await sale(false, (await status()).revision, approved.releaseId);
      const nextApproved = await read(await post("/editor", { action: "approve", revision: later.revision, confirmed: true }));
      expect(nextApproved.releaseId).toBe(next.candidateId);
      expect((await status()).terms).toContain("NT$1105");
      expect((await finance.query("select course_bag_member_package_rights($1) as rights", [member])).rows[0].rights.records).toEqual(rights);
      expect((await finance.query(`select has_function_privilege('authenticated',
        'course_bag_custom_award_editor(text,text,uuid,jsonb)','execute') allowed`)).rows[0].allowed).toBe(false);
    });
  } finally {
    test.role = "MANAGER";
    vi.unstubAllEnvs();
    server.close();
  }
}, 30000);

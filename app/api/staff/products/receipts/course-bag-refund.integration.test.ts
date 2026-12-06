// @vitest-environment node
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const mock = vi.hoisted(() => ({
  finance: null as any,
  role: "MANAGER",
  user: "staff-fixture",
  locations: ["test-branch"],
}));
const org = "62bd49b6-a4c3-4da1-b53e-4746923685f1";

vi.mock("@/lib/staff-auth/server", () => ({
  getAuthenticatedStaffMembership: async () => ({ status: "ok",
    membership: { role: mock.role, userId: mock.user, isActive: true, locationIds: mock.locations },
  }),
}));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({
    from: (table: string) => {
      const query = {
        select: () => query, eq: () => query, order: () => query,
        maybeSingle: async () => ({ data: { id: org } }),
        range: async () => ({ data: [] }),
      };
      if (!["organizations", "transactions"].includes(table)) throw Error("Unexpected table");
      return query;
    },
    rpc: async (name: string, parameters: Record<string, unknown>) => {
      try {
        const values = Object.values(parameters);
        const params = values.map((_, i) => "$" + (i + 1)).join(",");
        if (name.endsWith("_receipts")) return { data: (await mock.finance.query("select * from public." + name + "(" + params + ")", values)).rows };
        return { data: (await mock.finance.query("select public." + name + "(" + params + ") as value", values)).rows[0].value };
      } catch (error) { return { error }; }
    },
  }),
}));

it.skipIf(!process.env.TEST_PG_DRIVER)("refunds an unused bag package through receipt HTTP, isolates review, and serializes against deductions", async () => {
  const { withFinancePackageFixture } = await import("../../../../../scripts/course-bag-finance-package-fixture.mjs");
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const url = "http://" + request.headers.host + request.url;
      const result = request.method === "POST" ? await POST(new Request(url, {
        method: "POST", body: Buffer.concat(chunks), headers: new Headers(request.headers as Record<string, string>),
      })) : await GET(new Request(url));
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(await result.text());
    } catch { response.writeHead(500).end(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("HTTP server unavailable");
  const origin = "http://127.0.0.1:" + address.port;
  const url = origin + "/api/staff/products/receipts";
  try {
    await withFinancePackageFixture(async ({ finance, second, booking, member, actor, award, course1 }: any) => {
      mock.finance = finance;
      await finance.query(await readFile(new URL("../../../../../supabase/migrations/20261206113000_course_bag_package_refund.sql", import.meta.url), "utf8"));
      const bookingMember = (await booking.query("select id from customers")).rows[0].id;
      async function purchase(sessions: number) {
        return (await finance.query(`select public.course_bag_settle_finance_package($1,$2,1,$3,$4,$5,
          'course-a',$6,$7,'test-branch',$8) as value`,
          [randomUUID(),award,member,bookingMember,course1,sessions,actor,JSON.stringify([{method:"CASH",amount:sessions*1140,id:randomUUID()}])])).rows[0].value;
      }
      const fresh = await purchase(5), used = await purchase(8);
      const send = (order: typeof fresh, confirm = false, overrides: object = {}, source = origin) => fetch(url, {
        method:"POST",headers:{origin:source,"Content-Type":"application/json"},body:JSON.stringify({
          organizationId:"org-the-enjoye",action:confirm?"confirmPackageRefund":"preparePackageRefund",
          transactionId:order.receiptId,amountMinor:order.amount,reason:"fixture full refund",
          refundConfirmed:confirm,...overrides,
        }),
      });
      const read = async (user = member) => (await finance.query("select public.course_bag_member_package_rights($1) as value",[user])).rows[0].value.records;
      const postDeduction = (conn: any, order: typeof fresh) => conn.query(`insert into public.package_ledger_entries
        (organization_id,customer_package_id,customer_id,type,session_delta,created_by_staff_id)
        values($1,$2,$3,'REDEMPTION',-1,'staff-fixture')`,[org,order.packageId,member]);
      async function expectLock(conn: any, blocked: any) {
        for (let attempt = 0; attempt < 100; attempt++) {
          if ((await conn.query("select wait_event_type from pg_stat_activity where pid=$1",[blocked.processID])).rows[0]?.wait_event_type==="Lock") return;
          await delay(5);
        }
        throw Error("Expected the competing connection to wait on the package row");
      }

      mock.role="STAFF";
      expect((await send(fresh)).status).toBe(403);
      mock.role="MANAGER";
      expect((await send(fresh,false,{},"https://example.invalid")).status).toBe(403);
      mock.locations=["different-branch"];
      expect((await send(fresh)).status).toBe(409);
      mock.locations=["test-branch"];
      expect((await send(fresh,true)).status).toBe(409);
      expect((await send(fresh,false,{amountMinor:1})).status).toBe(409);
      expect(await read(randomUUID())).toEqual([]);
      expect((await read())[0].purchaseHistory.map((x: any)=>x.status)).toEqual(["paid","paid"]);

      try {
        await finance.query("begin");
        expect(await (await send(fresh)).json()).toMatchObject({ stage:"reserved" });
        const attempted = postDeduction(second,fresh).then(()=>null,(error: Error)=>error.message);
        await expectLock(finance,second);
        await finance.query("commit");
        expect(await attempted).toContain("無法扣堂");
      } finally { await finance.query("rollback"); }
      expect((await read())[0].purchaseHistory[0]).toMatchObject({status:"refund_review",remainingPackageSessions:0});
      mock.user="staff-different";
      expect((await send(fresh)).status).toBe(409);
      expect((await send(fresh,true)).status).toBe(409);
      mock.user="staff-fixture";

      await finance.query(`create function refund_fixture_failure() returns trigger language plpgsql as
        $$ begin raise exception 'fixture posting failure'; end; $$;
        create trigger refund_fixture_failure before update on public.transactions
        for each row when (new.status='VOIDED') execute function refund_fixture_failure()`);
      expect((await send(fresh,true)).status).toBe(409);
      expect((await finance.query("select status from public.transactions where id=$1",[fresh.receiptId])).rows[0].status).toBe("COMPLETED");
      expect((await finance.query("select status from public.customer_packages where id=$1",[fresh.packageId])).rows[0].status).toBe("ACTIVE");
      expect((await finance.query("select count(*)::int as total from public.package_ledger_entries where customer_package_id=$1",[fresh.packageId])).rows[0].total).toBe(1);
      await finance.query("drop trigger refund_fixture_failure on public.transactions");
      expect(await (await send(fresh,true)).json()).toMatchObject({ stage:"refunded" });
      expect(await (await send(fresh,true)).json()).toMatchObject({ stage:"refunded" });
      expect((await finance.query("select count(*)::int as total,sum(session_delta)::int as balance from public.package_ledger_entries where customer_package_id=$1",[fresh.packageId])).rows[0])
        .toEqual({total:2,balance:0});
      await expect(postDeduction(second,fresh)).rejects.toThrow("無法扣堂");
      expect((await read())[0]).toMatchObject({remainingPurchaseSessions:7,
        purchaseHistory:[{status:"refunded",remainingPackageSessions:0},{status:"paid",remainingPackageSessions:8}]});

      try {
        await second.query("begin");
        await postDeduction(second,used);
        const attempted = send(used);
        await expectLock(second,finance);
        await second.query("commit");
        expect(await (await attempted).json()).toMatchObject({ stage:"review" });
      } finally { await second.query("rollback"); }
      expect((await send(used,true)).status).toBe(409);
      expect((await finance.query("select status from public.transactions where id=$1",[used.receiptId])).rows[0].status).toBe("COMPLETED");
      expect((await read())[0].purchaseHistory[1]).toMatchObject({status:"refund_review",remainingPackageSessions:0});
      const history = await fetch(url + "?organizationId=org-the-enjoye&customerId=" + member + "&includeBagPackages=1");
      expect((await history.json()).receipts.map((row: any)=>row.packageRefundStage).sort()).toEqual(["refunded","review"]);
      expect((await finance.query(`select has_function_privilege('authenticated',
        'course_bag_package_refund(uuid,uuid,text[],text,text,bigint,boolean)','EXECUTE') as allowed`)).rows[0].allowed).toBe(false);
    });
  } finally { server.close(); }
}, 20000);

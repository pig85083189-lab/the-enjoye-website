// @vitest-environment node
import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const fixture = vi.hoisted(() => ({ db: null as any, org: "", location: "" }));

vi.mock("@/lib/staff-auth/server", () => ({
  getAuthenticatedStaffMembership: async () => ({ status: "ok", membership: {
    userId: "staff", role: "STAFF", isActive: true, locationIds: ["test-branch"],
  } }),
}));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({
    from: (table: string) => {
      const filters: Record<string, string> = {};
      const query = {
        select: () => query,
        eq: (column: string, value: string) => { filters[column] = value; return query; },
        order: () => query,
        maybeSingle: async () => ({ data: { id: table === "organizations" ? fixture.org : fixture.location } }),
        range: async (from: number, to: number) => {
          if (table !== "transactions") throw Error("Unexpected table");
          const result = await fixture.db.query(`
            select t.id,t.app_id,t.transaction_number,t.status,t.completed_at,t.voided_at,
              t.total_minor::integer, json_agg(json_build_object('id',i.id,'reference_id',i.reference_id,
                'quantity',i.quantity,'name_snapshot',i.name_snapshot,'unit_price_minor',i.unit_price_minor,
                'line_total_minor',i.line_total_minor)) as transaction_items
              from public.transactions t join public.transaction_items i on i.transaction_id=t.id
             where t.organization_id=$1 and t.customer_id=$2 and i.organization_id=$3 and i.type=$4
             group by t.id order by t.completed_at desc,t.id desc offset $5 limit $6
          `, [filters.organization_id, filters.customer_id, filters["transaction_items.organization_id"],
            filters["transaction_items.type"], from, to - from + 1]);
          return { data: result.rows };
        },
      };
      return query;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name !== "course_bag_atomic_unit_checkout") throw Error("Incorrect RPC");
      try {
        const values = Object.entries(args).map(([key, value]) => key === "p_items" ? JSON.stringify(value) : value);
        const {rows} = await fixture.db.query(`select public.${name}($1,$2,$3,$4,$5,$6,$7,$8) as receipt`,values);
        return { data: rows[0].receipt };
      } catch (error) { return { error }; }
    },
  }),
}));

it.skipIf(!process.env.TEST_PG_DRIVER)("replays a multi-bag payment and shows its receipt via the existing staff HTTP endpoints", async () => {
  const { verifyCourseBagLaunch } = await import("../../../../../scripts/course-bag-launch.integration.mjs");
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const url = "http://" + req.headers.host + req.url;
      const result = req.method === "POST" ? await POST(new Request(url, {
        method:"POST", headers:new Headers(req.headers as Record<string,string>), body:Buffer.concat(chunks),
      })) : await GET(new Request(url));
      res.writeHead(result.status,Object.fromEntries(result.headers));
      res.end(await result.text());
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test listener");
  const origin = "http://127.0.0.1:" + address.port, endpoint = origin + "/api/staff/products/receipts";
  try {
    await verifyCourseBagLaunch(async ({finance,org,member,location,receipt,requestId,bag}: any) => {
      Object.assign(fixture,{ db:finance,org,location });
      const payment = await fetch(endpoint,{
        method:"POST",headers:{origin,"Content-Type":"application/json"},body:JSON.stringify({
          organizationId:"org-the-enjoye",action:"settle",paymentConfirmed:true,customerId:member,
          locationId:"test-branch", requestId, method:"CASH", amountMinor:1000, items:[{productId:bag,quantity:2}],
        }),
      });
      expect(payment.status).toBe(200);
      expect(await payment.json()).toEqual({transactionId:receipt});
      const records = await fetch(endpoint+"?organizationId=org-the-enjoye&customerId="+member).then(r=>r.json());
      expect(records.receipts.find((r: any)=>r.id===receipt)).toMatchObject({
        status:"COMPLETED",total_minor:1000,transaction_items:[{quantity:2,reference_id:bag,line_total_minor:1000}],
      });
      expect(records.receipts.filter((r: any)=>r.id===receipt)).toHaveLength(1);
    });
  } finally { server.close(); }
},20000);

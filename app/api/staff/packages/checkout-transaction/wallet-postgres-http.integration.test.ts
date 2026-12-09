// @vitest-environment node
import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { POST } from "./route";

const test = vi.hoisted(() => ({ finance: null as any, actor: "", requestActor: "", loseResponse: false }));

vi.mock("@/lib/staff-auth/server", () => ({
  getServerStaffAuthUser: async () => test.requestActor ? { id: test.requestActor } : null,
  getAuthenticatedStaffMembership: async () => test.requestActor ? {
    status: "ok",
    membership: { isActive: true, role: "MANAGER", userId: "staff-fixture",
      authUserId: test.requestActor, locationIds: ["test-branch"] },
  } : { status: "unauthenticated" },
}));

vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({
    from: (table: string) => {
      const predicates: string[] = [];
      const args: unknown[] = [];
      let fields = "";
      const identifier = (value: string) => {
        if (!/^[a-z_]+$/.test(value)) throw Error("Unexpected test identifier");
        return value;
      };
      const run = async (limit?: number) => ({
        data: (await test.finance.query(
          `select ${fields} from public.${identifier(table)} where ${predicates.join(" and ")}${limit ? ` limit ${limit}` : ""}`,
          args
        )).rows,
        error: null,
      });
      const chain = {
        select: (names: string) => {
          fields = names.split(",").map(name => identifier(name) === "updated_at"
            ? "to_jsonb(updated_at) as updated_at" : ["total_minor","price_minor"].includes(name) ? name+"::int" : name).join(",");
          return chain;
        },
        eq: (column: string, value: unknown) => {
          args.push(value);
          predicates.push(`${identifier(column)}=$${args.length}`);
          return chain;
        },
        in: (column: string, values: unknown[]) => {
          args.push(values);
          predicates.push(`${identifier(column)}=any($${args.length})`);
          return run();
        },
        limit: run,
        then: (resolve: (value: unknown) => void, reject: (error: unknown) => void) => run().then(resolve, reject),
      };
      return chain;
    },
    rpc: async (name: string, params: Record<string, unknown>) => {
      const keys = Object.keys(params);
      const bindings = keys.map((key, i) => `${key}=>$${i + 1}`);
      try {
        const result = await test.finance.query(`select public.${name}(${bindings.join(",")}) value`,
          keys.map(key => Array.isArray(params[key]) ? JSON.stringify(params[key]) : params[key]));
        if (name === "finance_package_wallet_purchase_bridge" && test.loseResponse) {
          test.loseResponse = false;
          throw Error("Simulated loss after transaction commit");
        }
        return { data: result.rows[0].value, error: null };
      } catch (error) { return { data: null, error }; }
    },
  }),
}));

it.skipIf(!process.env.TEST_PG_DRIVER)("settles and recovers wallet package sales over HTTP", async () => {
  const { withFinancePackageFixture } = await import("../../../../../scripts/course-bag-finance-package-fixture.mjs");
  const { prepareWalletPurchaseFixture } = await import("../../../../../scripts/package-wallet-purchase-postgres.integration.mjs");
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const result = await POST(new Request(`http://${request.headers.host}${request.url}`, {
        method: "POST", body: Buffer.concat(chunks), headers: {
          origin: request.headers.origin ?? "", "content-type": "application/json",
        },
      }));
      response.writeHead(result.status, { "content-type": "application/json" }).end(await result.text());
    } catch (error) { response.writeHead(500).end(String(error)); }
  });
  try {
    vi.stubEnv("BEAUTY_OS_PACKAGE_FINANCE_BRIDGE_ENABLED", "1");
    vi.stubEnv("BEAUTY_OS_PACKAGE_WALLET_PURCHASE_ENABLED", "1");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("HTTP server unavailable");
    const origin = `http://127.0.0.1:${address.port}`;
    await withFinancePackageFixture(async ({ finance, booking, member, actor, course1 }: { finance: any; booking: any; member: string; actor: string; course1: string }) => {
      const { wallet, plan } = await prepareWalletPurchaseFixture(finance, member, course1);
      const bookingSource = await booking.query("select app_id from checkout_drafts where app_id='booked'");
      expect(bookingSource.rowCount).toBe(1);
      Object.assign(test, { finance, actor, requestActor: "", loseResponse: false });
      const payload = { action: "OPEN", organizationId: "org-the-enjoye", locationId: "test-branch",
        customerId: "fixture-member", packageDefinitionId: "wallet-package" };
      const post = (body: object) => fetch(origin + "/api/staff/packages/checkout-transaction", {
        method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      expect((await post({ ...payload, checkoutAppId: "http-forbidden" })).status).toBe(401);
      test.requestActor = actor;
      async function open(checkoutAppId: string) {
        const result = await post({ ...payload, checkoutAppId });
        const body = await result.json();
        expect(result.status, JSON.stringify(body)).toBe(200);
        return { action: "WALLET_SETTLE", checkoutAppId, expectedUpdatedAt: body.bundle.draft.updatedAt };
      }
      const full = [{ method: "STORED_VALUE", amount: 1_000 }];
      const first = { ...await open("http-wallet-full"), payments: full };
      test.loseResponse = true;
      expect((await post(first)).status).toBe(409);
      const replay = await post(first);
      const recovered = await replay.json();
      expect(replay.status, JSON.stringify(recovered)).toBe(200);
      expect(recovered.bundle.customerPackageDbId).toBeTruthy();
      const mixed = await post({ ...await open("http-wallet-mixed"),
        payments: [{ method: "STORED_VALUE", amount: 700 }, { method: "TRANSFER", amount: 300 }] });
      expect(mixed.status, await mixed.text()).toBe(200);
      const insufficient = await post({ ...await open("http-insufficient"), payments: full });
      expect(insufficient.status).toBe(409);
      expect(await insufficient.json()).toEqual({ error: "儲值金餘額不足，本次未扣款" });
      await finance.query("update package_definitions set is_active=false where id=$1", [plan]);
      const original = await (await post(first)).json();
      expect(original.bundle.transaction.id).toBe(recovered.bundle.transaction.id);
      const totals = await finance.query(`select count(*) filter(where type='PAYMENT')::int debits,
        sum(amount_delta_minor)::int balance from stored_value_ledger_entries where account_id=$1`, [wallet]);
      expect(totals.rows).toEqual([{ debits: 2, balance: 800 }]);
    });
  } finally {
    server.close();
    vi.unstubAllEnvs();
  }
}, 30000);

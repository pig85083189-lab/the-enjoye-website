// @vitest-environment node
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { POST } from "./route";

type Database = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
const state = vi.hoisted(() => ({ db: null as Database | null, actor: "", role: "MANAGER", dropResponse: false }));
const organizationId = "org-the-enjoye";
vi.mock("@/lib/staff-auth/server", () => ({
  getAuthenticatedStaffMembership: async () => ({
    status: "ok", membership: { isActive: true, role: state.role, locationIds: ["test-branch"] },
  }),
  getServerStaffAuthUser: async () => ({ id: state.actor }),
}));
vi.mock("@/lib/supabase/beauty-os-finance", () => ({
  createBeautyOsFinanceClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({
      data: (await state.db!.query("select id from organizations where app_id=$1",[organizationId])).rows[0],
    }) }) }) }),
    rpc: async (_: string, args: Record<string, unknown>) => {
      try {
        const result = await state.db!.query("select finance_package_purchase_refund($1,$2,$3,$4,$5,$6,$7) result",
          [args.p_org,args.p_actor,args.p_action,args.p_target,args.p_reason,
            args.p_evidence && JSON.stringify(args.p_evidence),args.p_locations]);
        if (state.dropResponse && args.p_action === "complete") {
          state.dropResponse = false;
          return { error: { message: "simulated_response_loss_after_commit" } };
        }
        return { data: result.rows[0].result };
      } catch (error) { return { error }; }
    },
  }),
}));

it.skipIf(!process.env.TEST_PG_DRIVER)("restores wallet only after proof and recovers HTTP response loss",async()=>{
  const { withFinancePackageFixture } = await import("../../../../../scripts/course-bag-finance-package-fixture.mjs");
  const { prepareWalletPurchaseFixture } = await import("../../../../../scripts/package-wallet-purchase-postgres.integration.mjs");
  const require = createRequire(import.meta.url);
  const browserPath = process.env.REFUND_TEST_CHROMIUM;
  const playwrightPath = process.env.REFUND_TEST_PLAYWRIGHT;
  const bundle = browserPath && playwrightPath ? (await require("esbuild").build({
    absWorkingDir:process.cwd(), write:false, bundle:true, jsx:"automatic", tsconfig:"tsconfig.json",
    stdin:{ loader:"tsx", resolveDir:process.cwd(), contents:`
      import {createRoot} from "react-dom/client";
      import {PackageRefundPanel} from "./features/packages/PackageRefundPanel";
      createRoot(document.getElementById("root")).render(<PackageRefundPanel organizationId="org-the-enjoye"/>);
    ` },
  })).outputFiles[0].text : null;
  const server = createServer(async(request,response)=>{
    if (bundle && request.url==="/") {
      response.writeHead(200,{"Content-Type":"text/html"}).end('<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script src="/fixture.js"></script>');
      return;
    }
    if (bundle && request.url==="/fixture.js") {
      response.writeHead(200,{"Content-Type":"application/javascript"}).end(bundle);
      return;
    }
    try {
      const chunks: Buffer[] = [];
      for await(const chunk of request) chunks.push(chunk);
      const result = await POST(new Request(`http://${request.headers.host}${request.url}`, {
        method:"POST", body:Buffer.concat(chunks), headers:{origin:request.headers.origin??""},
      }));
      response.writeHead(result.status,{"Content-Type":"application/json"}).end(await result.text());
    } catch { response.writeHead(500).end(); }
  });
  try {
    vi.stubEnv("BEAUTY_OS_PACKAGE_FINANCE_BRIDGE_ENABLED","1");
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const address=server.address();
    if (!address || typeof address==="string") throw Error("HTTP fixture unavailable");
    const origin=`http://127.0.0.1:${address.port}`;
    await withFinancePackageFixture(async ({ finance,member,actor,course1 }:
      {finance:Database;member:string;actor:string;course1:string})=>{
      const { wallet,plan } = await prepareWalletPurchaseFixture(finance,member,course1);
      await finance.query(await readFile("supabase/migrations/20261209100000_package_purchase_refund.sql","utf8"));
      await finance.query("select set_config('request.jwt.claim.role','service_role',false)");
      Object.assign(state,{db:finance,actor,role:"STAFF"});
      const opened=(await finance.query(`select finance_package_checkout_bridge(
        'OPEN',$1,'package-sale-http-refund','fixture-member','test-branch','wallet-package') result`,[actor])).rows[0].result;
      const paid=(await finance.query(`select finance_package_wallet_purchase_bridge(
        'WALLET_SETTLE',$1,'package-sale-http-refund',null,null,null,$2,$3,$4) result`,
        [actor,opened.draft.updatedAt,JSON.stringify([{id:"wallet",method:"STORED_VALUE",amount:400},
          {id:"transfer",method:"TRANSFER",amount:600}]),plan])).rows[0].result;
      const target=paid.transaction.transactionNumber;
      const post=(action:string,extra:object={},sentOrigin=origin)=>fetch(origin+"/api/staff/packages/refund",{
        method:"POST",headers:{origin:sentOrigin,"Content-Type":"application/json"},
        body:JSON.stringify({organizationId,target,action,confirmed:true,...extra}),
      });
      expect((await post("lookup",{},"https://other.invalid")).status).toBe(403);
      expect((await post("request",{reason:"退款測試"})).status).toBe(403);
      state.role="MANAGER";
      expect((await post("request",{reason:"退款測試"})).status).toBe(200);
      const pending=await (await post("lookup")).json();
      expect(pending.stage).toBe("reserved");
      expect((await post("complete",{evidence:{}})).status).toBe(400);
      const transfer=pending.payments.find((item:{method:string})=>item.method==="TRANSFER");
      const evidence={ [transfer.id]:"ISOLATED-BANK-REFERENCE" };
      expect((await post("record_proof",{evidence})).status).toBe(200);
      expect((await (await post("lookup")).json()).proofs).toEqual(evidence);
      if (browserPath && playwrightPath) {
        const {chromium}=require(playwrightPath);
        const browser=await chromium.launch({executablePath:browserPath,args:["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"]});
        try {
          for (const width of [390,1440]) {
            const page=await browser.newPage({viewport:{width,height:820},isMobile:width===390,hasTouch:width===390});
            page.setDefaultTimeout(7000);
            await page.goto(origin);
            await page.getByText("正式套票退款與作廢",{exact:true}).click();
            await page.getByLabel("原始收據編號",{exact:true}).fill(target);
            await page.getByRole("button",{name:"查詢原交易"}).click();
            await page.getByText(/退款待處理，套票已暫停使用/).waitFor();
            await page.getByText(/轉帳退款證明已登錄：ISOLATED-BANK-REFERENCE/).waitFor();
            expect(await page.getByRole("button",{name:"確認退款及作廢"}).isDisabled()).toBe(true);
            if (width===1440) {
              state.dropResponse=true;
              await page.getByRole("checkbox",{name:/已核對收據及所有實際退款證明/}).check();
              await page.getByRole("button",{name:"確認退款及作廢"}).click();
              await page.getByText(/交易狀態待確認/).waitFor();
              await page.getByRole("button",{name:"查詢原交易"}).click();
              await page.getByText(/已完成退款及作廢/).waitFor();
            }
            await page.close();
          }
          console.log("PASS: desktop/mobile Chromium refund panel against the real isolated HTTP API");
        } finally { await browser.close(); }
      }
      state.dropResponse=true;
      expect((await post("complete",{evidence})).status).toBe(409);
      expect((await (await post("lookup")).json()).stage).toBe("refunded");
      expect((await (await post("complete",{evidence})).json()).stage).toBe("refunded");
      const ledger=(await finance.query(`select amount_delta_minor::int amount from stored_value_ledger_entries
        where account_id=$1 and type='REVERSAL'`,[wallet])).rows;
      expect(ledger).toEqual([{amount:400}]);
    });
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
},30000);

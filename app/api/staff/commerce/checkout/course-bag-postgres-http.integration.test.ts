// @vitest-environment node
import {createServer} from "node:http";
import {once} from "node:events";
import {expect,it,vi} from "vitest";
import { POST } from "./route";

const adapters = vi.hoisted(() => ({
  fixture: null as any,
  settlementCalls: 0,
}));

function queryResult(run:()=>Promise<{rows:any[]}>) {
  return run().then(r=>({data:r.rows[0]?.value??null,error:null}),error=>({data:null,error}));
}
function table(data:object) {
  const chain={select:()=>chain,eq:()=>chain,maybeSingle:async()=>({data})};
  return chain;
}
vi.mock("@/lib/commerce/commerce-remote-write-flag",()=>({isCommerceRemoteWritePilotEnabled:()=>true}));
vi.mock("@/lib/staff-auth/server",()=>({getAuthenticatedStaffMembership:async()=>({
  status:"ok",membership:{isActive:true,role:"MANAGER",locationIds:["test-location"]},
}),getServerStaffAuthUser:async()=>({id:adapters.fixture.actor})}));
vi.mock("@/lib/supabase/server",()=>({createClient:async()=>({
  from:()=>table({id:adapters.fixture.draft,customer_id:adapters.fixture.bookingCustomer,location_id:"test-location"}),
  rpc:(name:string,args:Record<string,string>)=>{
    if(name!=="course_bag_settle_prepared_checkout") throw new Error("Unexpected settlement "+name);
    adapters.settlementCalls++;
    return queryResult(()=>adapters.fixture.booking.query("select course_bag_settle_prepared_checkout($1) value",[args.p_checkout]));
  },
})}));
vi.mock("@/lib/supabase/admin",()=>({createServiceRoleClient:()=>({
  from:(name:string)=>{
    if(name!=="course_bag_booking_settlement_plans") return table({app_id:"test-location"});
    const {booking}=adapters.fixture;
    return {
      select:()=>({eq:(_:string,id:string)=>({maybeSingle:()=>queryResult(()=>booking.query(
        "select to_jsonb(p) value from course_bag_booking_settlement_plans p where checkout_id=$1",[id],
      ))})}),
      update:()=>({eq:(_:string,id:string)=>queryResult(()=>booking.query(
        "update course_bag_booking_settlement_plans set hold_confirmed=true where checkout_id=$1 returning true value",[id],
      ))}),
    };
  },
  rpc:(name:string,args:Record<string,string>)=>{
    const {booking}=adapters.fixture;
    if(name==="course_bag_find_checkout_enrollment")
      return queryResult(()=>booking.query("select course_bag_find_checkout_enrollment($1) value",[args.p_draft]));
    if(name==="course_bag_read_booking_payment_evidence")
      return queryResult(()=>booking.query("select course_bag_read_booking_payment_evidence($1) value",[args.p_checkout]));
    if(name==="course_bag_read_recovered_checkout")
      return queryResult(()=>booking.query("select course_bag_read_recovered_checkout($1,$2) value",[args.p_checkout,args.p_receipt]));
    throw new Error("Unexpected booking RPC "+name);
  },
})}));
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>({
  rpc:(name:string,args:Record<string,unknown>)=>{
    if(name==="course_bag_request_checkout_hold")
      return queryResult(()=>adapters.fixture.finance.query(
        "select course_bag_request_checkout_hold($1,$2,$3,$4,$5,$6,$7) value",
        [args.p_checkout,args.p_draft,args.p_finance_customer,args.p_booking_customer,args.p_staff,args.p_original_total,JSON.stringify(args.p_lines)],
      ));
    if(name!=="course_bag_recover_verified_checkout") throw new Error("Unexpected finance RPC "+name);
    return queryResult(()=>adapters.fixture.finance.query(
      "select course_bag_recover_verified_checkout($1,$2,$3,$4,$5,$6) value",
      [args.p_checkout,args.p_draft,args.p_booking_customer,args.p_receipt,args.p_amount,args.p_settled_at],
    ));
  },
})}));
vi.mock("@/lib/persistence/commerce-mapping",()=>({commerceBundleFromRemoteJson:(value:unknown)=>value}));

it.skipIf(!process.env.TEST_PG_DRIVER)("retries the production HTTP route against two isolated PostgreSQL databases",async()=>{
  vi.stubEnv("COURSE_BAG_FORMAL_RECOVERY_ENABLED","true");
  vi.stubEnv("COURSE_BAG_FORMAL_SETTLEMENT_ENABLED","true");
  const server=createServer(async(req,res)=>{
    try {
      const chunks=[];
      for await(const chunk of req) chunks.push(chunk);
      const response=await POST(new Request(`http://${req.headers.host}${req.url}`,{
        method:"POST",headers:{"content-type":"application/json",origin:req.headers.origin??""},
        body:Buffer.concat(chunks).toString(),
      }));
      res.writeHead(response.status,{"content-type":"application/json"});
      res.end(await response.text());
    } catch (error) { res.writeHead(500);res.end(String(error)); }
  });
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const address=server.address();
    if (!address || typeof address==="string") throw new Error("Missing test server address");
    const origin=`http://127.0.0.1:${address.port}`;
    const {runObservedRedemption}=await import("../../../../../scripts/course-bag-observed-redemption.integration.mjs");
    await runObservedRedemption({httpRecovery:async(fixture: any)=>{
      adapters.fixture=fixture;
      const send=()=>fetch(origin+"/api/staff/commerce/checkout",{
        method:"POST",headers:{origin,"content-type":"application/json"},
        body:JSON.stringify({action:"settle",draftId:"course-draft",expectedUpdatedAt:"2026-12-06T00:00:00Z"}),
      });
      const failure=await send();
      expect(failure.status,await failure.text()).toBe(503);
      expect((await fixture.finance.query("select count(*)::int n from course_bag_checkout_redemptions")).rows[0].n).toBe(0);
      await fixture.finance.query("delete from course_bag_refund_reviews");
      const retry=await send();
      expect(retry.status).toBe(200);
      expect((await retry.json()).bundle.draft.total).toBe(3979);
      expect((await fixture.booking.query("select count(*)::int n from transactions")).rows[0].n).toBe(1);
      expect(adapters.settlementCalls).toBe(1);
    }});
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
},20000);

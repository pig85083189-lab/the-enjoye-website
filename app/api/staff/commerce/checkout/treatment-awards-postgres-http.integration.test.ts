// @vitest-environment node
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect,it,vi } from "vitest";
import { POST } from "./route";

const ctx=vi.hoisted(()=>({current:null as any, failFinalize:false}));
function scalar(db:any,name:string,args:Record<string,unknown>){
  if(!/^[a-z_0-9]+$/.test(name)||Object.keys(args).some(key=>!/^[a-z_0-9]+$/.test(key))) throw Error("Unknown test RPC");
  const params=Object.entries(args);
  const values=params.map(([,value])=>value&&typeof value==="object"?JSON.stringify(value):value);
  const names=params.map(([key],index)=>key+"=>$"+(index+1)).join(",");
  const table = name === "special_activity_treatment_award_options";
  return db.query((table?"select * from public.":"select public.")+name+"("+names+")"+(table?"":" value"),values)
    .then((result:any)=>({data:table?result.rows:result.rows[0]?.value,error:null}),(error:unknown)=>({data:null,error}));
}
vi.mock("@/lib/commerce/commerce-remote-write-flag",()=>({isCommerceRemoteWritePilotEnabled:()=>true}));
vi.mock("@/lib/staff-auth/server",()=>({
  getAuthenticatedStaffMembership:async()=>({status:"ok",membership:{isActive:true,role:"MANAGER",authUserId:ctx.current.actor}}),
  getServerStaffAuthUser:async()=>({id:ctx.current.actor}),
}));
vi.mock("@/lib/supabase/admin",()=>({createServiceRoleClient:()=>({
  rpc:(name:string,args:Record<string,unknown>)=>scalar(ctx.current.booking,name,args),
  from:(table:string)=>{
    if(table!=="special_activity_treatment_booking")throw Error(table);
    const chain={select:()=>chain,eq:()=>chain,neq:()=>chain,
      maybeSingle:async()=>({data:(await ctx.current.booking.query("select id,actor,state,request from special_activity_treatment_booking where draft_id=$1 and state<>'rejected'",[ctx.current.draft])).rows[0]??null})};
    return chain;
  },
})}));
vi.mock("@/lib/supabase/server",()=>({createClient:async()=>({
  rpc:(name:string,args:Record<string,unknown>)=>scalar(ctx.current.booking,name,args),
  from:(table:string)=>{
    let reference:string;
    const chain={select:()=>chain,limit:async()=>({data:(await ctx.current.booking.query("select id,app_id,name_snapshot from checkout_items where checkout_draft_id=$1",[ctx.current.draft])).rows,error:null}),eq:(key:string,value:string)=>{if(key==="app_id")reference=value;
      if(table==="checkout_payments"&&key==="checkout_draft_id")return Promise.resolve({data:[{method:"CASH"}],error:null});
      return chain;},
      maybeSingle:async()=>({data:table==="services"?{id:ctx.current.courses[reference]}:{id:ctx.current.draft},error:null})};
    return chain;
  },
})}));
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>({
  rpc:(name:string,args:Record<string,unknown>)=>{
    if(name==="special_activity_finalize_treatment_awards"&&ctx.failFinalize)return Promise.resolve({data:null,error:{code:"TEST_OUTAGE"}});
    return scalar(ctx.current.finance,name,args);
  },
})}));
vi.mock("@/lib/commerce/course-bag-checkout-quote",async original=>{
  const next=await original<typeof import("@/lib/commerce/course-bag-checkout-quote")>();
  const clients=await import("@/lib/supabase/server");
  const finance=await import("@/lib/supabase/beauty-os-finance");
  return {...next,readCourseBagCheckoutScope:async()=>({
    booking:await clients.createClient(),finance:finance.createBeautyOsFinanceClient(),
    row:{id:ctx.current.draft,customer_id:ctx.current.customer,updated_at:ctx.current.revision},
    customer:ctx.current.member,items:(await ctx.current.booking.query("select id,app_id,type,reference_id,name_snapshot,quantity,unit_price_minor::int,line_total_minor::int,discount_amount_minor::int from checkout_items where checkout_draft_id=$1",[ctx.current.draft])).rows,
  })};
});

it.skipIf(!process.env.TEST_PG_DRIVER)("recovers a multi-course mixed-tender Booking receipt against real locked Finance awards",async()=>{
  const server=createServer(async(req,res)=>{
    try{
      const body:Buffer[]=[];for await(const chunk of req)body.push(chunk);
      const response=await POST(new Request("http://"+req.headers.host+req.url,{
        method:"POST",headers:{origin:req.headers.origin??"","content-type":"application/json"},body:Buffer.concat(body).toString(),
      }));
      res.writeHead(response.status,{"content-type":"application/json"});res.end(await response.text());
    }catch(error){res.writeHead(500);res.end(String(error));}
  });
  try {
    vi.stubEnv("SPECIAL_ACTIVITY_TREATMENT_CHECKOUT_ENABLED","true");
    server.listen(0,"127.0.0.1");await once(server,"listening");
    const address=server.address();if(!address||typeof address==="string")throw Error("Test HTTP unavailable");
    const origin="http://127.0.0.1:"+address.port;
    const {verifyCourseBagLaunch}=await import("../../../../../scripts/course-bag-launch.integration.mjs");
    const {runFirstSettlement}=await import("../../../../../scripts/course-bag-first-settlement.integration.mjs");
    const migration=async(path:string)=>readFile("supabase/"+path,"utf8");
    await verifyCourseBagLaunch(undefined,async({finance,second,member,status}:any)=>{

      await finance.query(await migration("migrations/20261204220000_special_activity_redemption.sql"));
      await finance.query(await migration("migrations/20261207150000_course_bag_custom_awards.sql"));
      await finance.query(await migration("migrations/20261207190000_special_activity_participation.sql"));
      await finance.query(await migration("migrations/20261207200000_special_activity_award_rights.sql"));
      await finance.query(await migration("migrations/20261207213000_special_activity_retail_awards.sql"));
      const sale=await status();
      await finance.query(await migration("migrations/20261207223000_special_activity_treatment_awards.sql"));
      await runFirstSettlement({isolatedCheckout:async(bookingFixture:any)=>{
        const {booking,retry,actor,draft,customer,revision,lineA,lineB,org}=bookingFixture;
        await booking.query(await migration("booking/20261207223000_special_activity_treatment_booking.sql"));
        const [courseA,courseB,addon,activity]=Array.from({length:4},randomUUID);
        await booking.query("update checkout_items set reference_id=$1 where app_id='addon'",["booking-addon:"+addon]);
        const fOrg="62bd49b6-a4c3-4da1-b53e-4746923685f1";
        await finance.query("insert into member_booking_finance_identity_links(organization_id,booking_organization_id,booking_customer_id,finance_customer_id) values($1,$2,$3,$4)",[fOrg,org,customer,member]);
        await finance.query("insert into special_activity_designs(id,organization_id,title,status,published_design,qualification_activated_at) values($1,$2,'fixture','published','{\"drawEnabled\":true}',now())",[activity,fOrg]);
        const grant=(await finance.query("insert into special_activity_entitlements(activity_id,member_id,grant_key,granted) values($1,$2,$3,10) returning id",[activity,member,randomUUID()])).rows[0].id;
        async function award(type:string,scope:string,amount:number){
          const prize=(await finance.query("insert into special_activity_prize_inventory(activity_id,name,weight,initial_stock,remaining) values($1,'fixture',1,1,0) returning id",[activity])).rows[0].id;
          const id=randomUUID();
          await finance.query("insert into special_activity_draw_records(id,activity_id,member_id,entitlement_id,prize_id,request_id,prize_name,award_snapshot) values($1,$2,$3,$4,$5,$6,'fixture',$7)",
            [id,activity,member,grant,prize,randomUUID(),{type,uses:1,amount,minimum:0,stackable:true,addons:scope===addon,items:[{kind:"service",id:scope}]}]);
          return id;
        }
        const [fixed,free,percent,wrong]=[
          await award("fixed_price",courseA,1000),await award("free_service",courseB,0),await award("percent_coupon",addon,10),await award("cash_coupon",courseA,50),
        ];
        ctx.current={...bookingFixture,finance,member,courses:{"course-a":courseA,"course-b":courseB}};
        const addonLine=(await booking.query("select id from checkout_items where app_id='addon'")).rows[0].id;
        const selections=[{lineId:lineA,awardId:fixed},{lineId:lineB,awardId:free},{lineId:addonLine,awardId:percent}];
        const request=(action:string,activityAward?:object)=>fetch(origin+"/api/staff/commerce/checkout",{
          method:"POST",headers:{origin,"content-type":"application/json"},
          body:JSON.stringify({action,draftId:"course-draft",expectedUpdatedAt:revision,activityAward}),
        });
        expect((await request("activity_award_quote")).status).toBe(200);
        expect((await request("settle",{checkoutId:randomUUID(),selections:[{lineId:lineB,awardId:wrong}],confirmed:true,total:4849,payments:[{method:"CASH",amount:4849}]})).status).toBe(409);
        expect((await booking.query("select count(*)::int n from transactions")).rows[0].n).toBe(0);
        const checkoutId=randomUUID();
        const total=2170;
        const selection={checkoutId,selections,confirmed:true,total,payments:[{method:"CASH",amount:1000},{method:"CARD",amount:1170}]};
        ctx.failFinalize=true;
        const interrupted=await request("settle",selection);
        expect(interrupted.status,await interrupted.clone().text()).toBe(503);
        expect((await booking.query("select count(*)::int n from transactions")).rows[0].n).toBe(1);
        expect((await finance.query("select count(*)::int n from special_activity_award_uses where request_id=$1",[checkoutId])).rows[0].n).toBe(0);
        const evidence=(await retry.query("select special_activity_read_treatment_evidence($1) value",[checkoutId])).rows[0].value;
        expect(evidence.total).toBe(total);
        expect(evidence.tenders.map((row:any)=>row.amount)).toEqual([1000,1170]);
        expect(evidence.lines.reduce((sum:number,line:any)=>sum+line.regular,0)).toBe(4899);
        const held=(await second.query("select special_activity_treatment_uses_available($1,1) available",[fixed])).rows[0].available;
        expect(held).toBe(false);
        await expect(retry.query("update checkout_drafts set updated_at=now() where id=$1",[draft])).rejects.toThrow("activity_award_checkout_locked");
        const cash=(await finance.query("select special_activity_award_saving('cash_coupon',50,1800,'service') value")).rows[0].value;
        expect(Number(cash)).toBe(50);
        const secondDraft=randomUUID();
        const compete=await scalar(second,"special_activity_hold_treatment_awards",{
          p_org:fOrg,p_checkout:randomUUID(),p_member:member,p_draft:secondDraft,p_booking_customer:customer,
          p_lines:[{id:lineA,app:"a",scope:courseA,kind:"SERVICE",reference:"course-a",quantity:1,unit:1800,regular:1800}],
          p_selections:[{line_id:lineA,award_id:fixed}],p_total:1000,p_tenders:[{id:"second",method:"CASH",amount:1000}],
        });
        expect(compete.data?.state).toBe("rejected");
        ctx.failFinalize=false;
        expect((await request("settle")).status).toBe(200);
        expect((await request("settle",selection)).status).toBe(200);
        const concurrent=await Promise.all([finance,second].map(connection=>connection.query("select special_activity_finalize_treatment_awards($1,$2) value",[checkoutId,evidence])));
        expect(concurrent.map(r=>r.rows[0].value)).toEqual(["completed","completed"]);
        expect((await finance.query("select count(*)::int n from special_activity_award_uses where request_id=$1",[checkoutId])).rows[0].n).toBe(3);
        await booking.query("update transactions set status='VOIDED',voided_at=now() where id=$1",[evidence.receipt]);
        expect((await request("settle")).status).toBe(409);
        expect((await finance.query("select count(*)::int n from special_activity_treatment_receipts($1,$2,$3) where status='VOIDED'",[fOrg,activity,member])).rows[0].n).toBe(3);
        expect((await finance.query("select count(*)::int n from special_activity_treatment_receipts($1,$2,$3)",[fOrg,activity,randomUUID()])).rows[0].n).toBe(0);
        expect(await status()).toEqual(sale);
      }});
    });
  }finally{vi.unstubAllEnvs();server.close();}
},30000);

// @vitest-environment node
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {expect,it,vi} from "vitest";
import {POST} from "./route";

const fixture=vi.hoisted(()=>({finance:null as any,role:"MANAGER",imageAvailable:true}));
vi.mock("@/lib/staff-auth/server",()=>({getAuthenticatedStaffMembership:async()=>({
  status:"ok",membership:{role:fixture.role,isActive:true},
})}));
vi.mock("@/lib/supabase/beauty-os-finance",()=>({createBeautyOsFinanceClient:()=>({
  from(table:string) {
    let row:Record<string,unknown>|undefined;
    let insert=false;
    const filters:[string,unknown][]=[];
    const builder={
      eq(column:string,value:unknown){filters.push([column,value]);return builder;},
      select(){return builder;},
      insert(data:Record<string,unknown>){row=data;insert=true;return builder;},
      update(data:Record<string,unknown>){row=data;return builder;},
      async single(){
        const keys=Object.keys(row??{});
        const values=Object.values(row??{});
        const fieldList=keys.map((key,i)=>key+"=$"+(i+1)).join(",");
        const where=filters.map(([key],i)=>key+"=$"+(values.length+i+1)).join(" and ");
        const sql=insert?"insert into "+table+"("+keys.join(",")+") values("+keys.map((_,i)=>"$"+(i+1)).join(",")+") returning id"
          :row?"update "+table+" set "+fieldList+" where "+where+" returning id"
          :"select id from "+table+" where "+where;
        const result=await fixture.finance.query(sql,[...values,...filters.map(([,v])=>v)]);
        return result.rows.length===1?{data:result.rows[0]}:{error:true};
      },
    };
    return builder;
  },
  storage:{from:()=>({list:async (_:string,options:{search:string})=>({
    data:fixture.imageAvailable?[{name:options.search}]:[],
  })})},
})}));

it.skipIf(!process.env.TEST_PG_DRIVER)("isolates drafts from published records and rejects unauthorized and missing-image writes through HTTP",async()=>{
  const {withFinancePackageFixture}=await import("../../../../scripts/course-bag-finance-package-fixture.mjs");
  await withFinancePackageFixture(async ({finance}:any)=>{
    fixture.finance=finance;
    await finance.query(await readFile("supabase/member_campaign_popups.review.sql","utf8"));
    await finance.query(await readFile("supabase/migrations/20261208211000_member_campaign_popup_publication.sql","utf8"));
    await finance.query(await readFile("supabase/migrations/20261210123000_member_analysis_and_campaign_button.sql","utf8"));
    const server=createServer(async(req,res)=>{
      const chunks:Buffer[]=[];
      for await(const chunk of req)chunks.push(chunk);
      const result=await POST(new Request("http://"+req.headers.host+"/",{headers:req.headers as Record<string,string>,
        method:"POST",body:Buffer.concat(chunks).toString()}));
      res.writeHead(result.status,{"content-type":"application/json"});res.end(await result.text());
    }).listen(0,"127.0.0.1");
    try{
      await once(server,"listening");
      const address=server.address();
      if (!address || typeof address==="string") throw Error("HTTP server unavailable");
      const origin="http://127.0.0.1:"+address.port;
      const post=(body:object)=>fetch(origin,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
      const base={organizationId:"org-the-enjoye",title:"隔離活動",image_url:"",href:"/member/special-activities",
        button_label:"前往活動",enabled:false,allow_dismiss:true,frequency:"daily",priority:1,
        starts_at:"2026-12-08T20:00:00+08:00",ends_at:"2026-12-10T20:00:00+08:00"};
      const url=()=> "https://bfzquejrtgqzzarhkiya.supabase.co/storage/v1/object/public/member-points-gift-images/62bd49b6-a4c3-4da1-b53e-4746923685f1/"+randomUUID()+".png";
      const state=async()=> (await finance.query("select enabled,image_url,draft,revision,starts_at,show_button,href,frequency from member_campaign_popups")).rows[0];
      fixture.role="STAFF";
      expect((await post({...base,action:"draft"})).status).toBe(403);
      fixture.role="MANAGER";
      const draft=await post({...base,action:"draft"});
      expect(draft.status,await draft.clone().text()).toBe(200);
      const {id}=await draft.json();
      expect(await state()).toMatchObject({enabled:false,image_url:"",draft:{title:base.title}});
      expect((await post({...base,id,action:"publish"})).status).toBe(400);
      fixture.imageAvailable=false;
      expect((await post({...base,id,image_url:url(),action:"publish"})).status).toBe(400);
      fixture.imageAvailable=true;
      const first=url();
      expect((await post({...base,id,image_url:first,action:"publish"})).status).toBe(200);
      const previous=await state();
      expect(previous).toMatchObject({enabled:true,image_url:first,draft:null,show_button:true,starts_at:new Date("2026-12-08T12:00:00Z")});
      expect((await post({...base,id,show_button:false,action:"draft"})).status).toBe(200);
      expect(await state()).toMatchObject({enabled:true,image_url:first,revision:previous.revision,show_button:true,draft:{image_url:"",show_button:false}});
      const next=url();
      expect((await post({...base,id,image_url:next,show_button:false,frequency:"once",action:"publish"})).status).toBe(200);
      expect(await state()).toMatchObject({enabled:true,image_url:next,draft:null,show_button:false,href:base.href,frequency:"once"});
      expect((await state()).revision).not.toBe(previous.revision);
      expect((await post({...base,id,action:"disable"})).status).toBe(200);
      expect(await state()).toMatchObject({enabled:false,image_url:next});
    } finally {server.close();}
  });
},20_000);

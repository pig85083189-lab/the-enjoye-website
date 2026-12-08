const { mkdtempSync, rmSync, existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const dir = mkdtempSync(join(tmpdir(), "member-bag-http-"));
const define = {
  "next/server": "exports.NextResponse={json:(data,opts)=>Response.json(data,opts)};",
  "next/headers": "exports.cookies=async()=>globalThis.__memberBagCookie.getStore();",
  "server-only": "",
  "@supabase/supabase-js": "exports.createClient=(url)=>globalThis.__memberBagDatabase(url);",
  "../../../../../lib/beauty-os/verified-booking-finance-pair": "exports.resolveVerifiedBookingFinancePair=()=>{throw Error('unexpected generic draw');};",
};
// Virtual modules are handled through esbuild's async plugin API below.
exports.prepare = async () => {
  const memberRoot = process.env.TEST_MEMBER_APP_ROOT;
  if (!memberRoot || !existsSync(join(memberRoot,"app/api/member/special-activities/draw/route.ts"))) {
    throw Error("TEST_MEMBER_APP_ROOT must point to the member candidate source");
  }
  await require("esbuild").build({
    entryPoints: [
      join(memberRoot, "app/api/member/special-activities/draw/route.ts"),
      join(memberRoot, "lib/line-auth.ts"),
    ],
    outdir: dir, bundle: true, platform: "node", format: "cjs", outExtension:{".js":".cjs"},
    plugins: [{name:"isolated-member-transport",setup(builder) {
      builder.onResolve({filter:/.*/}, a => Object.hasOwn(define,a.path) ? {path:a.path,namespace:"test"} : null);
      builder.onLoad({filter:/.*/,namespace:"test"}, a => ({contents:define[a.path],loader:"js"}));
    }}],
  });
  const route = require(join(dir,"app/api/member/special-activities/draw/route.cjs"));
  const auth = require(join(dir,"lib/line-auth.cjs"));
  return { ...route, ...auth, cleanup:()=>rmSync(dir,{recursive:true,force:true}) };
};

exports.serve = async (finance, booking) => {
  const {AsyncLocalStorage} = require("node:async_hooks");
  const {createServer} = require("node:http");
  const h = await exports.prepare();
  globalThis.__memberBagCookie = new AsyncLocalStorage();
  globalThis.__memberBagDatabase = url => {
    const db = url === "https://knccefcxncglgpmvgqlp.supabase.co" ? booking : finance;
    return {
      from(table) {
        if (!["member_contact_profiles","member_line_customer_links","line_customer_bindings","customers",
          "organizations","member_finance_binding_challenges"].includes(table)) throw Error(table);
        let fields, ordering = "", cap = 2;
        const args=[], clauses=[];
        const field = key => {
          if (!/^[a-z_]+$/.test(key)) throw Error("Invalid fixture field");
          return key;
        };
        async function read(single) {
          const query="select "+fields+" from public."+table+(clauses.length?" where "+clauses.join(" and "):"")+ordering+" limit "+cap;
          const {rows}=await db.query(query,args);
          return {data:single ? rows[0]??null : rows,error:null};
        }
        return {
          select(cols){ fields=cols.split(",").map(field).join(",");return this; },
          eq(key,value){ args.push(value);clauses.push(field(key)+"=$"+args.length);return this; },
          not(key){ clauses.push(field(key)+" is not null");return this; },
          in(key,ids){ args.push(ids);clauses.push(field(key)+"=any($"+args.length+"::uuid[])");return this; },
          order(key){ ordering=" order by "+field(key)+" desc";return this; },
          limit(n){cap=n;return read(false);},
          maybeSingle(){return read(true);},
        };
      },
      async rpc(name, input) {
        const queries = {
          special_activity_top_up_member_order:["p_org","p_member","p_activity","p_order"],
          special_activity_free_bag_member_booking_source:["p_org","p_activity","p_member","p_unit"],
          special_activity_free_bag_member_draw:["p_org","p_activity","p_member","p_unit"],
          special_activity_booking_receipts:["p_since","p_ids"],
          special_activity_record_booking_evidence:["p_org","p_receipts","p_checked_at"],
        };
        const fields=queries[name];
        if (!fields) throw Error("Unexpected RPC");
        try {
          const args=fields.map(key=>key==="p_receipts"?JSON.stringify(input[key]):input[key]);
          const binds=fields.map((key,index)=>key+"=>$"+(index+1)).join(",");
          const r=await db.query("select public."+name+"("+binds+") value",args);
          return {data:r.rows[0].value,error:null};
        } catch(error) { return {data:null,error}; }
      },
    };
  };
  const env = {
    VERCEL_ENV:"production",BEAUTY_OS_SUPABASE_URL:"https://bfzquejrtgqzzarhkiya.supabase.co",
    BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY:"fixture",BOOKING_PRODUCTION_SUPABASE_URL:"https://knccefcxncglgpmvgqlp.supabase.co",
    BOOKING_PRODUCTION_SUPABASE_SERVICE_ROLE_KEY:"fixture",MEMBER_SESSION_SECRET:"isolated-secret-used-only-for-cookie-fixtures",
  };
  const previous = Object.fromEntries([...Object.keys(env),"MEMBER_PUBLIC_URL"].map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  const server=createServer(async(req,res)=>{
    try {
      const body=[];for await(const b of req)body.push(b);
      const headers=Object.fromEntries(Object.entries(req.headers).filter(([,v])=>typeof v==="string"));
      const cookie=(req.headers.cookie??"").match(/(?:^|; )member_line_session=([^;]+)/);
      const response=await globalThis.__memberBagCookie.run({get:key=>key==="member_line_session"&&cookie?{value:cookie[1]}:undefined},
        ()=>h.POST(new Request(process.env.MEMBER_PUBLIC_URL + req.url,{method:"POST",headers,body:Buffer.concat(body)})));
      res.writeHead(response.status);res.end(await response.text());
    } catch(error) {res.writeHead(500);res.end(String(error));}
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const origin=process.env.MEMBER_PUBLIC_URL="http://127.0.0.1:"+server.address().port;
  return {session:h.encodeSession, draw(payload,token){
    return fetch(origin+"/api/member/special-activities/draw",{method:"POST",body:JSON.stringify(payload),
      headers:{origin,"content-type":"application/json",...(token?{cookie:"member_line_session="+token}:{})}});
  },close(){
    server.close();h.cleanup();
    for(const [k,v] of Object.entries(previous)) if(v===undefined)delete process.env[k];else process.env[k]=v;
    delete globalThis.__memberBagCookie;delete globalThis.__memberBagDatabase;
  }};
};

exports.seedMember = async (finance, booking, organization, member, subject) => {
  const {createHash}=require("node:crypto");
  const hash=createHash("sha256").update(subject).digest("hex");
  await finance.query("create table if not exists member_finance_binding_challenges(organization_id uuid,line_subject_hash text,status text,confirmed_at timestamptz,confirmed_customer_id uuid)");
  await booking.query("create table if not exists member_contact_profiles(organization_id uuid,line_user_id_hash text,display_name text,contact_phone text)");
  await finance.query("insert into member_line_customer_links(organization_id,customer_id,line_subject_hash,verified_at) values($1,$2,$3,now())",[organization,member,hash]);
  await booking.query("insert into member_contact_profiles(organization_id,line_user_id_hash,display_name,contact_phone) values('f59c48df-68d1-4718-822c-f03e21aa5d9d',$1,'隔離 LINE 會員','0900000000')",[hash]);
};

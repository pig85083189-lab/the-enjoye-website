import {NextResponse} from "next/server";
import {getAuthenticatedStaffMembership} from "@/lib/staff-auth/server";
import {createBeautyOsFinanceClient} from "@/lib/supabase/beauty-os-finance";
const headers={"Cache-Control":"private, no-store"};
const fail=(status:number,code:string)=>NextResponse.json({code},{status,headers});
async function scope(org:unknown){
 if(typeof org!=="string"||!org||org.length>120)return null;
 const auth=await getAuthenticatedStaffMembership({organizationId:org});
 if(auth.status!=="ok"||!["OWNER","MANAGER"].includes(auth.membership.role))return null;
 const db=createBeautyOsFinanceClient();if(!db)throw Error("CONFIG");
 const r=await db.from("organizations").select("id").eq("app_id",org).single();if(r.error||!r.data)throw Error("ORG");
 return {db,org:r.data.id};
}

export async function GET(req:Request){try{const s=await scope(new URL(req.url).searchParams.get("organizationId"));if(!s)return fail(403,"FORBIDDEN");const day=new Date(Date.now()+28800000).toISOString().slice(0,10);const month=day.slice(0,7)+"-01";const [a,b,c,d]=await Promise.all([s.db.from("member_daily_readings").select("*",{count:"exact",head:true}).eq("organization_id",s.org).eq("reading_date",day).not("completed_at","is",null),s.db.from("member_daily_checkins").select("*",{count:"exact",head:true}).eq("organization_id",s.org).eq("checkin_date",day),s.db.from("member_daily_readings").select("*",{count:"exact",head:true}).eq("organization_id",s.org).gte("reading_date",month).lte("reading_date",day).not("completed_at","is",null),s.db.from("member_daily_checkins").select("*",{count:"exact",head:true}).eq("organization_id",s.org).gte("checkin_date",month).lte("checkin_date",day)]);if([a,b,c,d].some(x=>x.error||x.count===null))return fail(503,"READ");const [rules,checkins,claims]=await Promise.all([s.db.from("member_daily_task_rules").select("rules").eq("organization_id",s.org).maybeSingle(),s.db.from("member_daily_checkins").select("member_hash,checkin_date").eq("organization_id",s.org).order("checkin_date",{ascending:false}).limit(100),s.db.from("member_daily_reward_claims").select("member_hash,task_id,period_key,reward_kind,reward_amount,created_at").eq("organization_id",s.org).order("created_at",{ascending:false}).limit(100)]);if(rules.error||checkins.error||claims.error)return fail(503,"READ");const names=new Map<string,string>((rules.data?.rules??[]).map((r:any)=>[r.id,r.name]));return NextResponse.json({rules:rules.data?.rules??[],checkins:(checkins.data??[]).map(r=>({member:r.member_hash.slice(0,12),date:r.checkin_date})),claims:(claims.data??[]).map(r=>({member:r.member_hash.slice(0,12),task:names.get(r.task_id)??r.task_id,period:r.period_key,kind:r.reward_kind,amount:r.reward_amount,time:r.created_at})),day,readingsToday:a.count,checkinsToday:b.count,readingsMonth:c.count,checkinsMonth:d.count},{headers})}catch{return fail(503,"UNAVAILABLE")}}

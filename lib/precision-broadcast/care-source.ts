import { createBeautyOsFinanceClient } from "@/lib/supabase/beauty-os-finance";
import { pendingCareEvents, defaultCareSettings, type CareSettings, type CareReason, type CareEvent } from "./care-rules";
type Db=NonNullable<ReturnType<typeof createBeautyOsFinanceClient>>;
export async function readCareEvents(db:Db,org:string,customerId:string,lastVisit:string|null,now:string,lineSubjectHash:string){
 const settingsResult=await db.from("precision_broadcast_care_settings").select("*").eq("organization_id",org).single();
 if(settingsResult.error||!settingsResult.data)throw Error("care settings unavailable");
 const settings={} as CareSettings;
 for(const key of Object.keys(defaultCareSettings) as CareReason[]){
 const days=settingsResult.data[key+"_days"],enabled=settingsResult.data[key+"_enabled"];
 if(typeof enabled!=="boolean"||!Number.isInteger(days)||days<0||days>365)throw Error("invalid care settings");
 settings[key]={days,enabled};
 }
 const events:CareEvent[]=[];
 const t=await db.from("treatments").select("id,completed_at,follow_up").eq("organization_id",org).eq("customer_id",customerId).eq("status","COMPLETED").not("completed_at","is",null).order("completed_at",{ascending:false}).limit(1).maybeSingle();
 if(t.error)throw Error("care treatment unavailable");
 if(t.data?.completed_at)events.push({reason:"post_treatment",sourceKey:t.data.id,date:t.data.completed_at});
 const suggested=t.data?.follow_up?.suggestedDate;
 if(t.data&&typeof suggested==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(suggested)&&Number.isFinite(Date.parse(suggested)))events.push({reason:"recommended_date",sourceKey:t.data.id+":"+suggested,date:suggested});
 if(lastVisit)events.push({reason:"inactive",sourceKey:lastVisit,date:lastVisit});
 const p=await db.from("customer_packages").select("id,expires_at").eq("organization_id",org).eq("customer_id",customerId).eq("status","ACTIVE").not("expires_at","is",null).limit(501);
 if(p.error||p.data.length>500)throw Error("care packages unavailable");
 for(const row of p.data){
 const b=await db.from("package_ledger_balances").select("ledger_balance").eq("organization_id",org).eq("customer_package_id",row.id).maybeSingle();
 if(b.error||!b.data)throw Error("care balance unavailable");
 if(Number(b.data.ledger_balance)>0&&row.expires_at)events.push({reason:"package_expiry",sourceKey:row.id+":"+row.expires_at,date:row.expires_at});
 }
 const a=await db.from("appointments").select("id").eq("organization_id",org).eq("customer_id",customerId).eq("status","BOOKED").gte("starts_at",now).limit(1);
 if(a.error)throw Error("care booking unavailable");
 const conversation=await db.from("live_consultation_conversations").select("id,completed_at").eq("organization_id",org).eq("line_subject_hash",lineSubjectHash).eq("status","completed").not("completed_at","is",null).order("completed_at",{ascending:false}).limit(1).maybeSingle();
 if(conversation.error)throw Error("care consultation unavailable");
 if(conversation.data?.completed_at&&!a.data.length){
 const booked=await db.from("appointments").select("id").eq("organization_id",org).eq("customer_id",customerId).neq("status","CANCELLED").gte("created_at",conversation.data.completed_at).limit(1);
 if(booked.error)throw Error("care consultation booking unavailable");
 if(!booked.data.length)events.push({reason:"post_consultation",sourceKey:conversation.data.id,date:conversation.data.completed_at});
 }
 const d=await db.from("precision_broadcast_care_completions").select("reason,source_key").eq("organization_id",org).eq("customer_id",customerId).limit(1001);
 if(d.error||d.data.length>1000)throw Error("care completions unavailable");
 return pendingCareEvents({now,events,settings,hasFutureBooking:a.data.length>0,completed:d.data.map(r=>({reason:r.reason,sourceKey:r.source_key}))});
}

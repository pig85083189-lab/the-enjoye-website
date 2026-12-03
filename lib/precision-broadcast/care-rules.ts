export type CareReason = "post_treatment" | "inactive" | "post_consultation" | "recommended_date" | "package_expiry";
export type CareEvent = { reason: CareReason; sourceKey: string; date: string };
export type CareSettings = Record<CareReason,{enabled:boolean;days:number}>;
export const defaultCareSettings: CareSettings = {
 post_treatment:{enabled:true,days:2},
 inactive:{enabled:true,days:30},
 post_consultation:{enabled:true,days:3},
 recommended_date:{enabled:true,days:0},
 package_expiry:{enabled:true,days:14}
};
function day(value:string):number {
 const timestamp=Date.parse(value.length===10?value+"T00:00:00+08:00":value);
 if(!Number.isFinite(timestamp))throw new Error("Invalid care date");
 return Math.floor((timestamp+8*3600000)/86400000);
}
export function pendingCareEvents(input:{
 now:string; events:CareEvent[]; completed:Pick<CareEvent,"reason"|"sourceKey">[];
 hasFutureBooking:boolean; settings?:CareSettings;
}):CareEvent[]{
 const today=day(input.now);
 const settings=input.settings??defaultCareSettings;
 const key=(e:Pick<CareEvent,"reason"|"sourceKey">)=>JSON.stringify([e.reason,e.sourceKey]);
 const done=new Set(input.completed.map(key));
 const pending=new Map<string,CareEvent>();
 for(const event of input.events){
 const rule=settings[event.reason];
 if(!rule.enabled)continue;
 if(!Number.isInteger(rule.days)||rule.days<0||rule.days>365)throw new Error("Invalid care settings");
 if(done.has(key(event)))continue;
 if(input.hasFutureBooking&&["inactive","post_consultation","recommended_date"].includes(event.reason))continue;
 const elapsed=today-day(event.date);
 const due=event.reason==="package_expiry"?elapsed<=0&&elapsed>=-rule.days:elapsed>=rule.days;
 if(due)pending.set(key(event),event);
 }
 return [...pending.values()];
}

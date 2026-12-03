import "server-only";
import { broadcastVapidAuthorization } from "./vapid";
export type PushResult = {status:"accepted"|"expired"|"retryable"|"rejected"|"uncertain"|"disabled"; httpStatus?:number};
export async function sendMemberBroadcastPush(endpoint:string):Promise<PushResult>{
  if(process.env.MEMBER_BROADCAST_PUSH_ENABLED !== "true") return {status:"disabled"};
  let authorization: string;
  try { authorization = broadcastVapidAuthorization(endpoint); }
  catch { return {status:"rejected"}; }
  try {
    const response = await fetch(endpoint,{method:"POST",headers:{Authorization:authorization,TTL:"300",Urgency:"normal","Content-Length":"0"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000)});
    const code=response.status;
    if(response.body) await response.body.cancel().catch(()=>{});
    if(code>=200&&code<300) return {status:"accepted",httpStatus:code};
    if(code===404||code===410) return {status:"expired",httpStatus:code};
    if(code===429) return {status:"retryable",httpStatus:code};
    if(code>=500) return {status:"uncertain",httpStatus:code};
    return {status:"rejected",httpStatus:code};
  } catch {return {status:"uncertain"};}
}

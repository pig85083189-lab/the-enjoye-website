import { sendMemberBroadcastPush, type PushResult } from "./send-push";
type Device = {id:string; endpoint:string};
type PilotStore = {
  listDevices: (organizationId:string, subjectHash:string, limit:number)=>Promise<Device[]>;
};
export async function sendSingleMemberPilot(store:PilotStore, organizationId:string, subjectHash:string) {
  if(process.env.MEMBER_BROADCAST_PUSH_ENABLED !== "true" ||
     process.env.MEMBER_BROADCAST_SINGLE_TEST_ENABLED !== "true" ||
     !organizationId || !subjectHash ||
     organizationId !== process.env.MEMBER_BROADCAST_SINGLE_TEST_ORG ||
     subjectHash !== process.env.MEMBER_BROADCAST_SINGLE_TEST_SUBJECT_HASH) {
    return {status:"disabled" as const, results:[]};
  }
  const devices=await store.listDevices(organizationId,subjectHash,2);
  if(devices.length !== 1) return {status:"requires_one_device" as const, results:[]};
  const device=devices[0];
  const result:PushResult=await sendMemberBroadcastPush(device.endpoint);
  return {status:"attempted" as const,results:[{deviceId:device.id,...result}]};
}

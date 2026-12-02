import "server-only";
export async function probeConsultationLineProfile(subject:string,token:string):Promise<string>{
 if(process.env.VERCEL_ENV!=="production"||!/^U[0-9a-f]{32}$/i.test(subject)||!token.trim())return "line_verification_unavailable";
 try{
  const response=await fetch("https://api.line.me/v2/bot/profile/"+encodeURIComponent(subject),{method:"GET",headers:{Authorization:"Bearer "+token},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(8000)});
  if(response.status===404)return "line_profile_unavailable";
  if(response.status===401||response.status===403)return "line_credential_or_access_rejected";
  if(!response.ok)return "line_verification_unavailable";
  const profile=await response.json();
  return profile?.userId===subject?"line_profile_identity_verified":"line_identity_mismatch";
 }catch{return "line_verification_unavailable"}
}

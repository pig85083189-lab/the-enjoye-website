import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const ORG="62bd49b6-a4c3-4da1-b53e-4746923685f1";
function key():Buffer {
 const value=process.env.CONSULTATION_LINE_RECIPIENT_KEY;
 if(!value||! /^[0-9a-f]{64}$/i.test(value))throw new Error("consultation recipient key unavailable");
 return Buffer.from(value,"hex");
}
function aad(org:string,hash:string):Buffer {
 if(org!==ORG||! /^[0-9a-f]{64}$/.test(hash))throw new Error("invalid recipient context");
 return Buffer.from("consultation-line:v1:"+org+":"+hash,"utf8");
}
function matches(subject:string,hash:string):boolean {
 return /^U[0-9a-f]{32}$/i.test(subject)&&createHash("sha256").update(subject,"utf8").digest("hex")===hash;
}
export function encryptConsultationRecipient(subject:string,org:string,hash:string):string {
 if(!matches(subject,hash))throw new Error("invalid recipient identity");
 const iv=randomBytes(12), cipher=createCipheriv("aes-256-gcm",key(),iv);
 cipher.setAAD(aad(org,hash));
 const encrypted=Buffer.concat([cipher.update(subject,"utf8"),cipher.final()]);
 return ["v1",iv.toString("hex"),cipher.getAuthTag().toString("hex"),encrypted.toString("hex")].join(".");
}
export function decryptConsultationRecipient(value:string,org:string,hash:string):string|null {
 try {
 const parts=value.split(".");
 if(parts.length!==4||parts[0]!=="v1"||! /^[0-9a-f]{24}$/.test(parts[1])||! /^[0-9a-f]{32}$/.test(parts[2])||! /^[0-9a-f]{66}$/.test(parts[3]))return null;
 const decipher=createDecipheriv("aes-256-gcm",key(),Buffer.from(parts[1],"hex"));
 decipher.setAAD(aad(org,hash));decipher.setAuthTag(Buffer.from(parts[2],"hex"));
 const subject=Buffer.concat([decipher.update(Buffer.from(parts[3],"hex")),decipher.final()]).toString("utf8");
 return matches(subject,hash)?subject:null;
 }catch{return null}
}

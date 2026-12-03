import { createPrivateKey, createPublicKey, sign } from "node:crypto";
export function broadcastVapidAuthorization(endpoint: string, now = Date.now()) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
    !(url.hostname === "fcm.googleapis.com" || url.hostname === "updates.push.services.mozilla.com" || url.hostname === "web.push.apple.com" || url.hostname.endsWith(".push.apple.com") || url.hostname.endsWith(".notify.windows.com"))) throw new Error("INVALID_PUSH_ENDPOINT");
  const pub = process.env.MEMBER_BROADCAST_VAPID_PUBLIC_KEY || "";
  const priv = process.env.MEMBER_BROADCAST_VAPID_PRIVATE_KEY || "";
  const sub = process.env.MEMBER_BROADCAST_VAPID_SUBJECT || "";
  const p = Buffer.from(pub, "base64url");
  const d = Buffer.from(priv, "base64url");
  if (p.length !== 65 || p[0] !== 4 || d.length !== 32 || !/^(mailto:|https:\/\/)/.test(sub)) throw new Error("PUSH_NOT_CONFIGURED");
  const key = createPrivateKey({format:"jwk",key:{kty:"EC",crv:"P-256",x:p.subarray(1,33).toString("base64url"),y:p.subarray(33).toString("base64url"),d:d.toString("base64url")}});
  const actual = createPublicKey(key).export({format:"jwk"});
  if (actual.x !== p.subarray(1,33).toString("base64url") || actual.y !== p.subarray(33).toString("base64url")) throw new Error("PUSH_KEY_MISMATCH");
  const encode = (v:unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const token = encode({typ:"JWT",alg:"ES256"})+"."+encode({aud:url.origin,exp:Math.floor(now/1000)+3600,sub});
  const signature = sign("sha256",Buffer.from(token),{key,dsaEncoding:"ieee-p1363"}).toString("base64url");
  return "vapid t="+token+"."+signature+", k="+pub;
}

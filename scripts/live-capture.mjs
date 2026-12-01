// Live check of the capture + prefs methods against prod with dev3 (Secrets Manager aerobeat-dev-accounts).
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { createAeroWebApi } from "../src/index.js";
const aws = (...a) => execFileSync(process.env.AWS ?? "aws", [...a, "--region", "us-east-1"], { encoding: "utf8" }).trim();
const S = JSON.parse(aws("secretsmanager", "get-secret-value", "--secret-id", "aerobeat-dev-accounts", "--query", "SecretString", "--output", "text"));
const acc = S.accounts[2];
const tok = aws("cognito-idp", "initiate-auth", "--client-id", S.clientId, "--auth-flow", "USER_PASSWORD_AUTH", "--auth-parameters", `USERNAME=${acc.email},PASSWORD=${acc.password}`, "--query", "AuthenticationResult.IdToken", "--output", "text");
const signIn = { beginSignIn: async () => {}, completeSignIn: async () => {}, getToken: async () => tok, signOut: async () => {} };
const api = createAeroWebApi({ signIn, location: { href: "http://x/", assign() {} }, history: { replaceState() {} } });
await api.ready();
let n = 0; const ok = (m) => { n++; console.log("ok  ", m); };
await api.setCaptureOptOut(false); assert.equal(api.athlete.capture, true); ok("capture on");
const gz = gzipSync(Buffer.concat([Buffer.from('{"v":1}\n'), Buffer.alloc(5000, 7)]));
const { captureId } = await api.uploadCapture(new Uint8Array(gz), { map: "beatsaver:562b2", mode: "flow", input: "vr", durationSec: 120 }); ok("upload");
await api.uploadCapture(new Uint8Array(gz), { map: "beatsaver:562b2", mode: "flow", input: "vr", durationSec: 120 }, captureId); ok("complete retry");
assert.ok((await api.listCaptures("beatsaver:562b2")).some((c) => c.captureId === captureId)); ok("listed");
const got = Buffer.from(await (await fetch(await api.captureDownloadUrl(captureId))).arrayBuffer()); assert.ok(got.equals(gz)); ok("download matches");
await api.setCaptureOptOut(true); assert.equal(api.athlete.capture, false);
await assert.rejects(() => api.uploadCapture(new Uint8Array(gz), { map: "beatsaver:1", mode: "flow", input: "vr", durationSec: 1 }), (e) => e.status === 403); ok("opted out refused");
await api.setCaptureOptOut(false);
// cleanup
const aid = api.athlete.athleteId;
aws("s3", "rm", "--recursive", "--quiet", `s3://aerobeat-charts-843645575621/captures/${aid}/`);
for (const sk of aws("dynamodb", "query", "--table-name", "aerobeat-activity", "--key-condition-expression", "athleteId = :a", "--expression-attribute-values", JSON.stringify({ ":a": { S: aid } }), "--query", "Items[?kind.S=='capture'].sk.S", "--output", "text").split(/\s+/).filter(Boolean))
  aws("dynamodb", "delete-item", "--table-name", "aerobeat-activity", "--key", JSON.stringify({ athleteId: { S: aid }, sk: { S: sk } }));
console.log(`live capture: ${n}/6 passed`);

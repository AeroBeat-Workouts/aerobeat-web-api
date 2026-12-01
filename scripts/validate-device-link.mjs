// Live E2E: headset device-code sign-in. A "headset" starts the flow via the API; a real
// browser opens the QR link (/link/?user_code=…), signs in on the hosted page with a
// throwaway user, approves; the headset poll receives a session token that works on /v1/me.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const AWS = process.env.AWS ?? "aws", POOL = "us-east-1_5vfqfRKzQ", B = "https://api.aerobeat-workouts.com";
const aws = (...a) => execFileSync(AWS, [...a, "--region", "us-east-1"], { encoding: "utf8" });
const post = async (p, body, tok) => { const r = await fetch(`${B}${p}`, { method: "POST", headers: { "content-type": "application/json", ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body ?? {}) }); return { status: r.status, body: await r.json() }; };
const email = `pico-test+link${Date.now()}@aerobeat-workouts.com`, pw = `T${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}!9`;
aws("cognito-idp", "admin-create-user", "--user-pool-id", POOL, "--username", email, "--user-attributes", `Name=email,Value=${email}`, "Name=email_verified,Value=true", "--message-action", "SUPPRESS");
aws("cognito-idp", "admin-set-user-password", "--user-pool-id", POOL, "--username", email, "--password", pw, "--permanent");
const browser = await chromium.launch(); let n = 0; const ok = (m) => { n++; console.log("ok  ", m); };
try {
  const start = (await post("/v1/auth/device")).body; ok(`headset code ${start.userCode}`);
  assert.equal((await post("/v1/auth/device/token", { deviceCode: start.deviceCode })).body.code, "authorization_pending"); ok("pending");
  const p = await browser.newPage(); const csp = []; p.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) csp.push(m.text()); });
  await p.goto(start.verificationUriComplete);
  await p.click("#signin"); await p.waitForURL(/amazoncognito\.com/);
  await p.locator('input[name="username"], input[type="email"]').first().fill(email);
  if (await p.locator('input[type="password"]').count() === 0) await p.getByRole("button", { name: /^(next|sign in)$/i }).first().click();
  await p.locator('input[type="password"]').first().fill(pw);
  await p.getByRole("button", { name: /^(sign in|continue)$/i }).first().click();
  await p.waitForURL(/\/link\//, { timeout: 30000 }); await p.locator("#code").waitFor({ state: "visible" });
  assert.equal(await p.inputValue("#code"), start.userCode); ok("code prefilled after sign-in");
  await p.click("#approve"); await p.waitForFunction(() => /Done/.test(document.querySelector("#status").textContent), null, { timeout: 15000 }); ok("approved in browser");
  await p.screenshot({ path: "/tmp/link-approved.png" });
  assert.deepEqual(csp, []); ok("no CSP violations");
  await new Promise((r) => setTimeout(r, 5500));
  const tok = await post("/v1/auth/device/token", { deviceCode: start.deviceCode }); assert.equal(tok.status, 200); ok("headset got token");
  const me = await (await fetch(`${B}/v1/me`, { headers: { authorization: `Bearer ${tok.body.idToken}` } })).json(); assert.equal(me.email, email.toLowerCase()); ok("token works on /v1/me");
  const ref = await post("/v1/auth/refresh", { refreshToken: tok.body.refreshToken }); assert.equal(ref.status, 200); ok("refresh");
  console.log(`device link E2E: ${n}/8 passed`);
} finally {
  await browser.close();
  const sub = aws("cognito-idp", "admin-get-user", "--user-pool-id", POOL, "--username", email, "--query", "UserAttributes[?Name=='sub'].Value|[0]", "--output", "text").trim();
  aws("cognito-idp", "admin-delete-user", "--user-pool-id", POOL, "--username", email);
  const aid = aws("dynamodb", "get-item", "--table-name", "aerobeat-athletes", "--key", JSON.stringify({ athleteId: { S: `ident#cognito:${sub}` } }), "--query", "Item.target.S", "--output", "text").trim();
  for (const k of [aid, `ident#cognito:${sub}`, `email#${email.toLowerCase()}`]) if (k && k !== "None") aws("dynamodb", "delete-item", "--table-name", "aerobeat-athletes", "--key", JSON.stringify({ athleteId: { S: k } }));
}

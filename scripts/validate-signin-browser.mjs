// Real browser, real Cognito, real API: sign in with a throwaway user via the hosted page,
// check athlete + authenticated request, sign out. Needs AWS creds (profile aerobeat) to
// create and delete the test user.
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const AWS = process.env.AWS ?? "aws", POOL = "us-east-1_5vfqfRKzQ";
const aws = (...a) => execFileSync(AWS, [...a, "--region", "us-east-1"], { encoding: "utf8" });
const email = `pico-test+web${Date.now()}@aerobeat-workouts.com`;
const pw = `T${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}!9`;
aws("cognito-idp", "admin-create-user", "--user-pool-id", POOL, "--username", email, "--user-attributes", `Name=email,Value=${email}`, "Name=email_verified,Value=true", "--message-action", "SUPPRESS");
aws("cognito-idp", "admin-set-user-password", "--user-pool-id", POOL, "--username", email, "--password", pw, "--permanent");
const server = spawn("node", [new URL("./serve-testpage.mjs", import.meta.url).pathname], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 500));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto("http://localhost:5173/");
  await page.waitForFunction(() => window.__ready);
  assert.equal(await page.textContent("#who"), "signed out");
  await page.click("#in");
  await page.waitForURL(/amazoncognito\.com/);
  await page.locator('input[name="username"], input[type="email"]').first().fill(email);
  const next = page.getByRole("button", { name: /^(next|sign in)$/i }).first();
  if (await page.locator('input[type="password"]').count() === 0) await next.click();
  await page.locator('input[type="password"]').first().fill(pw);
  await page.getByRole("button", { name: /^(sign in|continue)$/i }).first().click();
  await page.waitForURL("http://localhost:5173/", { timeout: 30000 });
  page.on("console", (m) => console.log("page:", m.text())); page.on("pageerror", (e) => console.log("pageerror:", e.message));
  await page.waitForFunction(() => window.__ready && document.querySelector("#who").textContent.includes("free"), null, { timeout: 15000 }).catch(async () => { console.log("who:", await page.textContent("#who"), "url:", page.url()); });
  const who = await page.textContent("#who");
  assert.match(who, new RegExp(`${email.replace(/[+.]/g, "\\$&")} — free`));
  const me = await page.evaluate(async () => (await window.aerobeatApi.request("/v1/me")).body);
  assert.equal(me.tier, "free");
  await page.screenshot({ path: "/tmp/signin-test.png" });
  await page.click("#out");
  await page.waitForURL("http://localhost:5173/", { timeout: 30000 });
  await page.waitForFunction(() => window.__ready);
  assert.equal(await page.textContent("#who"), "signed out");
  console.log(`browser sign-in passed: ${who}`);
} finally {
  await browser.close(); server.kill();
  const sub = aws("cognito-idp", "admin-get-user", "--user-pool-id", POOL, "--username", email, "--query", "UserAttributes[?Name=='sub'].Value|[0]", "--output", "text").trim();
  aws("cognito-idp", "admin-delete-user", "--user-pool-id", POOL, "--username", email);
  const link = aws("dynamodb", "get-item", "--table-name", "aerobeat-athletes", "--key", JSON.stringify({ athleteId: { S: `ident#cognito:${sub}` } }), "--query", "Item.target.S", "--output", "text").trim();
  for (const k of [link, `ident#cognito:${sub}`, `email#${email}`]) if (k && k !== "None") aws("dynamodb", "delete-item", "--table-name", "aerobeat-athletes", "--key", JSON.stringify({ athleteId: { S: k } }));
}

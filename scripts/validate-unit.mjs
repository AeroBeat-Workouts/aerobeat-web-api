// Unit checks for the manager with a fake sign-in provider and fake API.
import assert from "node:assert/strict";
import { createAeroWebApi, AeroApiError } from "../src/index.js";
let token = null; const navigated = []; const calls = [];
const signIn = { async beginSignIn(o) { navigated.push(["begin", o?.provider]); }, async completeSignIn(url) { assert.match(url, /code=abc/); token = "tok"; },
  async getToken() { return token; }, async signOut() { token = null; } };
const fetch = async (url, init) => {
  calls.push([url, init.headers.authorization]);
  if (url.endsWith("/v1/me")) return init.headers.authorization ? new Response(JSON.stringify({ athleteId: "a1", tier: "paid", email: "e@x" })) : new Response(JSON.stringify({ code: "unauthenticated", message: "no", retryable: false }), { status: 401 });
  if (url.endsWith("/v1/billing/checkout")) return new Response(JSON.stringify({ url: "https://pay" }));
  if (url.endsWith("/v1/requests")) return new Response(JSON.stringify({ code: "quota_exhausted", message: "used", retryable: false }), { status: 429 });
  return new Response("", { status: 404 });
};
const loc = { href: "http://localhost:5173/auth/callback?code=abc&state=s", assign: (u) => navigated.push(["go", u]) };
const replaced = []; const history = { replaceState: (_d, _t, u) => replaced.push(u) };
const api = createAeroWebApi({ signIn, location: loc, history, fetch });
const seen = []; api.onChange((a) => seen.push(a?.tier ?? null));
await api.ready();
assert.deepEqual(api.athlete, { athleteId: "a1", tier: "paid", email: "e@x" }, "callback completes sign-in and loads the athlete");
assert.deepEqual(replaced, ["/"], "the code is removed from the address bar");
assert.equal(calls.at(-1)[1], "Bearer tok", "token attached");
await api.subscribe(); assert.deepEqual(navigated.at(-1), ["go", "https://pay"]);
await assert.rejects(() => api.request("/v1/requests", { body: {} }), (e) => e instanceof AeroApiError && e.code === "quota_exhausted" && e.status === 429);
await api.signIn({ provider: "Google" }); assert.deepEqual(navigated.at(-1), ["begin", "Google"]);
await api.signOut(); assert.equal(api.athlete, null); assert.deepEqual(seen, ["paid", null]);
console.log("web-api unit checks passed");

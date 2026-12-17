// Unit checks for the manager with a fake sign-in provider and fake API.
import assert from "node:assert/strict";
import { browserRegion, createAeroWebApi, AeroApiError } from "../src/index.js";
let token = null; const navigated = []; const calls = []; const ratingCalls = []; let claimed = 0; let paid = true;
const signIn = { async beginSignIn(o) { navigated.push(["begin", o?.provider]); }, async completeSignIn(url) { assert.match(url, /code=abc/); token = "tok"; },
  async getToken() { return token; }, async signOut() { token = null; } };
const fetch = async (url, init) => {
  calls.push([url, init.headers.authorization]);
  if (new URL(url).pathname === "/v1/me") return init.headers.authorization ? new Response(JSON.stringify({ athleteId: "a1", tier: "paid", email: "e@x" })) : new Response(JSON.stringify({ code: "unauthenticated", message: "no", retryable: false }), { status: 401 });
  if (url.endsWith("/v1/billing/checkout")) return new Response(JSON.stringify({ url: "https://pay" }));
  if (/\/v1\/(activity|rating)/.test(url)) {
    ratingCalls.push({ url, method: init.method, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/v1/activity")) return new Response(JSON.stringify({ id: "ev1", rating: { score: 12 } }), { status: 201 });
    if (url.endsWith("/v1/rating")) return new Response(JSON.stringify({ score: 12, blended: 2.1 }));
    if (url.endsWith("/v1/rating/claim")) return claimed++ ? new Response(JSON.stringify({ code: "invalid_request", message: "has a rating", retryable: false }), { status: 400 }) : new Response(JSON.stringify({ score: 34 }));
    const days = Number(new URL(url).searchParams.get("days"));
    return paid ? new Response(JSON.stringify({ days, points: [] })) : new Response(JSON.stringify({ code: "forbidden_tier", message: "paid", retryable: false }), { status: 403 });
  }
  if (url.endsWith("/v1/requests")) return new Response(JSON.stringify({ code: "quota_exhausted", message: "used", retryable: false }), { status: 429 });
  return new Response("", { status: 404 });
};
const loc = { href: "http://localhost:5173/auth/callback?code=abc&state=s", assign: (u) => navigated.push(["go", u]) };
const replaced = []; const history = { replaceState: (_d, _t, u) => replaced.push(u) };
const api = createAeroWebApi({ signIn, location: loc, history, fetch });
const seen = []; api.onChange((a) => seen.push(a?.tier ?? null));
await api.ready();
assert.deepEqual(api.athlete, { athleteId: "a1", tier: "paid", roles: [], devMode: false, capture: false, email: "e@x" }, "callback completes sign-in and loads the athlete");
assert.deepEqual(replaced, ["/"], "the code is removed from the address bar");
assert.equal(calls.at(-1)[1], "Bearer tok", "token attached");
await api.subscribe(); assert.deepEqual(navigated.at(-1), ["go", "https://pay"]);
await assert.rejects(() => api.request("/v1/requests", { body: {} }), (e) => e instanceof AeroApiError && e.code === "quota_exhausted" && e.status === 429);
await api.signIn({ provider: "Google" }); assert.deepEqual(navigated.at(-1), ["begin", "Google"]);

// Athlete refresh replaces progress, including when the service omits it.
{
  const days = [true, false, false, false, false, false, true];
  let progress = { goalDays: 4, completedDays: 2, level: 1, points: 0, days };
  const client = createAeroWebApi({ signIn, fetch: async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(init.headers.authorization, "Bearer tok");
    calls.push([url]);
    return Response.json({ athleteId: "a1", tier: "paid", progress });
  } });
  const original = Intl.DateTimeFormat;
  try {
    Intl.DateTimeFormat = () => ({ resolvedOptions: () => ({ timeZone: "America/New_York" }) });
    assert.deepEqual((await client.refresh()).progress, progress);
    assert.ok(calls.at(-1)[0].endsWith("/v1/me?tz=America%2FNew_York"));
    Intl.DateTimeFormat = undefined;
    progress = { completedDays: 2, days };
    await client.refresh();
    assert.deepEqual(client.athlete.progress, progress);
    assert.ok(calls.at(-1)[0].endsWith("/v1/me"));
    progress = { goalDays: null, completedDays: 2, level: null, points: null, days };
    assert.deepEqual((await client.refresh()).progress, progress);
    progress = undefined;
    await client.refresh();
    assert.equal("progress" in client.athlete, false);
  } finally { Intl.DateTimeFormat = original; }
}

// Athlete score: plays, rating, guest claim, history.
const sections = Array.from({ length: 70 }, (_, i) => ({ stars: 3 + (i % 3), notes: 20, s: 0.9 }));
const play = await api.postPlay({ song: "beatsaver:3a5d4", durationSec: 180, completed: true, mode: "flow", input: "webcam",
  ratingKey: "flow-webcam", sections, accuracy: 91.5, avgStars: 4.1, rating: { before: 2, after: 2.3 } });
let sent = ratingCalls.at(-1);
assert.equal(sent.method, "POST"); assert.ok(sent.url.endsWith("/v1/activity")); assert.equal(sent.auth, "Bearer tok");
assert.equal(sent.body.kind, "song_play", "kind defaults to song_play");
assert.equal(sent.body.sections.length, 64, "sections capped at 64");
assert.deepEqual([sent.body.ratingKey, sent.body.accuracy, sent.body.avgStars, sent.body.rating], ["flow-webcam", 91.5, 4.1, { before: 2, after: 2.3 }], "v2 fields sent");
assert.deepEqual(play, { id: "ev1", rating: { score: 12 } });
await api.postPlay({ kind: "playlist_play", playlist: "daily" }); assert.equal(ratingCalls.at(-1).body.kind, "playlist_play");
await assert.rejects(() => api.postPlay({ song: "x", ratingKey: "flow-mouse" }), (e) => e instanceof AeroApiError && e.code === "invalid_request");
assert.deepEqual(await api.getRating(), { score: 12, blended: 2.1 }); assert.equal(ratingCalls.at(-1).method, "GET");
const guest = { "flow-webcam": { R: 3.2, sigma: 0.7, sections: 12 } };
assert.deepEqual(await api.claimGuestRating(guest), { score: 34 }); assert.deepEqual(ratingCalls.at(-1).body, { ratings: guest });
assert.deepEqual(await api.claimGuestRating(guest), { score: 12, blended: 2.1 }, "second claim: already rated, the account's own rating is returned");
assert.deepEqual(await api.getRatingHistory(30), { days: 30, points: [] }); assert.ok(ratingCalls.at(-1).url.endsWith("/v1/rating/history?days=30"));
await api.getRatingHistory(); assert.ok(ratingCalls.at(-1).url.endsWith("days=90"), "history defaults to 90 days");
await assert.rejects(() => (paid = false, api.getRatingHistory(90)), (e) => e.code === "forbidden_tier" && e.status === 403, "history is paid");

await api.signOut(); assert.equal(api.athlete, null); assert.deepEqual(seen, ["paid", null]);
const before = ratingCalls.length;
assert.equal(await api.postPlay({ song: "x", ratingKey: "flow-vr", sections }), null, "guests send nothing");
assert.equal(await api.getRating(), null); assert.equal(ratingCalls.length, before, "no request for guests");
console.log("web-api unit checks passed");

assert.equal(browserRegion(["en-US"]), "US"); assert.equal(browserRegion(["de"]), "DE", "maximized locale"); assert.equal(browserRegion([]), undefined);
console.log("web-api region checks passed");

// Friends client: paths and methods.
{
  const seen = []; let tok = "t";
  const f = async (url, init) => { seen.push([init.method, url.replace("https://api.aerobeat-workouts.com", ""), init.body ? JSON.parse(init.body) : undefined]);
    if (new URL(url).pathname === "/v1/me") return new Response(JSON.stringify({ athleteId: "a", tier: "free", ageRequired: true, friends: null }));
    if (url.endsWith("/v1/me/age")) return new Response(JSON.stringify({ band: JSON.parse(init.body).year > 2015 ? "under13" : "adult" }));
    return new Response(JSON.stringify({ ok: true })); };
  const api2 = createAeroWebApi({ signIn: { getToken: async () => tok, signOut: async () => { tok = null; } }, fetch: f, location: { href: "http://x/" }, history: { replaceState() {} } });
  await api2.ready(); assert.equal(api2.athlete.ageRequired, true);
  await api2.friends.request({ code: "K7QM-2P" }); assert.deepEqual(seen.at(-1), ["POST", "/v1/friends/requests", { code: "K7QM-2P" }]);
  await api2.friends.react("b", "w1", "fire"); assert.deepEqual(seen.at(-1), ["PUT", "/v1/friends/feed/b/w1/reaction", { emoji: "fire" }]);
  await api2.friends.react("b", "w1", null); assert.equal(seen.at(-1)[0], "DELETE");
  await api2.friends.block("b"); assert.deepEqual(seen.at(-1).slice(0, 2), ["POST", "/v1/friends/b/block"]);
  await api2.friends.block("b", false); assert.deepEqual(seen.at(-1).slice(0, 2), ["DELETE", "/v1/friends/b/block"]);
  await api2.notify.smsStart("4155552671", true); assert.equal(seen.at(-1)[1], "/v1/notify/sms/start"); assert.equal(seen.at(-1)[2].consent, true); assert.ok(seen.at(-1)[2].tz, "browser time zone sent");
  await api2.friends.setAge(1, 2017); assert.equal(api2.athlete, null, "under 13 signs out");
  console.log("friends client unit checks passed");
}

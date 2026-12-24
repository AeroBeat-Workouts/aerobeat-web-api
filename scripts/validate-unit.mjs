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
    if (new URL(url).pathname === "/v1/activity") return new Response(JSON.stringify({ id: "ev1", rating: { score: 12 } }), { status: 201 });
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
assert.equal(sent.method, "POST"); assert.equal(new URL(sent.url).pathname, "/v1/activity"); assert.equal(sent.auth, "Bearer tok");
{
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.equal(new URL(sent.url).searchParams.get("tz"), tz ?? null, "activity carries the browser time zone for weekly day credit");
}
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

// Radio stations: Pro-only routes, station clock, now playing, preview, audio correction.
{
  const { createStationClock, nowPlaying, stationDayStartMs, upcomingSlots, audioGapMs, shouldCorrect, speakerDelayMs, DRIFT_THRESHOLD_MS, DAY_MS } = await import("../src/index.js");
  const seen = []; let pro = true, search = "";
  const f = async (url, init) => { const u = new URL(url), p = u.pathname; search = u.search; seen.push([init.method, p]);
    if (!pro) return new Response(JSON.stringify({ code: "forbidden_tier", message: "Pro only", retryable: false }), { status: 403 });
    if (p === "/v1/time") return new Response(JSON.stringify({ serverMs: 1234 }));
    if (p === "/v1/stations") return new Response(JSON.stringify({ stations: [{ id: "chill" }] }));
    return new Response(JSON.stringify({ slots: [] })); };
  const api3 = createAeroWebApi({ signIn: { getToken: async () => "t" }, fetch: f });
  assert.deepEqual(await api3.listStations(), { stations: [{ id: "chill" }] }); assert.deepEqual(seen.at(-1), ["GET", "/v1/stations"]);
  await api3.stationSchedule("lo fi"); assert.deepEqual(seen.at(-1), ["GET", "/v1/stations/lo%20fi/schedule"]);
  await api3.stationStats("lo fi"); assert.deepEqual(seen.at(-1), ["GET", "/v1/stations/lo%20fi/stats"]); assert.equal(search, `?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, "stats send the local time zone");
  assert.equal(await api3.serverTime(), 1234); assert.deepEqual(seen.at(-1), ["GET", "/v1/time"]);
  pro = false;
  for (const call of [() => api3.listStations(), () => api3.stationSchedule("chill"), () => api3.stationStats("chill"), () => api3.serverTime()])
    await assert.rejects(call, (e) => e instanceof AeroApiError && e.code === "forbidden_tier" && e.status === 403, "stations are Pro only");

  // Shortest round trip wins (Cristian): offset = serverMs + rtt/2 − local arrival.
  let mono = 1000; const replies = [[100, 5000], [20, 5100], [60, 5200]]; let n = 0;
  const clock = createStationClock({ now: () => mono, wallNow: () => 9_999_999,
    fetchServerMs: async () => { const [rtt, server] = replies[n++ % replies.length]; mono += rtt; return server; } });
  assert.throws(() => clock.serverNowMs(), /not synced/);
  await clock.sync(3);
  // Sample 2 left at 1100, arrived at 1120, server said 5100: offset = 5100 + 10 − 1120.
  assert.deepEqual([clock.lastSync.offsetMs, clock.lastSync.rttMs], [3990, 20], "shortest RTT sample kept");
  assert.equal(clock.serverNowMs(), mono + 3990);
  // A pause runs between samples only, and never counts towards a round trip.
  let pauses = 0; n = 0; await clock.sync(3, { pause: async () => { pauses += 1; mono += 200; } });
  assert.deepEqual([pauses, clock.lastSync.rttMs], [2, 20], "pause between samples is not timed");
  n = 0; await clock.sync(3);
  // Monotonic anchoring: a device clock jump moves nothing.
  let wall = 1_000_000; const wallJump = createStationClock({ now: () => mono, wallNow: () => wall, fetchServerMs: async () => 50_000 });
  await wallJump.sync(1); const a = wallJump.serverNowMs(); mono += 500; wall += 3_600_000; // device clock jumps an hour
  assert.equal(wallJump.serverNowMs() - a, 500, "station time follows the monotonic clock only");
  // A prompt resync takes one sample; failed samples are skipped, all failing throws.
  n = 0; const before = n; await clock.resync(); assert.equal(n - before, 1, "resync takes one sample");
  // Resync against a true offset of 4000: `back` delays the reply (a busy main thread).
  let back = 0, asked = 0, truth = 4000;
  const busy = createStationClock({ now: () => mono, fetchServerMs: async () => { asked++; mono += 20; const server = mono + truth; mono += 20 + back; return server; } });
  await busy.sync(1); const offsetNow = () => Math.round(busy.serverNowMs() - mono);
  back = 2400; asked = 0;
  const slow = await busy.resync();
  assert.deepEqual([asked, offsetNow(), slow.rttMs, Math.round(slow.stepMs), slow.appliedMs], [3, 4000, 2440, -1200, 0], "slow replies are retried, then ignored");
  back = 0; truth = 4400; asked = 0;
  await busy.resync(); assert.deepEqual([asked, offsetNow()], [1, 4100], "a mid-song step is limited");
  await busy.resync({ maxStepMs: Infinity }); assert.equal(offsetNow(), 4400, "unlimited when nothing plays");
  truth = 64_400; await busy.resync(); assert.equal(offsetNow(), 64_400, "a slept tab jumps at once");
  let fails = 0; const flaky = createStationClock({ now: () => mono, fetchServerMs: async () => { if (fails++ < 2) throw new Error("net"); return 1; } });
  await flaky.sync(3); assert.equal(flaky.lastSync.rttMs, 0);
  await assert.rejects(() => createStationClock({ fetchServerMs: async () => { throw new Error("down"); } }).sync(2), /down/);

  // Station day starts at the POTD rollover hour in UTC.
  const day = Date.UTC(2026, 11, 22, 5);
  assert.equal(stationDayStartMs(day + 3_600_000), day); assert.equal(stationDayStartMs(day - 1), day - DAY_MS, "before 05:00 UTC is yesterday's day");
  assert.equal(stationDayStartMs(Date.UTC(2026, 11, 22, 7), 6), Date.UTC(2026, 11, 22, 6));

  const slot = (i, startSec, len) => ({ i, startSec, endSec: startSec + len, provider: "beatsaver", mapId: `m${i}`, versionHash: `h${i}`, title: `t${i}`, artist: "a", cover: "c", source: "pool" });
  const today = { slots: [slot(0, 0, 200), slot(1, 210, 100), slot(2, 320, 150)] }; // last song ends 470, its gap 480
  const at = (sec) => nowPlaying(today, day + sec * 1000, day);
  assert.deepEqual(at(0), { slot: today.slots[0], songPositionMs: 0, inGap: false, finalGap: false }, "start of day");
  assert.deepEqual(at(250.5), { slot: today.slots[1], songPositionMs: 40_500, inGap: false, finalGap: false }, "middle of a song");
  assert.deepEqual([at(205).slot.i, at(205).inGap, at(205).songPositionMs], [0, true, 205_000], "the gap after a song");
  assert.deepEqual([at(210).slot.i, at(210).inGap], [1, false], "next slot starts after the 10 s gap");
  assert.deepEqual([at(475).slot.i, at(475).inGap, at(475).finalGap], [2, true, true], "last slot's gap is the final gap");
  assert.deepEqual(at(5000), { slot: null, songPositionMs: 0, inGap: true, finalGap: true }, "past the last slot");
  assert.deepEqual(at(-30).slot, today.slots[0], "before day start clamps to 0"); assert.equal(at(-30).songPositionMs, 0);
  assert.equal(at(86_400 + 5).slot, null, "after rollover clamps to the end of this day");
  assert.equal(nowPlaying([], day, day).slot, null, "no slots: off air"); assert.equal(nowPlaying(today.slots, day + 1000, day).slot.i, 0, "plain slot arrays work");

  // Preview: now playing + next 3, wrapping into tomorrow when given.
  const tomorrow = [slot(0, 0, 100), slot(1, 110, 100), slot(2, 220, 100)];
  const ids = (u) => [u.now?.i ?? null, u.next.map((s) => `${s.startMs >= day + DAY_MS ? "T" : "D"}${s.i}`)];
  assert.deepEqual(ids(upcomingSlots(today, day + 10_000, day)), [0, ["D1", "D2"]], "no tomorrow: only today's");
  assert.deepEqual(ids(upcomingSlots(today, day + 250_000, day, { tomorrow })), [1, ["D2", "T0", "T1"]], "wraps to tomorrow");
  assert.deepEqual(ids(upcomingSlots(today, day + 5_000_000, day, { tomorrow })), [null, ["T0", "T1", "T2"]], "final gap shows tomorrow's first songs");
  assert.equal(upcomingSlots(today, day + 250_000, day, { tomorrow }).next[1].startMs, day + DAY_MS, "tomorrow's start times are absolute");

  // One-time correction (> 50 ms) vs next-song drift (> 150 ms); speaker delay is separate.
  assert.equal(audioGapMs(10_040, 10_000), 40); assert.equal(shouldCorrect(40), false); assert.equal(shouldCorrect(-51), true);
  assert.equal(shouldCorrect(120, DRIFT_THRESHOLD_MS), false); assert.equal(shouldCorrect(151, DRIFT_THRESHOLD_MS), true);
  const delay = speakerDelayMs({ outputLatency: 0.03, baseLatency: 0.01 });
  assert.ok(Math.abs(delay - 40) < 1e-9); assert.equal(speakerDelayMs({}), 0); assert.equal(speakerDelayMs(undefined), 0);
  assert.equal(audioGapMs(10_060, 10_000, 40), 20, "sync log value excludes speaker delay");
  console.log("radio station unit checks passed");
}

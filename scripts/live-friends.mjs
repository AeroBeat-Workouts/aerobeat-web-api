// Live check of the friends client against the deployed API, with two dev test accounts.
// Usage: AEROBEAT_TOKEN=<IdToken A> AEROBEAT_TOKEN_B=<IdToken B> node scripts/live-friends.mjs
// Never print tokens. Expects both accounts to have answered the age step (ops/e2e-friends.sh resets them).
import { createAeroWebApi } from "../src/index.js";
const mk = (t) => createAeroWebApi({ signIn: { getToken: async () => t, signOut: async () => {} }, location: { href: "https://www.aerobeat-workouts.com/" }, history: { replaceState() {} } });
const A = mk(process.env.AEROBEAT_TOKEN), B = mk(process.env.AEROBEAT_TOKEN_B);
if (!process.env.AEROBEAT_TOKEN || !process.env.AEROBEAT_TOKEN_B) { console.error("tokens required"); process.exit(2); }
let pass = 0, fail = 0;
const ok = (n, c, i = "") => { c ? pass++ : fail++; console.log(`${c ? "ok  " : "FAIL"} ${n}${i ? ` (${i})` : ""}`); };
await A.ready(); await B.ready();
ok("athlete exposes ageRequired/friends", "ageRequired" in A.athlete);
const ma = await A.friends.me(); ok("friends.me has a code", /^[A-Z0-9]{4}-[A-Z0-9]{2}$/.test(ma.code));
ok("request by code", (await B.friends.request({ code: ma.code })).sent === true);
const inc = (await A.friends.list()).incoming; ok("incoming request", inc.length === 1);
await A.friends.accept(inc[0].athleteId); ok("accepted", (await B.friends.list()).friends.length === 1);
ok("view/feed/news load", Boolean((await A.friends.view()).week && (await A.friends.feed()).items && (await A.friends.news()).lines));
ok("notify.get", typeof (await A.notify.get()).email === "object");
await A.friends.remove(inc[0].athleteId); ok("removed", (await B.friends.list()).friends.length === 0);
console.log(`live friends client: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);

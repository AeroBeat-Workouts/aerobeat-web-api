// Live check of the rating client against the deployed API.
// Usage: AEROBEAT_TOKEN=<IdToken of a dev test account> node scripts/live-rating.mjs
// Never print the token. Writes one song_play event to the test account.
import { createAeroWebApi } from "../src/index.js";

const token = process.env.AEROBEAT_TOKEN;
if (!token) { console.error("AEROBEAT_TOKEN required"); process.exit(2); }
const api = createAeroWebApi({ signIn: { getToken: async () => token, signOut: async () => {} } });

let pass = 0, fail = 0;
const ok = (name, cond, info = "") => { cond ? pass++ : fail++; console.log(`${cond ? "ok  " : "FAIL"} ${name}${info ? ` (${info})` : ""}`); };

const before = await api.getRating();
ok("getRating returns a view", before && typeof before.score === "number" && "ratings" in before, `score ${before?.score}`);
const prevR = before?.ratings?.["flow-webcam"]?.R ?? null;

const sections = Array.from({ length: 10 }, () => ({ stars: 3, notes: 24, s: 0.97 }));
const res = await api.postPlay({ song: "beatsaver:livecheck", mode: "flow", input: "webcam", durationSec: 180, completed: true,
  ratingKey: "flow-webcam", sections, accuracy: 0.97, avgStars: 3 });
const r = res?.rating?.ratings?.["flow-webcam"];
ok("postPlay returns the updated rating", r && typeof r.R === "number", `R ${prevR ?? "none"} -> ${r?.R}`);
ok("strong play raises the rating", r && (prevR === null ? r.R > 2 : r.R > prevR));

const after = await api.getRating();
ok("getRating reflects the play", after?.ratings?.["flow-webcam"]?.R === r?.R, `score ${after?.score}`);
ok("score is 0-100", after && after.score >= 0 && after.score <= 100);

let claimCode = "ok";
try { await api.claimGuestRating({ "flow-webcam": { R: 3, sigma: 1, sections: 5 } }); } catch (e) { claimCode = String(/** @type {any} */ (e).status ?? /** @type {any} */ (e).code); }
ok("claim refused on an account that has a rating", claimCode !== "ok", claimCode);

const hist = await api.getRatingHistory(90);
ok("history (paid dev account) has points", Array.isArray(hist?.points) && hist.points.length > 0, `${hist?.points?.length} points`);

console.log(`live rating: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

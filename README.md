# aerobeat-web-api

The AeroBeat game's single manager for **athlete identity, entitlements and the AeroBeat
API** (https://api.aerobeat-workouts.com). Vendor-neutral: the sign-in provider is
injected; today that is `aerobeat-web-vendor-cognito`. Payments need no browser vendor:
checkout and the billing portal are pages the API hands back.

```js
import { createCognitoSignIn, AEROBEAT_COGNITO } from "@aerobeat/web-vendor-cognito";
import { createAeroWebApi } from "@aerobeat/web-api";

const api = createAeroWebApi({ signIn: createCognitoSignIn({ ...AEROBEAT_COGNITO,
  redirectUri: `${location.origin}/auth/callback`, logoutUri: `${location.origin}/` }) });
await api.ready();               // finishes a sign-in redirect, loads the athlete
api.athlete;                     // {athleteId, email, tier: "free"|"paid"|"admin"} | null
api.onChange((a) => render(a));
api.signIn({ provider: "Google" }); api.signOut();
api.subscribe(); api.manageBilling();
await api.request("/v1/requests", { body: { provider: "beatsaver", mapId: "3a5d4" } });

// Athlete score. Signed-out postPlay/getRating return null and send nothing
// (guests keep their ratings in sessionStorage).
await api.postPlay({ song: "beatsaver:3a5d4", durationSec: 180, completed: true,
  ratingKey: "flow-webcam", sections: [{ stars: 4, notes: 22, s: 0.9 }],
  accuracy: 91.5, avgStars: 4.1, rating: { before: 2.0, after: 2.3 } }); // POST /v1/activity; optional punches (Boxing) and region: browserRegion(); accuracy is a percent (0–100), section s is 0–1
await api.getRating();                    // GET /v1/rating: four ratings + 0–100 score
await api.claimGuestRating(guestRatings); // POST /v1/rating/claim; an already-rated account gets its own rating back
await api.getRatingHistory(90);           // GET /v1/rating/history?days=90 (paid)
```

Athlete refresh sends the browser’s IANA time zone when available (for example,
`GET /v1/me?tz=America%2FNew_York`), otherwise `GET /v1/me`.
`postPlay` sends the same value (`POST /v1/activity?tz=…`) so a completed song
credits the athlete's local weekly day; without it the server uses UTC.
Optional `api.athlete.progress.days` contains seven local-week completion flags,
Monday through Sunday. Hide progress when absent. Within progress, show only
available numbers (`goalDays`, `completedDays`, `level`, `points`); zero is valid.
Unavailable `goalDays`, `level` and `points` are `null`. Partial responses may omit fields.

`RATING_KEYS` lists the four ratings: `flow-webcam`, `flow-vr`, `boxing-webcam`, `boxing-vr`.

Errors from the API are `AeroApiError` with the published `code`, `status`, `retryable`.

Checks: `npm test` (unit, fakes) and `npm run test:browser` (real Chromium, real hosted
sign-in page and live API with a throwaway user; needs AWS profile `aerobeat`).
`npm run testpage` serves a manual test page at http://localhost:5173.

The game's sign-in button, Subscribe and Manage billing UI are not here; they belong to
the AeroBeat app integration.

## Radio stations (Pro only)

Plan: `aerobeat-bsgen-service/.plans/2026-12-21-radio-stations.md` (§4.2, §4.3, §5.1, §5.2).
Free accounts get `AeroApiError` code `forbidden_tier` (403) from all four routes.

```js
import { createStationClock, stationDayStartMs, nowPlaying, upcomingSlots,
  audioGapMs, shouldCorrect, speakerDelayMs, DRIFT_THRESHOLD_MS } from "@aerobeat/web-api";

await api.listStations();             // GET /v1/stations
await api.stationSchedule("chill");   // GET /v1/stations/chill/schedule: today, plus tomorrow near rollover
await api.stationStats("chill");      // GET /v1/stations/chill/stats?tz=: this athlete's points, grade and leaderboards
await api.serverTime();               // GET /v1/time → serverMs (epoch ms)

const clock = createStationClock({ fetchServerMs: api.serverTime }); // now/wallNow injectable for tests
await clock.sync();       // tune-in: 5 samples, keeps the shortest round trip (Cristian's algorithm)
clock.serverNowMs();      // server time, anchored to performance.now(): device clock changes don't move it
clock.lastSync;           // {offsetMs, rttMs, deviceSkewMs}; error is at most rttMs / 2
await clock.resync();     // once per song: slow replies ignored, steps limited

const dayStart = stationDayStartMs(clock.serverNowMs());  // daily rollover, default 05:00 UTC
nowPlaying(schedule, clock.serverNowMs(), dayStart);
// → {slot, songPositionMs, inGap, finalGap}; slot is null past the last slot (or with no slots)
upcomingSlots(schedule, clock.serverNowMs(), dayStart, { tomorrow });
// → {now, next: [3 slots]}, continuing into tomorrow's slots when given; each has startMs

const speaker = speakerDelayMs(audioContext);             // outputLatency + baseLatency in ms, else 0
const gap = audioGapMs(audio.currentTime * 1000, station, speaker); // sync log value: speaker delay removed
if (shouldCorrect(gap)) reseek();                         // once, in ghost preview (> 50 ms)
if (shouldCorrect(gap, DRIFT_THRESHOLD_MS)) fixAtNextSong(); // > 150 ms: next song start, never mid-song
```

A slot is `{i, startSec, endSec, provider, mapId, versionHash, title, artist, cover, source}`, in
seconds from the station day start. Each slot is followed by a 10-second gap; the last slot's
gap and the leftover time to 86,400 s are the final gap. Schedules may be passed as the
route body (`{slots}`) or a slot array.

Song speed must stay at normal on stations so everyone stays on the shared clock; the game
assembly disables the speed option there. This package has no UI or audio code.

## License

The code is [MIT](LICENSE), Copyright (c) 2026 Gambit Games LLC.

AeroBeat, the AeroBeat logo and AeroBeat art are trademarks of Gambit Games LLC. The open-source license covers the code only and grants no right to use the AeroBeat name or branding; forks must use a different name.

Capture Data: `uploadCapture(gzBytes, meta, captureId?)` (retry-safe), `listCaptures(map)`,
`captureDownloadUrl(id)`, `setCaptureOptOut(bool)`; `athlete.capture` / `roles` / `devMode`
come from `/v1/me`. Live check: `AWS_PROFILE=aerobeat node scripts/live-capture.mjs`.

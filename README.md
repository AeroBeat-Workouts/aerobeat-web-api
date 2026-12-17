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

## License

The code is [MIT](LICENSE), Copyright (c) 2026 Gambit Games LLC.

AeroBeat, the AeroBeat logo and AeroBeat art are trademarks of Gambit Games LLC. The open-source license covers the code only and grants no right to use the AeroBeat name or branding; forks must use a different name.

Capture Data: `uploadCapture(gzBytes, meta, captureId?)` (retry-safe), `listCaptures(map)`,
`captureDownloadUrl(id)`, `setCaptureOptOut(bool)`; `athlete.capture` / `roles` / `devMode`
come from `/v1/me`. Live check: `AWS_PROFILE=aerobeat node scripts/live-capture.mjs`.

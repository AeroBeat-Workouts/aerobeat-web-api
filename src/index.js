// @ts-check
// aerobeat-web-api: the game's one manager for athlete identity, entitlements and the
// AeroBeat API. Vendor-neutral: the sign-in provider is injected (today
// aerobeat-web-vendor-cognito). Payments need no browser vendor: checkout and the
// billing portal are pages the AeroBeat API hands back.
//
//   const api = createAeroWebApi({ signIn: createCognitoSignIn({...}) });
//   await api.ready();              // finishes a sign-in redirect if this is one
//   api.athlete                     // {athleteId, email, tier} | null
//   api.onChange(fn)                // athlete changed (signed in/out, tier change)
//   await api.signIn({provider: "Google"}); await api.signOut();
//   await api.subscribe();          // goes to the payment page
//   await api.manageBilling();      // goes to the billing page
//   await api.request("/v1/requests", {method: "POST", body: {...}}) // token attached
//   await api.postPlay({song, ratingKey, sections, ...}); await api.getRating();
//   await api.claimGuestRating(sessionRatings); await api.getRatingHistory(90);

/**
 * @typedef {{beginSignIn(o?: {provider?: string}): Promise<void>, completeSignIn(url: string): Promise<void>,
 *   getToken(): Promise<string | null>, signOut(): Promise<void>}} SignInProvider
 * @typedef {{athleteId: string, email?: string, tier: "free" | "paid" | "admin", roles?: string[], devMode?: boolean, capture?: boolean, ageRequired?: boolean, friends?: any, progress?: AthleteProgress}} AthleteView
 * @typedef {{goalDays?: number | null, completedDays?: number, level?: number | null, points?: number | null, days: boolean[]}} AthleteProgress Monday–Sunday flags
 * @typedef {"flow-webcam" | "flow-vr" | "boxing-webcam" | "boxing-vr"} RatingKey
 * @typedef {{kind?: "song_play" | "playlist_play", song?: string, playlist?: string, durationSec?: number,
 *   completed?: boolean, mode?: "flow" | "boxing", input?: string, score?: {points?: number, accuracy?: number, combo?: number},
 *   calories?: number, ratingKey?: RatingKey, sections?: {stars: number, notes: number, s: number}[],
 *   accuracy?: number, avgStars?: number, rating?: {before: number, after: number},
 *   punches?: number, region?: string}} PlayEvent
 */

/** The four internal ratings: mode × input family. */
export const RATING_KEYS = ["flow-webcam", "flow-vr", "boxing-webcam", "boxing-vr"];

export class AeroApiError extends Error {
  /** @param {string} code @param {string} message @param {number} status @param {boolean} retryable */
  constructor(code, message, status, retryable) { super(message); this.code = code; this.status = status; this.retryable = retryable; }
}

/**
 * @param {{signIn: SignInProvider, baseUrl?: string, callbackPath?: string,
 *   location?: {href: string, assign(url: string): void}, history?: {replaceState(d: unknown, t: string, u: string): void},
 *   fetch?: typeof globalThis.fetch}} o
 */
/**
 * The athlete's country (ISO 3166-1 alpha-2) from the browser locale, for community
 * totals. No geolocation prompt; returns undefined when the locale has no region.
 * @param {readonly string[]} [languages]
 */
export function browserRegion(languages = globalThis.navigator?.languages ?? []) {
  for (const l of languages) {
    try { const r = new Intl.Locale(l).maximize().region; if (r && /^[A-Z]{2}$/.test(r)) return r; } catch { /* skip bad tags */ }
  }
  return undefined;
}

export function createAeroWebApi(o) {
  const baseUrl = o.baseUrl ?? "https://api.aerobeat-workouts.com";
  const callbackPath = o.callbackPath ?? "/auth/callback";
  const loc = o.location ?? globalThis.location;
  const hist = o.history ?? globalThis.history;
  const fetchFn = o.fetch ?? globalThis.fetch.bind(globalThis);
  /** @type {AthleteView | null} */ let athlete = null;
  /** @type {Set<(a: AthleteView | null) => void>} */ const listeners = new Set();
  /** @type {Promise<void> | null} */ let readyPromise = null;

  /** @param {AthleteView | null} next */
  function set(next) {
    const same = JSON.stringify(next) === JSON.stringify(athlete);
    athlete = next;
    if (!same) for (const fn of listeners) fn(athlete);
  }

  /**
   * Call the AeroBeat API with the athlete's token attached (when signed in).
   * @param {string} path @param {{method?: string, body?: unknown, auth?: boolean}} [opts]
   */
  async function request(path, opts = {}) {
    const token = opts.auth === false ? null : await o.signIn.getToken();
    const res = await fetchFn(`${baseUrl}${path}`, {
      method: opts.method ?? (opts.body ? "POST" : "GET"),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(opts.body ? { "content-type": "application/json" } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    const body = text ? JSON.parse(text) : null;
    if (!res.ok && res.status !== 404) throw new AeroApiError(body?.code ?? "internal", body?.message ?? `HTTP ${res.status}`, res.status, !!body?.retryable);
    return { status: res.status, body };
  }

  /** Adds the browser's IANA time zone (`?tz=`) for local-day credit; omitted when unavailable (server falls back to UTC). @param {string} path */
  function withTz(path) {
    let tz;
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* Time zone unavailable. */ }
    return tz ? `${path}?tz=${encodeURIComponent(tz)}` : path;
  }

  async function refreshAthlete() {
    if (!(await o.signIn.getToken())) { set(null); return null; }
    const { body } = await request(withTz("/v1/me"));
    set(body ? { athleteId: body.athleteId, tier: body.tier, roles: body.roles ?? [], devMode: Boolean(body.devMode), capture: Boolean(body.capture), ...(body.email ? { email: body.email } : {}),
      ...(body.progress ? { progress: body.progress } : {}),
      ...("ageRequired" in body ? { ageRequired: Boolean(body.ageRequired), friends: body.friends ?? null } : {}) } : null);
    return athlete;
  }

  return {
    get athlete() { return athlete; },
    /** @param {(a: AthleteView | null) => void} fn */
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** Completes a sign-in redirect if this page load is one, then loads the athlete. */
    ready() {
      readyPromise ??= (async () => {
        const here = new URL(loc.href);
        if (here.pathname === callbackPath && (here.searchParams.has("code") || here.searchParams.has("error"))) {
          await o.signIn.completeSignIn(loc.href);
          hist.replaceState(null, "", "/");
        }
        await refreshAthlete().catch(() => set(null));
      })();
      return readyPromise;
    },

    /** @param {{provider?: "Google"}} [opts] */
    signIn(opts) { return o.signIn.beginSignIn(opts); },
    async signOut() { set(null); await o.signIn.signOut(); },
    refresh: refreshAthlete,

    async subscribe() {
      const { body } = await request("/v1/billing/checkout", { method: "POST" });
      loc.assign(body.url);
    },
    async manageBilling() {
      const { body } = await request("/v1/billing/portal", { method: "POST" });
      loc.assign(body.url);
    },

    // Athlete score (plan 2026-12-01-athlete-score §5). Guests keep ratings in
    // sessionStorage and send nothing, so postPlay/getRating return null when signed out.

    /**
     * Record a song or playlist play. v2 song_play fields: ratingKey, sections (≤ 64 of
     * {stars, notes, s} with s 0–1), accuracy (percent, 0–100), avgStars, rating {before, after}.
     * Returns `{id, rating?}`: the event id and, for rated plays, the recomputed rating.
     * @param {PlayEvent} event
     */
    async postPlay(event) {
      if (!(await o.signIn.getToken())) return null;
      if (event.ratingKey !== undefined && !RATING_KEYS.includes(event.ratingKey)) throw new AeroApiError("invalid_request", "unknown ratingKey", 400, false);
      const body = { kind: "song_play", ...event, ...(event.sections ? { sections: event.sections.slice(0, 64) } : {}) };
      return (await request(withTz("/v1/activity"), { method: "POST", body })).body;
    },
    /** The four ratings plus the blended athlete score (0–100). */
    async getRating() {
      if (!(await o.signIn.getToken())) return null;
      return (await request("/v1/rating")).body;
    },
    /**
     * Adopt the guest's session ratings into the account (once, only while it has none;
     * the server bounds R ≤ 6.5, σ ≥ 0.5). Returns the rating view. When the account already
     * has a rating the server answers 400; that is not an error: the account's own rating
     * (GET /v1/rating) is returned instead.
     * @param {Partial<Record<RatingKey, {R: number, sigma: number, sections?: number}>>} ratings
     */
    async claimGuestRating(ratings) {
      try {
        return (await request("/v1/rating/claim", { method: "POST", body: { ratings } })).body;
      } catch (e) {
        if (/** @type {any} */ (e)?.status === 400) return (await request("/v1/rating")).body;
        throw e;
      }
    },
    /** Daily rating points for the last `days` days (paid). @param {number} [days] */
    async getRatingHistory(days = 90) {
      const d = Math.max(1, Math.min(365, Math.floor(days) || 90));
      return (await request(`/v1/rating/history?days=${d}`)).body;
    },

    // Capture Data (motion recording per run). On for signed-in athletes unless they opt out;
    // `athlete.capture` in /v1/me says whether it is on.
    /** Upload one gzipped capture: asks for a URL sized to the bytes, PUTs to storage, records it.
     *  Idempotent per captureId, so a retry after a failed `complete` is safe.
     *  @param {Uint8Array} gz @param {{map: string, mode: string, input: string, durationSec: number, difficulty?: string}} meta
     *  @param {string} [captureId] resume an earlier upload whose `complete` failed */
    async uploadCapture(gz, meta, captureId) {
      let id = captureId;
      if (!id) {
        const { body } = await request("/v1/captures", { body: { bytes: gz.byteLength } });
        const put = await fetchFn(body.uploadUrl, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: gz });
        if (!put.ok) throw new AeroApiError("internal", `capture upload failed (${put.status})`, put.status, true);
        id = body.captureId;
      }
      await request(`/v1/captures/${id}/complete`, { body: { ...meta, bytes: gz.byteLength } });
      return { captureId: id };
    },
    /** @param {string} [map] e.g. "beatsaver:562b2" */
    async listCaptures(map) { return (await request(`/v1/captures${map ? `?map=${encodeURIComponent(map)}` : ""}`)).body.captures; },
    /** @param {string} captureId */
    async captureDownloadUrl(captureId) { return (await request(`/v1/captures/${captureId}`)).body.downloadUrl; },
    /** Turn Capture Data off (true) or back on (false). @param {boolean} optOut */
    async setCaptureOptOut(optOut) {
      await request("/v1/me/prefs", { method: "PUT", body: { captureOptOut: Boolean(optOut) } });
      await refreshAthlete();
    },

    // Friends (plan: aerobeat-web-assembly/.plans/2026-12-01-friends-design.md). Signed-in only.
    friends: {
      /** Age step at first sign-in. Under 13 deletes the account; the caller then signs out. @param {number} month @param {number} year */
      async setAge(month, year) { const r = (await request("/v1/me/age", { method: "PUT", body: { month, year } })).body; if (r?.band === "under13") { set(null); await o.signIn.signOut(); } else await refreshAthlete(); return r; },
      async me() { return (await request("/v1/friends/me")).body; },
      /** @param {{handle?: string, enabled?: boolean, searchable?: boolean, share?: Record<string, boolean>}} changes */
      async update(changes) { const r = (await request("/v1/friends/me", { method: "PUT", body: changes })).body; await refreshAthlete(); return r; },
      /** Delete all friends data (keeps only the age band). */
      async deleteAll() { const r = (await request("/v1/friends/me", { method: "DELETE" })).body; await refreshAthlete(); return r; },
      async rotateCode() { return (await request("/v1/friends/code/rotate", { method: "POST", body: {} })).body; },
      async invite() { return (await request("/v1/friends/invites", { method: "POST", body: {} })).body; },
      /** @param {{code?: string, handle?: string, invite?: string}} by */
      async request(by) { return (await request("/v1/friends/requests", { body: by })).body; },
      /** @param {string} athleteId */
      async accept(athleteId) { return (await request(`/v1/friends/requests/${encodeURIComponent(athleteId)}/accept`, { method: "POST", body: {} })).body; },
      /** @param {string} athleteId */
      async decline(athleteId) { return (await request(`/v1/friends/requests/${encodeURIComponent(athleteId)}/decline`, { method: "POST", body: {} })).body; },
      async list() { return (await request("/v1/friends")).body; },
      /** @param {string} athleteId */
      async remove(athleteId) { return (await request(`/v1/friends/${encodeURIComponent(athleteId)}`, { method: "DELETE" })).body; },
      /** @param {string} athleteId @param {boolean} [on] */
      async block(athleteId, on = true) { return (await request(`/v1/friends/${encodeURIComponent(athleteId)}/block`, { method: on ? "POST" : "DELETE", ...(on ? { body: {} } : {}) })).body; },
      /** @param {string} athleteId @param {"offensive_handle" | "harassment" | "cheating"} reason */
      async report(athleteId, reason) { return (await request("/v1/reports", { body: { athlete: athleteId, reason } })).body; },
      async view() { return (await request("/v1/friends/view")).body; },
      async feed() { return (await request("/v1/friends/feed")).body; },
      async news() { return (await request("/v1/friends/news")).body; },
      /** @param {string} playlistId */
      async playlist(playlistId) { return (await request(`/v1/friends/playlist/${encodeURIComponent(playlistId)}`)).body; },
      /** @param {string} owner @param {string} workoutId @param {"thumbs_up" | "hundred" | "high_five" | "heart" | "fire" | null} emoji */
      async react(owner, workoutId, emoji) { return (await request(`/v1/friends/feed/${encodeURIComponent(owner)}/${encodeURIComponent(workoutId)}/reaction`, emoji ? { method: "PUT", body: { emoji } } : { method: "DELETE" })).body; },
      async referrals() { return (await request("/v1/friends/referrals")).body; },
      async trends() { return (await request("/v1/me/trends")).body; },
    },
    notify: {
      async get() { return (await request("/v1/notify/me")).body; },
      /** @param {{email?: Record<string, boolean>, tz?: string}} changes */
      async update(changes) { return (await request("/v1/notify/me", { method: "PUT", body: changes })).body; },
      /** Sends the browser's time zone for quiet hours. @param {string} phone @param {boolean} consent */
      async smsStart(phone, consent) { return (await request("/v1/notify/sms/start", { body: { phone, consent, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } })).body; },
      /** @param {string} code */
      async smsConfirm(code) { return (await request("/v1/notify/sms/confirm", { body: { code } })).body; },
      async smsStop() { return (await request("/v1/notify/sms", { method: "DELETE" })).body; },
      async alerts() { return (await request("/v1/notify/alerts")).body; },
    },

    // Radio stations (Pro only; plan aerobeat-bsgen-service/.plans/2026-12-21-radio-stations.md §4.3).
    // Free accounts get AeroApiError code "forbidden_tier", status 403.
    /** Stations: name, cover, description, intensity band, tier and the current slot. */
    async listStations() { return (await request("/v1/stations")).body; },
    /** Today's slots, plus tomorrow's in the last hour before rollover. @param {string} stationId */
    async stationSchedule(stationId) { return (await request(`/v1/stations/${encodeURIComponent(stationId)}/schedule`)).body; },
    /** This athlete's points, accuracy, grade and leaderboards for one station. @param {string} stationId */
    async stationStats(stationId) { return (await request(withTz(`/v1/stations/${encodeURIComponent(stationId)}/stats`))).body; },
    /** Server time in epoch ms (`GET /v1/time` → `{serverMs}`); feed to createStationClock. */
    async serverTime() {
      const { status, body } = await request("/v1/time");
      if (status !== 200 || !Number.isFinite(body?.serverMs)) throw new AeroApiError("internal", "no server time", status, true);
      return /** @type {number} */ (body.serverMs);
    },

    request,
  };
}

export * from "./station-clock.js";

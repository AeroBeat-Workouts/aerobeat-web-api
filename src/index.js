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

/**
 * @typedef {{beginSignIn(o?: {provider?: string}): Promise<void>, completeSignIn(url: string): Promise<void>,
 *   getToken(): Promise<string | null>, signOut(): Promise<void>}} SignInProvider
 * @typedef {{athleteId: string, email?: string, tier: "free" | "paid" | "admin"}} AthleteView
 */

export class AeroApiError extends Error {
  /** @param {string} code @param {string} message @param {number} status @param {boolean} retryable */
  constructor(code, message, status, retryable) { super(message); this.code = code; this.status = status; this.retryable = retryable; }
}

/**
 * @param {{signIn: SignInProvider, baseUrl?: string, callbackPath?: string,
 *   location?: {href: string, assign(url: string): void}, history?: {replaceState(d: unknown, t: string, u: string): void},
 *   fetch?: typeof globalThis.fetch}} o
 */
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

  async function refreshAthlete() {
    if (!(await o.signIn.getToken())) { set(null); return null; }
    const { body } = await request("/v1/me");
    set(body ? { athleteId: body.athleteId, tier: body.tier, ...(body.email ? { email: body.email } : {}) } : null);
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

    request,
  };
}

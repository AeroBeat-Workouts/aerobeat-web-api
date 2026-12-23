// @ts-check
// Radio station timing (plan aerobeat-bsgen-service/.plans/2026-12-21-radio-stations.md §4.2, §5.1–5.2).
// Pure and injectable: no audio element, no UI. "What's playing now" is arithmetic on the
// server clock, never the raw device clock.
//
//   const clock = createStationClock({ fetchServerMs: api.serverTime });
//   await clock.sync();                                  // tune-in: 5 samples, shortest round trip wins
//   const dayStart = stationDayStartMs(clock.serverNowMs());
//   nowPlaying(schedule, clock.serverNowMs(), dayStart); // {slot, songPositionMs, inGap, finalGap}
//   await clock.resync();                                // once per song, in the gap

/**
 * @typedef {{i: number, startSec: number, endSec: number, provider: string, mapId: string, versionHash: string,
 *   title: string, artist: string, cover: string, source: "pool" | "potd"}} StationSlot
 * @typedef {StationSlot[] | {slots?: StationSlot[]} | null | undefined} StationSchedule slots, or a body holding them
 */

export const DAY_MS = 86_400_000;
/** Seconds after `endSec` before the next slot starts (song result + countdown). */
export const SLOT_GAP_SEC = 10;
/** One-time correction during ghost preview: re-seek when audio is off by more than this. */
export const CORRECTION_THRESHOLD_MS = 50;
/** Drift beyond this is corrected at the next song start, in the gap (never mid-song). */
export const DRIFT_THRESHOLD_MS = 150;

/**
 * Cristian's algorithm anchored to the monotonic clock: offset = serverMs + rtt/2 − local,
 * where local is `now()` (performance.now) when the reply arrived. A changed device clock
 * therefore cannot move the station.
 * @param {{fetchServerMs: () => Promise<number>, now?: () => number, wallNow?: () => number}} o
 *   `wallNow` is only used to report the device clock's skew for the sync log.
 */
export function createStationClock({ fetchServerMs, now = () => performance.now(), wallNow = Date.now }) {
  /** @type {number | null} */ let offset = null;
  /** @type {{offsetMs: number, rttMs: number, deviceSkewMs: number} | null} */ let lastSync = null;

  async function sample() {
    const t0 = now();
    const serverMs = await fetchServerMs();
    const t1 = now();
    const rttMs = t1 - t0;
    return { offsetMs: serverMs + rttMs / 2 - t1, rttMs, wall: wallNow() - t1 };
  }

  /**
   * Take `samples` readings in turn and keep the one with the shortest round trip.
   * `pause` is awaited between readings, outside the timed round trip, so a caller can space them out.
   * @param {number} [samples] @param {{pause?: () => Promise<unknown>}} [options]
   */
  async function sync(samples = 5, { pause } = {}) {
    /** @type {Awaited<ReturnType<typeof sample>> | null} */ let best = null;
    let error;
    for (let k = 0; k < Math.max(1, samples); k++) {
      if (k && pause) await pause();
      try { const s = await sample(); if (!best || s.rttMs < best.rttMs) best = s; } catch (e) { error = e; }
    }
    if (!best) throw error;
    offset = best.offsetMs;
    lastSync = { offsetMs: best.offsetMs, rttMs: best.rttMs, deviceSkewMs: best.offsetMs - best.wall };
    return lastSync;
  }

  return {
    sync,
    /** One sample, once per song in the gap: catches drift and sleeping tabs. */
    resync() { return sync(1); },
    /** Server time now, in epoch ms. Throws before the first sync. */
    serverNowMs() {
      if (offset === null) throw new Error("station clock not synced");
      return now() + offset;
    },
    /** `{offsetMs, rttMs, deviceSkewMs}` of the kept sample, or null. The error is at most rttMs/2. */
    get lastSync() { return lastSync; },
  };
}

/**
 * Start of the station day containing `serverNowMs`: the daily POTD rollover hour, in UTC.
 * @param {number} serverNowMs @param {number} [releaseHourUtc]
 */
export function stationDayStartMs(serverNowMs, releaseHourUtc = 5) {
  const shift = releaseHourUtc * 3_600_000;
  return Math.floor((serverNowMs - shift) / DAY_MS) * DAY_MS + shift;
}

/** @param {StationSchedule} schedule @returns {StationSlot[]} */
function slotsOf(schedule) { return Array.isArray(schedule) ? schedule : schedule?.slots ?? []; }

/**
 * What is playing now (§4.2). `songPositionMs` is the station position within the slot's song;
 * past `endSec` the slot is `inGap`. Past the last slot (or with no slots: off air) it is the
 * final gap with `slot: null`. The last slot's own gap is also `finalGap`.
 * @param {StationSchedule} schedule @param {number} serverNowMs @param {number} dayStartMs
 * @returns {{slot: StationSlot | null, songPositionMs: number, inGap: boolean, finalGap: boolean}}
 */
export function nowPlaying(schedule, serverNowMs, dayStartMs) {
  const slots = slotsOf(schedule);
  const elapsedMs = Math.min(DAY_MS, Math.max(0, serverNowMs - dayStartMs));
  const elapsed = elapsedMs / 1000;
  const k = slots.findIndex((s) => s.startSec <= elapsed && elapsed < s.endSec + SLOT_GAP_SEC);
  if (k < 0) return { slot: null, songPositionMs: 0, inGap: true, finalGap: true };
  const slot = slots[k];
  const inGap = elapsed >= slot.endSec;
  return { slot, songPositionMs: elapsedMs - slot.startSec * 1000, inGap, finalGap: inGap && k === slots.length - 1 };
}

/**
 * Station preview: now playing plus the next `count` slots. When today runs out, continues
 * with `tomorrow`'s schedule if given. Each slot gains `startMs`, its server epoch start.
 * @param {StationSchedule} today @param {number} serverNowMs @param {number} dayStartMs
 * @param {{tomorrow?: StationSchedule, count?: number}} [o]
 * @returns {{now: (StationSlot & {startMs: number}) | null, next: (StationSlot & {startMs: number})[]}}
 */
export function upcomingSlots(today, serverNowMs, dayStartMs, { tomorrow, count = 3 } = {}) {
  const { slot } = nowPlaying(today, serverNowMs, dayStartMs);
  const at = (/** @type {number} */ base) => (/** @type {StationSlot} */ s) => ({ ...s, startMs: base + s.startSec * 1000 });
  const all = [...slotsOf(today).map(at(dayStartMs)), ...slotsOf(tomorrow).map(at(dayStartMs + DAY_MS))];
  const from = slot ? slotsOf(today).indexOf(slot) + 1 : all.findIndex((s) => s.startMs > serverNowMs);
  return { now: slot ? all[from - 1] : null, next: from < 0 ? [] : all.slice(from, from + count) };
}

/**
 * Audio vs station position, in ms (positive: audio is ahead). `speakerDelayMs` is the
 * deliberate lead the client plays with (see `speakerDelayMs`); it is removed here, so the
 * value measures sync, not speakers. This is the value the R1 sync log records.
 * @param {number} audioPositionMs @param {number} stationPositionMs @param {number} [speakerMs]
 */
export function audioGapMs(audioPositionMs, stationPositionMs, speakerMs = 0) {
  return audioPositionMs - speakerMs - stationPositionMs;
}

/** @param {number} gapMs @param {number} [thresholdMs] 50 ms in ghost preview; DRIFT_THRESHOLD_MS at next song start */
export function shouldCorrect(gapMs, thresholdMs = CORRECTION_THRESHOLD_MS) { return Math.abs(gapMs) > thresholdMs; }

/**
 * Speaker delay from Web Audio (`outputLatency + baseLatency`, seconds → ms), or 0 where the
 * browser does not report them. The audio is seeked to `stationPositionMs + speakerDelayMs`.
 * @param {{outputLatency?: number, baseLatency?: number} | null | undefined} audioContext
 */
export function speakerDelayMs(audioContext) {
  const s = (/** @type {number | undefined} */ v) => (Number.isFinite(v) && /** @type {number} */ (v) > 0 ? /** @type {number} */ (v) : 0);
  return (s(audioContext?.outputLatency) + s(audioContext?.baseLatency)) * 1000;
}

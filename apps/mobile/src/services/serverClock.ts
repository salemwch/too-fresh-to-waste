/**
 * The server's time, for every order deadline the app decides on its own
 * (cancel window, report window, payment window, pickup code expiry).
 *
 * The phone's clock belongs to the customer, who can set it to anything. Every
 * backend response carries an envelope `timestamp` (set when the response is
 * built, on errors too), so the API client hands each one to
 * `recordServerTime`. The sample is kept with a monotonic reading taken at
 * receipt (`performance.now()`), which does not move when the wall clock is
 * changed. The server's time now is then:
 *
 *   last server timestamp + (monotonic now - monotonic at receipt)
 *
 * Before any response has arrived there is nothing to go on, so `serverNow()`
 * falls back to the phone's clock. A missing or unparseable timestamp is
 * ignored and the previous sample kept.
 *
 * Runs on every response: no allocation when recording, two numbers of state.
 * The sample is a little behind the server (by the time the response spent on
 * the network), well under the minute the deadlines are shown in.
 */

/** No sample yet. */
const NONE = -1;

let serverMsAtSample = NONE;
let monotonicAtSample = 0;

/**
 * A clock that only moves forward with real time. `performance.now()` is
 * monotonic on Hermes and in browsers; without it, the wall clock still makes
 * the server offset right at the moment of the sample.
 */
function monotonicNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

/**
 * Records the envelope timestamp of one response body. Accepts any body: only
 * an object with a parseable string `timestamp` counts.
 */
export function recordServerTime(body: unknown): void {
  if (body === null || typeof body !== 'object') return;
  const timestamp = (body as { timestamp?: unknown }).timestamp;
  if (typeof timestamp !== 'string') return;
  const serverMs = Date.parse(timestamp);
  if (!Number.isFinite(serverMs)) return;
  serverMsAtSample = serverMs;
  monotonicAtSample = monotonicNow();
}

/** Milliseconds since the epoch, by the server's clock (or the phone's, before any sample). */
export function serverNowMs(): number {
  if (serverMsAtSample === NONE) return Date.now();
  return serverMsAtSample + (monotonicNow() - monotonicAtSample);
}

/** The server's time now. A new Date per call, like `new Date()`. */
export function serverNow(): Date {
  return new Date(serverNowMs());
}

/** Forgets the sample. Tests only: a sample otherwise lives for the whole app session. */
export function resetServerClock(): void {
  serverMsAtSample = NONE;
  monotonicAtSample = 0;
}

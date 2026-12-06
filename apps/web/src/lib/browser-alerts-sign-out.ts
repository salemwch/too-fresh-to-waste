/**
 * The sign-out's side of browser alerts (`lib/browser-alerts`): before
 * `POST /auth/logout` ends the session, this browser stops receiving the
 * user's alerts.
 *
 * Kept apart so the sign-out, offered on every page, does not import that
 * module (and the API client it brings) statically: it is loaded here on
 * demand. Only /merchant/dashboard already carries it, through its alerts
 * card; Firebase itself is always loaded on demand.
 *
 * The load and the release share one time box: on a page that never loaded
 * the module the load is a chunk download, and neither it nor a slow release
 * may hold the sign-out.
 */
type BrowserAlertsModule = typeof import('./browser-alerts');

/** The sign-out waits at most this long for the release, the module's load included. */
export const RELEASE_TIMEOUT_MS = 3_000;

const loadBrowserAlerts = (): Promise<BrowserAlertsModule> => import('./browser-alerts');

/**
 * Releases this browser's alerts, best effort: resolves when the release is
 * done or the time box is up, whichever comes first, and never throws.
 * `load` is the module's import (a stand-in in tests).
 */
export async function releaseBrowserAlertsOnSignOut(
  load: () => Promise<BrowserAlertsModule> = loadBrowserAlerts,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<void>(resolve => {
    timer = setTimeout(resolve, RELEASE_TIMEOUT_MS);
  });
  const released = load()
    .then(alerts => alerts.releaseBrowserAlerts())
    .catch(() => undefined);
  try {
    await Promise.race([released, timeUp]);
  } finally {
    clearTimeout(timer);
  }
}

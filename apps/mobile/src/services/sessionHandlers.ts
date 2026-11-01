/**
 * The session work the network layer needs from the auth feature, handed in
 * once at start-up instead of imported.
 *
 * `apiClient` and `authRefresh` sit below the auth slice: the slice reaches
 * them through its thunks (sign-out -> device unlink -> NotificationService ->
 * notification tap -> apiClient). When they imported the slice back, the
 * import cycle meant a value could be undefined at import time depending on
 * which file Metro reached first (`no-circular`,
 * docs/decisions/0003-mobile-dependency-rules.md). So this module imports
 * nothing at runtime: the store setup (`src/store/index.ts`) fills it with
 * `registerSessionHandlers()` right after the store exists, the same moment
 * `setAppStore` runs, so a dispatch and the handlers are always there together.
 *
 * Before that (cold start, or a test that never wires it), `getSessionHandlers`
 * returns null and every caller handles it explicitly: no refresh is started
 * and the session is kept, never cleared and never a crash.
 */

import type { AppDispatch } from '@/store';

/** How one dispatched refresh settled, as `refreshTokenAsync` reports it. */
type RefreshSettlement = { fulfilled: true } | { fulfilled: false; payload: unknown };

export interface SessionHandlers {
  /** Dispatches one `POST /auth/refresh` (`refreshTokenAsync`) and reports how it settled. */
  refresh: (dispatch: AppDispatch) => Promise<RefreshSettlement>;
  /**
   * Ends a session whose refresh token the server refused: begins the device
   * unlink (handed no token), clears the query cache and resets the auth state
   * (`forceLocalLogout`). Returns the unlink's start, for the caller to call
   * once the Keychain is cleared.
   */
  endRejectedSession: (dispatch: AppDispatch) => () => void;
}

let handlers: SessionHandlers | null = null;

export function setSessionHandlers(next: SessionHandlers): void {
  handlers = next;
}

/** The registered handlers, or null before the store setup registered them. */
export function getSessionHandlers(): SessionHandlers | null {
  return handlers;
}

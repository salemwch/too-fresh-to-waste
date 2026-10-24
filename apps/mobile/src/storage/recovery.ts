/**
 * The two ways out of storage recovery: Try again (also run on its own when
 * the app returns to the foreground) and Reset, which the user confirms.
 *
 * Neither restarts the app: RNRestart only recreates the Activity and the JS
 * context survives it (see SettingsScreen), so the new stores are installed in
 * place. Every store read goes through storage/mmkv's views, which look the
 * store up per call, so the running app moves onto them at once. The persisted
 * Redux slices (profile cache, location) are written from the session's state
 * from then on: that state is the user's latest, and both slices are rebuilt
 * from the server or the device anyway. The offline queue in `app` is read
 * from disk and flushed.
 *
 * One operation at a time. Two overlapping opens on a device with no key could
 * each write a key and leave the files under one and the keystore holding the
 * other; a reset confirmed after a retry had already unlocked storage would
 * delete live data. Calls made while one is running wait for it and get its
 * result instead of starting another.
 */

import { openStorage, resetStorage } from './bootstrap';
import { getStorageHealth, installStorage, updateStorageHealth } from './storageRuntime';
import { reportStorageState } from './storageTelemetry';

import type { StorageHealth } from './bootstrap';

let inFlight: Promise<StorageHealth> | null = null;

function exclusive(run: () => Promise<StorageHealth>): Promise<StorageHealth> {
  if (inFlight !== null) return inFlight;
  const current = run().finally(() => {
    inFlight = null;
  });
  inFlight = current;
  return current;
}

async function reopen(): Promise<StorageHealth> {
  const next = await openStorage();
  if (next.health.status === 'ready') {
    installStorage(next);
    // A migration this open did is reported here: the startup report has run.
    // A failed reopen reports nothing, as the retry runs on every foreground.
    reportStorageState();
  } else {
    // Keep the in-memory stores the session is running on.
    updateStorageHealth(next.health, next.diagnostics);
  }
  return next.health;
}

/** Runs the bootstrap again: the keystore may answer now. */
export function retryStorage(): Promise<StorageHealth> {
  return exclusive(async () => {
    if (getStorageHealth().status === 'ready') return getStorageHealth();
    const health = await reopen();
    return health;
  });
}

/**
 * Empties every store, then opens them like a fresh install. Only call after
 * the user has confirmed what is lost. Refuses when storage is already
 * healthy, so a confirmation dialog left open across a successful retry
 * cannot delete live data. Throws when the keystore cannot be reached; nothing
 * has been deleted then.
 */
export function resetSavedData(): Promise<StorageHealth> {
  return exclusive(async () => {
    if (getStorageHealth().status === 'ready') return getStorageHealth();
    await resetStorage();
    const health = await reopen();
    return health;
  });
}

/**
 * MMKV Storage Singleton
 * Fast, synchronous key-value storage for React Native
 *
 * MMKV is 30x faster than AsyncStorage and provides synchronous reads.
 * Used for device-level preferences that must be read instantly on app start
 * (e.g., onboarding flags, theme preferences, language settings).
 *
 * @see https://github.com/mrousavy/react-native-mmkv
 */

import { STORE_MARKER_KEY } from './keyValueStore';
import { getStores } from './storageRuntime';

import type { KeyValueStore } from './keyValueStore';

/**
 * The app's MMKV stores are split by LIFETIME, and by nothing else.
 *
 * A separate MMKV instance is only worth having when some data has different
 * clear semantics, encryption, or durability from the rest - otherwise it is
 * just two places to forget to configure.
 *
 *   app     - DURABLE. Data representing user intent that must survive logout,
 *             cache clears and low-storage handlers: the offline write queue
 *             (favourites and reviews made offline; orders are never queued)
 *             and device preferences. Losing anything here loses something
 *             the user did.
 *
 *   cache   - DISPOSABLE. The TanStack Query cache. Safe to drop at any moment;
 *             worst case is one network round-trip. Kept apart so it CAN be
 *             dropped - a "clear cache" action or a storage-pressure handler
 *             must be able to reclaim this space without touching the queue.
 *
 *   redux-persist-storage - Redux slices, owned by redux-persist and purged on
 *             its own schedule. See utils/mmkvStorage.ts.
 *
 * All three are opened by ./bootstrap with the install key before the app's
 * modules load. While storage is in recovery they are in-memory stores, so the
 * app keeps running and nothing it writes survives a restart.
 */

/**
 * Delegates to whatever store ./bootstrap installed, looked up per call.
 *
 * The store marker survives `remove` and `clearAll`: it is how the next launch
 * knows the key fits the store, and a store without it is treated as one the
 * key cannot open.
 */
function storeView(pick: () => KeyValueStore): KeyValueStore {
  return {
    set: (key, value) => pick().set(key, value),
    getString: key => pick().getString(key),
    getNumber: key => pick().getNumber(key),
    getBoolean: key => pick().getBoolean(key),
    remove: key => (key === STORE_MARKER_KEY ? false : pick().remove(key)),
    contains: key => pick().contains(key),
    getAllKeys: () => pick().getAllKeys(),
    clearAll: () => {
      const store = pick();
      const marker = store.getString(STORE_MARKER_KEY);
      store.clearAll();
      if (marker !== undefined) store.set(STORE_MARKER_KEY, marker);
    },
  };
}

export const storage: KeyValueStore = storeView(() => getStores().app);

/**
 * Disposable cache store. See the note above - do not put anything here that
 * the user would miss if it vanished.
 */
export const cacheStorage: KeyValueStore = storeView(() => getStores().cache);

/** The redux-persist store. Read it through utils/mmkvStorage, not directly. */
export const reduxStorage: KeyValueStore = storeView(() => getStores().redux);

/**
 * Type-safe storage wrapper with utility methods
 */
export const mmkvStorage = {
  /**
   * Get string value
   */
  getString(key: string): string | undefined {
    return storage.getString(key);
  },

  /**
   * Set string value
   */
  setString(key: string, value: string): void {
    storage.set(key, value);
  },

  /**
   * Get boolean value
   */
  getBoolean(key: string): boolean | undefined {
    return storage.getBoolean(key);
  },

  /**
   * Set boolean value
   */
  setBoolean(key: string, value: boolean): void {
    storage.set(key, value);
  },

  /**
   * Get number value
   */
  getNumber(key: string): number | undefined {
    return storage.getNumber(key);
  },

  /**
   * Set number value
   */
  setNumber(key: string, value: number): void {
    storage.set(key, value);
  },

  /**
   * Delete a key
   */
  remove(key: string): void {
    storage.remove(key);
  },

  /**
   * Check if key exists
   */
  contains(key: string): boolean {
    return storage.contains(key);
  },

  /**
   * Get all keys
   */
  getAllKeys(): string[] {
    return storage.getAllKeys();
  },

  /**
   * Clear all data (use with caution!)
   */
  clearAll(): void {
    storage.clearAll();
  },
} as const;

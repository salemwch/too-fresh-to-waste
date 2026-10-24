/**
 * Opens the app's encrypted stores before anything reads them.
 *
 * Runs before the app's module graph loads (index.js), and again in the same
 * process when the user retries or resets from storage recovery. It finds or
 * creates the install key, opens the v2 stores with it, and moves an older
 * install's data across from the stores that used the shared build key.
 *
 * When the key cannot be used it returns a recovery state instead of
 * throwing, and the app runs on in-memory stores. A recovery state never
 * deletes, rewrites or re-keys a durable file and never creates a replacement
 * key while encrypted durable stores exist; only `resetStorage`, which the
 * user approves, empties a durable store.
 *
 * Two facts about MMKV shape all of it, both measured on a device (MMKV 2.4,
 * react-native-mmkv 4.3.2):
 * - It opens a file under any key and never checks it. The wrong key reads 0
 *   keys and writes nothing back; `byteSize` (from the file header) still
 *   reports the data. Hence the marker as the key check.
 * - Within one process an id opens once: opening it again returns the cached
 *   instance under its first key. And deleting an id this process opened frees
 *   the native instance while the JS handle (and react-native-mmkv's AppState
 *   listener on it) still points at it: the next call crashes the app. So
 *   `remove` never deletes an opened id, and a file this process opened is
 *   cleared, or left for a later launch to delete, instead.
 *
 * The rules and the crash table are in .claude/work/storage-key-per-install.md.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createMMKV, deleteMMKV, existsMMKV } from 'react-native-mmkv';

import { legacyEncryptionKey } from './encryptionKey';
import {
  createMemoryStore,
  STORE_MARKER_KEY,
  STORE_MARKER_PENDING,
  STORE_MARKER_READY,
} from './keyValueStore';
import {
  deleteStorageKey,
  generateStorageKey,
  readStorageKey,
  SecureStorageUnavailableError,
  writeStorageKey,
} from './storageKey';

import type { KeyValueStore } from './keyValueStore';
import type { StoredKey } from './storageKey';

// ─── Store ids ────────────────────────────────────────────────────────────────

/**
 * Split by lifetime. `app` and `redux` are DURABLE: they hold what the user
 * did (the offline write queue, language, onboarding, the once-per-order
 * prompt flags, persisted profile and location). `cache` is the TanStack Query
 * cache and may be dropped at any time.
 */
export const STORE_IDS = {
  app: 'app-v2',
  cache: 'cache-v2',
  redux: 'redux-persist-storage-v2',
} as const;

/** Pre-v2 ids, encrypted with the build secret (AES-128). */
export const LEGACY_STORE_IDS = {
  app: 'app',
  cache: 'cache',
  redux: 'redux-persist-storage',
} as const;

const DURABLE = ['app', 'redux'] as const;
type DurableStore = (typeof DURABLE)[number];

/**
 * Where an older build kept redux-persist state when MMKV failed to start:
 * AsyncStorage, which is plaintext. Moved into the encrypted store once, then
 * deleted.
 */
export const PLAINTEXT_REDUX_KEY = 'persist:root';

/**
 * How a build-key store may have been written, tried one per launch (an id
 * opens once per process). `app` was plaintext until 2026-07-26 (8296891f),
 * so an install that has not run a build since then still has it that way.
 */
type LegacyCipher = 'build-key' | 'plaintext';

/** Recorded in the v2 store so the next launch tries the next way. */
const LEGACY_ATTEMPT_KEY = '__tftw.legacy-attempt';

// ─── Types ────────────────────────────────────────────────────────────────────

export type RecoveryReason =
  /** The keystore kept throwing. The key may exist; it could not be read. */
  | 'secure-storage-unavailable'
  /** Encrypted durable stores exist and the keystore has no key for them. */
  | 'key-missing'
  /** The keystore returned something that is not a key this app wrote. */
  | 'key-invalid'
  /** The key does not open an existing durable store. */
  | 'key-mismatch'
  /** An older install's stores could not be read or copied. They are kept. */
  | 'migration-failed'
  /** MMKV refused to open a durable store, or no key could be generated. */
  | 'store-open-failed';

export type StorageHealth = { status: 'ready' } | { status: 'recovery'; reason: RecoveryReason };

export interface AppStores {
  app: KeyValueStore;
  cache: KeyValueStore;
  redux: KeyValueStore;
}

/** What happened during the open, reported once Sentry is up (storageTelemetry). */
export interface StorageDiagnostics {
  /** Error name and message behind a recovery state. Never key material. */
  cause?: string;
  /** This open copied data across from the build-key stores. */
  migrated: boolean;
  /** Build-key files are still on disk, to be deleted on a later launch. */
  legacyPending: boolean;
}

export interface OpenedStorage {
  health: StorageHealth;
  stores: AppStores;
  diagnostics: StorageDiagnostics;
}

/** An opened MMKV instance, as far as bootstrap needs one. */
export interface StoreHandle extends KeyValueStore {
  importAllFrom(other: StoreHandle): number;
  /** Bytes of data in the file, from its header: reported under any key. */
  readonly byteSize: number;
}

export interface OpenOptions {
  /** Install key (AES-256), legacy key (AES-128), or none for a plaintext store. */
  encryption: { key: string; type: 'AES-256' | 'AES-128' } | null;
  /** Durable stores try to recover a torn write instead of discarding the file. */
  recover: boolean;
  /** Build-key stores are only ever read. */
  readOnly: boolean;
}

/** Native seams, replaced in tests. */
export interface StorageDeps {
  exists(id: string): boolean;
  open(id: string, options: OpenOptions): StoreHandle;
  /** Deletes the file. Never call it for an id this process has opened. */
  remove(id: string): boolean;
  /** This process has opened the id: it cannot be deleted or reopened differently. */
  wasOpened(id: string): boolean;
  readKey(): Promise<StoredKey>;
  writeKey(key: string): Promise<void>;
  deleteKey(): Promise<void>;
  generateKey(): string;
  legacyKey(): string | undefined;
  readPlaintextRedux(): Promise<string | null>;
  removePlaintextRedux(): Promise<void>;
}

/** Ids opened by this process: deleting one would crash the app later. */
const openedIds = new Set<string>();

const nativeDeps: StorageDeps = {
  exists: id => existsMMKV(id),
  open: (id, { encryption, recover, readOnly }) => {
    const store = createMMKV({
      id,
      ...(encryption ? { encryptionKey: encryption.key, encryptionType: encryption.type } : {}),
      recoveryStrategy: recover ? 'recover-on-error' : 'discard-on-error',
      ...(readOnly ? { readOnly: true } : {}),
    }) as unknown as StoreHandle;
    openedIds.add(id);
    return store;
  },
  remove: id => deleteMMKV(id),
  wasOpened: id => openedIds.has(id),
  readKey: readStorageKey,
  writeKey: writeStorageKey,
  deleteKey: deleteStorageKey,
  generateKey: generateStorageKey,
  legacyKey: legacyEncryptionKey,
  readPlaintextRedux: () => AsyncStorage.getItem(PLAINTEXT_REDUX_KEY),
  removePlaintextRedux: () => AsyncStorage.removeItem(PLAINTEXT_REDUX_KEY),
};

// ─── Bootstrap ────────────────────────────────────────────────────────────────

const memoryStores = (): AppStores => ({
  app: createMemoryStore(),
  cache: createMemoryStore(),
  redux: createMemoryStore(),
});

class RecoveryRequired extends Error {
  constructor(
    readonly reason: RecoveryReason,
    detail: string,
  ) {
    super(detail);
    this.name = 'RecoveryRequired';
  }
}

const describeError = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 300) : String(error);

/**
 * Deletes a store unless this process has opened it, in which case it stays
 * for a later launch. Returns whether the file is gone.
 */
function removeUnopened(deps: StorageDeps, id: string): boolean {
  if (!deps.exists(id)) return true;
  if (deps.wasOpened(id)) return false;
  return deps.remove(id);
}

const markerOf = (store: KeyValueStore): string | undefined => store.getString(STORE_MARKER_KEY);

/** The marker reads back, so the key this handle was opened with fits the file. */
const keyFits = (store: KeyValueStore): boolean => {
  const marker = markerOf(store);
  return marker === STORE_MARKER_PENDING || marker === STORE_MARKER_READY;
};

export async function openStorage(deps: StorageDeps = nativeDeps): Promise<OpenedStorage> {
  const diagnostics: StorageDiagnostics = { migrated: false, legacyPending: false };
  try {
    const stores = await openOrRecover(deps, diagnostics);
    return { health: { status: 'ready' }, stores, diagnostics };
  } catch (error) {
    const reason =
      error instanceof RecoveryRequired
        ? error.reason
        : error instanceof SecureStorageUnavailableError
          ? 'secure-storage-unavailable'
          : 'store-open-failed';
    return {
      health: { status: 'recovery', reason },
      stores: memoryStores(),
      diagnostics: { ...diagnostics, cause: describeError(error) },
    };
  }
}

async function openOrRecover(
  deps: StorageDeps,
  diagnostics: StorageDiagnostics,
): Promise<AppStores> {
  const durableExists = DURABLE.some(name => deps.exists(STORE_IDS[name]));
  const key = await resolveKey(deps, durableExists);

  const durable = {} as Record<DurableStore, StoreHandle>;
  for (const name of DURABLE) {
    durable[name] = openDurable(deps, name, key);
  }

  migrateLegacy(deps, durable, diagnostics);
  await adoptPlaintextRedux(deps, durable.redux);

  return { app: durable.app, redux: durable.redux, cache: openCache(deps, key) };
}

/**
 * Finds the install key, or creates one when nothing on disk is encrypted with
 * a key the keystore has lost.
 */
async function resolveKey(deps: StorageDeps, durableExists: boolean): Promise<string> {
  const stored = await deps.readKey();
  if (stored.kind === 'found') return stored.key;

  // No usable key. A replacement would orphan any durable v2 store, so only a
  // device without one may get a new key: fresh install, Android reinstall, an
  // upgrade from the build-key stores, or a malformed entry with nothing
  // encrypted under it.
  if (durableExists) {
    throw new RecoveryRequired(
      stored.kind === 'invalid' ? 'key-invalid' : 'key-missing',
      `durable stores exist and the keystore entry is ${stored.kind}`,
    );
  }

  let key: string;
  try {
    key = deps.generateKey();
  } catch (error) {
    throw new RecoveryRequired('store-open-failed', describeError(error));
  }
  await deps.writeKey(key);
  return key;
}

function open(deps: StorageDeps, id: string, options: OpenOptions): StoreHandle {
  try {
    return deps.open(id, options);
  } catch (error) {
    throw new RecoveryRequired('store-open-failed', `${id}: ${describeError(error)}`);
  }
}

/**
 * Opens a durable store and proves the key fits it before anything is written.
 * A store with data whose marker does not read back is one the key cannot
 * open: nothing is written to it. An unmarked EMPTY store is a crash between
 * creating the file and writing its marker (or after clearing it for a copy):
 * there is nothing a wrong key could destroy, so it is marked and used.
 */
function openDurable(deps: StorageDeps, name: DurableStore, key: string): StoreHandle {
  const id = STORE_IDS[name];
  const store = open(deps, id, {
    encryption: { key, type: 'AES-256' },
    recover: true,
    readOnly: false,
  });
  if (keyFits(store)) return store;
  if (store.byteSize > 0) {
    throw new RecoveryRequired('key-mismatch', `${id} holds data the install key does not open`);
  }
  const copyFrom = deps.exists(LEGACY_STORE_IDS[name]);
  store.set(STORE_MARKER_KEY, copyFrom ? STORE_MARKER_PENDING : STORE_MARKER_READY);
  return store;
}

/**
 * The cache is allowed to be lost. One the key does not fit is cleared under
 * the key in hand (never deleted: this process has it open), and a cache that
 * will not open at all runs in memory, without taking the durable stores
 * into recovery with it.
 */
function openCache(deps: StorageDeps, key: string): KeyValueStore {
  let cache: StoreHandle;
  try {
    cache = deps.open(STORE_IDS.cache, {
      encryption: { key, type: 'AES-256' },
      recover: false,
      readOnly: false,
    });
  } catch {
    return createMemoryStore();
  }
  if (markerOf(cache) !== STORE_MARKER_READY) {
    cache.clearAll();
    cache.set(STORE_MARKER_KEY, STORE_MARKER_READY);
  }
  removeUnopened(deps, LEGACY_STORE_IDS.cache);
  return cache;
}

/**
 * Copy, check, mark, then delete. Each durable store copies from its build-key
 * store while its marker says pending; the build-key files stay the source of
 * truth until both copies are ready, so a crash at any point leaves a state the
 * next launch finishes (see the table in the work spec). The legacy cache is
 * not copied.
 */
function migrateLegacy(
  deps: StorageDeps,
  durable: Record<DurableStore, StoreHandle>,
  diagnostics: StorageDiagnostics,
): void {
  for (const name of DURABLE) {
    const target = durable[name];
    if (markerOf(target) === STORE_MARKER_READY) continue;

    const legacyId = LEGACY_STORE_IDS[name];
    if (deps.exists(legacyId)) {
      const source = openLegacy(deps, legacyId, target);
      target.clearAll();
      target.set(STORE_MARKER_KEY, STORE_MARKER_PENDING);
      target.importAllFrom(source);
      const missing = source.getAllKeys().filter(k => !target.contains(k));
      if (missing.length > 0) {
        throw new RecoveryRequired(
          'migration-failed',
          `${legacyId}: ${missing.length} entries did not copy`,
        );
      }
      diagnostics.migrated = true;
    }
    target.set(STORE_MARKER_KEY, STORE_MARKER_READY);
  }

  // Both copies are complete. A build-key file this process opened cannot be
  // deleted now (see the header); the next launch, which never opens it,
  // deletes it.
  for (const name of DURABLE) {
    if (!removeUnopened(deps, LEGACY_STORE_IDS[name])) diagnostics.legacyPending = true;
  }
}

/**
 * Opens a build-key store read-only and proves it decoded. A file with data
 * that reads as empty was written another way than this attempt assumed: the
 * attempt is recorded in the v2 store (pending, so the key fits it) and the
 * next launch tries the next way. When none is left the files are kept and
 * storage is in recovery.
 */
function openLegacy(deps: StorageDeps, id: string, target: StoreHandle): StoreHandle {
  // Opened earlier in this process (a retry): it can only reopen the way it
  // was first opened, which already failed. The next launch tries the next way.
  if (deps.wasOpened(id)) {
    throw new RecoveryRequired('migration-failed', `${id} already tried in this process`);
  }
  const buildKey = deps.legacyKey();
  const ciphers: LegacyCipher[] =
    buildKey === undefined ? ['plaintext'] : ['build-key', 'plaintext'];
  const attempt = target.getNumber(LEGACY_ATTEMPT_KEY) ?? 0;
  const cipher = ciphers[attempt];
  if (cipher === undefined) {
    throw new RecoveryRequired('migration-failed', `${id}: no way of reading it is left`);
  }

  let source: StoreHandle;
  try {
    source = deps.open(id, {
      encryption:
        cipher === 'build-key' && buildKey !== undefined
          ? { key: buildKey, type: 'AES-128' }
          : null,
      recover: true,
      readOnly: true,
    });
  } catch (error) {
    target.set(LEGACY_ATTEMPT_KEY, attempt + 1);
    throw new RecoveryRequired('migration-failed', `${id}: ${describeError(error)}`);
  }

  if (source.byteSize > 0 && source.getAllKeys().length === 0) {
    target.set(LEGACY_ATTEMPT_KEY, attempt + 1);
    throw new RecoveryRequired('migration-failed', `${id} did not decode as ${cipher}`);
  }
  return source;
}

/**
 * Moves redux-persist state an older build left in plaintext AsyncStorage into
 * the encrypted store (unless the store already has newer state), then deletes
 * the plaintext copy. A failure here never blocks startup: it is retried on
 * the next launch.
 */
async function adoptPlaintextRedux(deps: StorageDeps, redux: StoreHandle): Promise<void> {
  try {
    const plaintext = await deps.readPlaintextRedux();
    if (plaintext === null) return;
    if (!redux.contains(PLAINTEXT_REDUX_KEY)) redux.set(PLAINTEXT_REDUX_KEY, plaintext);
    await deps.removePlaintextRedux();
  } catch {
    // Left for the next launch; the encrypted store is unaffected.
  }
}

// ─── Reset ────────────────────────────────────────────────────────────────────

/**
 * Empties every store, after the user has confirmed the loss. The only path
 * that clears a durable store or deletes the key.
 *
 * Nothing is touched unless the keystore answers. With a usable key, the v2
 * stores are cleared and kept under it: this process may already have them
 * open, and an id reopens under its first key, so a new key would leave the
 * next writes under the old one. Without one (missing or malformed), nothing
 * was opened under a key in this process: the files and the entry are
 * deleted and the next open is a fresh install.
 */
export async function resetStorage(deps: StorageDeps = nativeDeps): Promise<void> {
  const stored = await deps.readKey();

  if (stored.kind === 'found') {
    for (const id of Object.values(STORE_IDS)) {
      const store = deps.open(id, {
        encryption: { key: stored.key, type: 'AES-256' },
        recover: true,
        readOnly: false,
      });
      store.clearAll();
      store.set(STORE_MARKER_KEY, STORE_MARKER_READY);
    }
    // A build-key file this process opened stays until a later launch, which
    // finds both copies ready and deletes it without opening it.
    for (const id of Object.values(LEGACY_STORE_IDS)) removeUnopened(deps, id);
    return;
  }

  const undeleted = [...Object.values(STORE_IDS), ...Object.values(LEGACY_STORE_IDS)].filter(
    id => !removeUnopened(deps, id),
  );
  if (undeleted.length > 0) {
    throw new Error(`[Storage] Reset could not delete ${undeleted.join(', ')}`);
  }
  if (stored.kind === 'invalid') await deps.deleteKey();
}

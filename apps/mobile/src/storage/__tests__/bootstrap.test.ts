/**
 * The storage bootstrap against a model of the device (test-utils/
 * fakeStorageDevice): files under ciphers, one process at a time, the
 * keystore, and a crash after any write. Each scenario the work spec names has
 * its own case; the interrupted migration and fresh install are checked at
 * EVERY write they make, not at a few chosen points.
 */

import { FakeDevice } from '@/test-utils/fakeStorageDevice';

import {
  LEGACY_STORE_IDS,
  openStorage,
  PLAINTEXT_REDUX_KEY,
  resetStorage,
  STORE_IDS,
} from '../bootstrap';
import { STORE_MARKER_KEY, STORE_MARKER_READY } from '../keyValueStore';

const LEGACY_KEY = 'legacy-build-key';
const LEGACY = { key: LEGACY_KEY, type: 'AES-128' } as const;
const KEY_A = 'A'.repeat(32);
const KEY_B = 'B'.repeat(32);
const v2 = (key: string) => ({ key, type: 'AES-256' }) as const;
const QUEUE_KEY = '@wfa:offline_write_queue';
const READY = { [STORE_MARKER_KEY]: STORE_MARKER_READY };

const QUEUE = JSON.stringify([
  { id: 'FAVORITE_TOGGLE:offer-1', type: 'FAVORITE_TOGGLE', payload: { offerId: 'offer-1' } },
  { id: 'REVIEW_SUBMIT:order-9', type: 'REVIEW_SUBMIT', payload: { rating: 5 } },
]);
const PERSISTED_ROOT = JSON.stringify({ location: '{"manualLocationName":"Sahloul"}' });
const APP_ENTRIES = { [QUEUE_KEY]: QUEUE, 'app-language': 'ar', hasSeenWelcome: true };

/** An install from before this change: three stores under the build key. */
function seedLegacyInstall(device: FakeDevice): void {
  device.seed(LEGACY_STORE_IDS.app, LEGACY, APP_ENTRIES);
  device.seed(LEGACY_STORE_IDS.redux, LEGACY, { 'persist:root': PERSISTED_ROOT });
  device.seed(LEGACY_STORE_IDS.cache, LEGACY, { TFTW_QUERY_CACHE: '{"stale":true}' });
}

/** An install already on the new scheme, under `key`. */
function seedV2Install(device: FakeDevice, key: string): void {
  device.seed(STORE_IDS.app, v2(key), { ...READY, [QUEUE_KEY]: QUEUE });
  device.seed(STORE_IDS.redux, v2(key), { ...READY, 'persist:root': PERSISTED_ROOT });
  device.seed(STORE_IDS.cache, v2(key), { ...READY, TFTW_QUERY_CACHE: '{}' });
  device.keystore = { kind: 'value', value: key };
}

const snapshot = (device: FakeDevice): string =>
  JSON.stringify([...device.files].map(([id, f]) => [id, f.cipher, [...f.data]]));

const storedKey = (device: FakeDevice): string | undefined =>
  device.keystore.kind === 'value' ? device.keystore.value : undefined;

/** The v2 stores hold the legacy data, under the key the keystore holds. */
function expectCopied(device: FakeDevice): void {
  expect(device.read(STORE_IDS.app)).toEqual({ ...READY, ...APP_ENTRIES });
  expect(device.read(STORE_IDS.redux)).toEqual({ ...READY, 'persist:root': PERSISTED_ROOT });
  // The legacy cache is not carried over: cache loss is allowed.
  expect(device.read(STORE_IDS.cache)).toEqual(READY);
  for (const id of Object.values(STORE_IDS)) expect(device.keyOf(id)).toBe(storedKey(device));
  expect(device.destroyedFiles()).toEqual([]);
  expect(device.deletedWhileOpen).toEqual([]);
}

const legacyLeft = (device: FakeDevice): string[] =>
  Object.values(LEGACY_STORE_IDS).filter(id => device.files.has(id));

/** Opens in a new process, as the next launch does. */
async function nextLaunch(device: FakeDevice) {
  device.relaunch();
  const opened = await openStorage(device.deps());
  return opened;
}

describe('openStorage', () => {
  describe('fresh install', () => {
    it('creates one key, stores it, and opens ready v2 stores', async () => {
      const device = new FakeDevice();

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(device.generatedKeys).toHaveLength(1);
      expect(storedKey(device)).toBe(device.generatedKeys[0]);
      for (const id of Object.values(STORE_IDS)) {
        expect(device.keyOf(id)).toBe(device.generatedKeys[0]);
        expect(device.read(id)).toEqual(READY);
      }
      expect(opened.diagnostics).toEqual({ migrated: false, legacyPending: false });
    });

    it('reuses the same key on the next launch and loses nothing', async () => {
      const device = new FakeDevice();
      const first = await openStorage(device.deps());
      first.stores.app.set(QUEUE_KEY, QUEUE);

      const second = await nextLaunch(device);

      expect(second.health).toEqual({ status: 'ready' });
      expect(device.generatedKeys).toHaveLength(1);
      expect(second.stores.app.getString(QUEUE_KEY)).toBe(QUEUE);
    });

    it('writes through to the encrypted files, not to memory', async () => {
      const device = new FakeDevice();
      const opened = await openStorage(device.deps());

      opened.stores.app.set('app-language', 'fr');

      expect(device.read(STORE_IDS.app)?.['app-language']).toBe('fr');
    });

    it('enters recovery, and stores no key, when there is no secure random source', async () => {
      const device = new FakeDevice();
      device.randomUnavailable = true;

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'recovery', reason: 'store-open-failed' });
      expect(opened.diagnostics.cause).toContain('No secure random source');
      expect(device.keystore).toEqual({ kind: 'empty' });
      expect(device.files.size).toBe(0);
    });

    it('replaces a malformed keystore entry when nothing is encrypted under it', async () => {
      const device = new FakeDevice();
      device.keystore = { kind: 'value', value: 'not-a-key' };

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(storedKey(device)).toBe(device.generatedKeys[0]);
    });
  });

  describe('upgrade from the build-key stores', () => {
    it('copies the durable stores and drops the legacy cache', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expectCopied(device);
      expect(opened.stores.app.getString(QUEUE_KEY)).toBe(QUEUE);
      expect(opened.stores.app.getBoolean('hasSeenWelcome')).toBe(true);
      expect(opened.diagnostics).toEqual({ migrated: true, legacyPending: true });
    });

    it('never deletes a build-key file it opened; the next launch deletes them', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);

      await openStorage(device.deps());

      // Read in this process, so deleting them would free a live handle.
      expect(legacyLeft(device)).toEqual([LEGACY_STORE_IDS.app, LEGACY_STORE_IDS.redux]);
      expect(device.deletedWhileOpen).toEqual([]);

      const next = await nextLaunch(device);

      expect(next.health).toEqual({ status: 'ready' });
      expect(next.diagnostics).toEqual({ migrated: false, legacyPending: false });
      expect(legacyLeft(device)).toEqual([]);
      expectCopied(device);
    });

    it('keeps the offline queue items exactly as they were queued', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);

      const opened = await openStorage(device.deps());

      const items = JSON.parse(opened.stores.app.getString(QUEUE_KEY) ?? '[]') as Array<{
        id: string;
      }>;
      expect(items.map(i => i.id)).toEqual(['FAVORITE_TOGGLE:offer-1', 'REVIEW_SUBMIT:order-9']);
    });

    it('migrates an install that only ever had some of the stores', async () => {
      const device = new FakeDevice();
      device.seed(LEGACY_STORE_IDS.app, LEGACY, { [QUEUE_KEY]: QUEUE });

      const opened = await openStorage(device.deps());
      await nextLaunch(device);

      expect(opened.health).toEqual({ status: 'ready' });
      expect(device.read(STORE_IDS.app)?.[QUEUE_KEY]).toBe(QUEUE);
      expect(device.read(STORE_IDS.redux)).toEqual(READY);
      expect(legacyLeft(device)).toEqual([]);
    });

    it('copies a pre-2026-07-26 plaintext app store on the launch after the build key fails', async () => {
      const device = new FakeDevice();
      device.seed(LEGACY_STORE_IDS.app, null, APP_ENTRIES);
      device.seed(LEGACY_STORE_IDS.redux, LEGACY, { 'persist:root': PERSISTED_ROOT });

      const first = await openStorage(device.deps());

      expect(first.health).toEqual({ status: 'recovery', reason: 'migration-failed' });
      expect(device.read(LEGACY_STORE_IDS.app)).toEqual(APP_ENTRIES);

      const second = await nextLaunch(device);

      expect(second.health).toEqual({ status: 'ready' });
      expect(device.read(STORE_IDS.app)).toEqual({ ...READY, ...APP_ENTRIES });
      expect(device.read(STORE_IDS.redux)).toEqual({ ...READY, 'persist:root': PERSISTED_ROOT });
      expect(device.destroyedFiles()).toEqual([]);
    });

    it('keeps the files of a store written under another build key, and never deletes them', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);
      device.legacyKey = 'rotated-key-0000';
      const before = device.read(LEGACY_STORE_IDS.app);

      for (let launch = 0; launch < 3; launch += 1) {
        const opened = await nextLaunch(device);
        expect(opened.health).toEqual({ status: 'recovery', reason: 'migration-failed' });
      }

      expect(device.read(LEGACY_STORE_IDS.app)).toEqual(before);
      expect(device.files.has(LEGACY_STORE_IDS.redux)).toBe(true);
      expect(device.destroyedFiles()).toEqual([]);
    });

    it('keeps the files when the build has no legacy key, and says so', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);
      device.legacyKey = undefined;
      const before = device.read(LEGACY_STORE_IDS.app);

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'recovery', reason: 'migration-failed' });
      expect(device.read(LEGACY_STORE_IDS.app)).toEqual(before);
      expect(device.destroyedFiles()).toEqual([]);
    });

    it('keeps the files when a legacy store will not open', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);
      device.unopenable.add(LEGACY_STORE_IDS.redux);

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'recovery', reason: 'migration-failed' });
      expect(device.files.has(LEGACY_STORE_IDS.app)).toBe(true);
      expect(device.files.has(LEGACY_STORE_IDS.redux)).toBe(true);
      expect(device.destroyedFiles()).toEqual([]);
    });

    it('treats an incomplete copy as a failure and copies again next launch', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);
      device.importDrops = 'hasSeenWelcome';

      const first = await openStorage(device.deps());

      expect(first.health).toEqual({ status: 'recovery', reason: 'migration-failed' });
      expect(legacyLeft(device)).toContain(LEGACY_STORE_IDS.app);

      device.importDrops = null;
      const second = await nextLaunch(device);

      expect(second.health).toEqual({ status: 'ready' });
      expectCopied(device);
    });

    it('does not spend the next way of reading on a retry in the same process', async () => {
      const device = new FakeDevice();
      device.seed(LEGACY_STORE_IDS.app, null, APP_ENTRIES);
      await openStorage(device.deps());

      // The user taps Try again: same process, the id is already open.
      const retried = await openStorage(device.deps());
      expect(retried.health).toEqual({ status: 'recovery', reason: 'migration-failed' });

      const next = await nextLaunch(device);
      expect(next.health).toEqual({ status: 'ready' });
      expect(device.read(STORE_IDS.app)).toEqual({ ...READY, ...APP_ENTRIES });
    });

    it('reads plaintext legacy stores in a dev build without the secret', async () => {
      const device = new FakeDevice();
      device.legacyKey = undefined;
      device.seed(LEGACY_STORE_IDS.app, null, { [QUEUE_KEY]: QUEUE });

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(device.read(STORE_IDS.app)?.[QUEUE_KEY]).toBe(QUEUE);
    });
  });

  describe('plaintext redux state left in AsyncStorage', () => {
    it('moves it into the encrypted store and deletes the plaintext copy', async () => {
      const device = new FakeDevice();
      device.asyncStorage.set('persist:root', PERSISTED_ROOT);

      const opened = await openStorage(device.deps());

      expect(opened.stores.redux.getString(PLAINTEXT_REDUX_KEY)).toBe(PERSISTED_ROOT);
      expect(device.asyncStorage.has('persist:root')).toBe(false);
    });

    it('never overwrites newer state already in the encrypted store', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.asyncStorage.set('persist:root', '{"stale":true}');

      const opened = await openStorage(device.deps());

      expect(opened.stores.redux.getString(PLAINTEXT_REDUX_KEY)).toBe(PERSISTED_ROOT);
      expect(device.asyncStorage.has('persist:root')).toBe(false);
    });

    it('opens ready and keeps the plaintext copy for later when AsyncStorage fails', async () => {
      const device = new FakeDevice();
      device.asyncStorage.set('persist:root', PERSISTED_ROOT);
      device.asyncStorageDown = true;

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(device.asyncStorage.has('persist:root')).toBe(true);
    });
  });

  describe('interrupted migration', () => {
    // How many writes a clean upgrade makes; a crash can land after any of them.
    async function cleanUpgradeWrites(): Promise<number> {
      const device = new FakeDevice();
      seedLegacyInstall(device);
      await openStorage(device.deps());
      return device.writes;
    }

    it('finishes on the next launches whichever write the crash follows', async () => {
      const total = await cleanUpgradeWrites();
      expect(total).toBeGreaterThan(5);

      for (let crashAfter = 0; crashAfter < total; crashAfter += 1) {
        const device = new FakeDevice();
        seedLegacyInstall(device);
        device.crashAfterWrites = crashAfter;
        await openStorage(device.deps());

        const resumed = await nextLaunch(device);
        await nextLaunch(device);

        expect({ crashAfter, health: resumed.health }).toEqual({
          crashAfter,
          health: { status: 'ready' },
        });
        expectCopied(device);
        expect({ crashAfter, legacy: legacyLeft(device) }).toEqual({ crashAfter, legacy: [] });
      }
    });

    it('never makes a second key once the first one was stored', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);
      device.crashAfterWrites = 1; // the key write lands, nothing after it
      await openStorage(device.deps());

      await nextLaunch(device);

      expect(device.generatedKeys).toHaveLength(1);
    });
  });

  describe('interrupted fresh install', () => {
    it('opens ready on the next launch whichever write the crash follows', async () => {
      const probe = new FakeDevice();
      await openStorage(probe.deps());

      for (let crashAfter = 0; crashAfter < probe.writes; crashAfter += 1) {
        const device = new FakeDevice();
        device.crashAfterWrites = crashAfter;
        await openStorage(device.deps());

        const opened = await nextLaunch(device);

        expect({ crashAfter, health: opened.health }).toEqual({
          crashAfter,
          health: { status: 'ready' },
        });
        expect(device.destroyedFiles()).toEqual([]);
      }
    });
  });

  describe('reinstall', () => {
    it('on Android (files and Keystore entry wiped together) starts like a fresh install', async () => {
      const device = new FakeDevice();

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(device.generatedKeys).toHaveLength(1);
    });

    it('on iOS (Keychain item survives, files do not) reuses the surviving key', async () => {
      const device = new FakeDevice();
      device.keystore = { kind: 'value', value: KEY_A };

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(device.generatedKeys).toEqual([]);
      expect(device.keyOf(STORE_IDS.app)).toBe(KEY_A);
    });
  });

  describe('missing key', () => {
    it('enters recovery, makes no new key and leaves the stores untouched', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.keystore = { kind: 'empty' };
      const before = snapshot(device);

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'recovery', reason: 'key-missing' });
      expect(device.generatedKeys).toEqual([]);
      expect(device.keystore).toEqual({ kind: 'empty' });
      expect(snapshot(device)).toBe(before);
    });

    it('runs the session on in-memory stores that write nothing to disk', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.keystore = { kind: 'empty' };
      const before = snapshot(device);

      const opened = await openStorage(device.deps());
      opened.stores.app.set(QUEUE_KEY, '[]');
      opened.stores.redux.set('persist:root', '{}');

      expect(opened.stores.app.getString(QUEUE_KEY)).toBe('[]');
      expect(snapshot(device)).toBe(before);
    });

    it('treats a lone cache as disposable: new key, cache started again', async () => {
      const device = new FakeDevice();
      device.seed(STORE_IDS.cache, v2(KEY_A), { ...READY, TFTW_QUERY_CACHE: '{}' });

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(device.generatedKeys).toHaveLength(1);
      expect(device.read(STORE_IDS.cache)).toEqual(READY);
      expect(device.deletedWhileOpen).toEqual([]);
    });
  });

  describe('a key that does not fit', () => {
    it('enters recovery without writing to the durable store', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.keystore = { kind: 'value', value: KEY_B };
      const before = snapshot(device);

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'recovery', reason: 'key-mismatch' });
      expect(snapshot(device)).toBe(before);
    });

    it('enters recovery without writing even while build-key files remain', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      seedLegacyInstall(device);
      device.keystore = { kind: 'value', value: KEY_B };
      const before = snapshot(device);

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'recovery', reason: 'key-mismatch' });
      expect(snapshot(device)).toBe(before);
    });

    it('enters recovery for a malformed keystore entry and never overwrites it', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.keystore = { kind: 'value', value: 'not-a-key' };

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'recovery', reason: 'key-invalid' });
      expect(device.keystore).toEqual({ kind: 'value', value: 'not-a-key' });
      expect(device.generatedKeys).toEqual([]);
    });

    it('clears only a cache the key does not open, never deletes it, and stays ready', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.seed(STORE_IDS.cache, v2(KEY_B), { ...READY, TFTW_QUERY_CACHE: '{}' });

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(device.keyOf(STORE_IDS.cache)).toBe(KEY_A);
      expect(device.read(STORE_IDS.cache)).toEqual(READY);
      expect(device.read(STORE_IDS.app)?.[QUEUE_KEY]).toBe(QUEUE);
      expect(device.deletedWhileOpen).toEqual([]);
    });

    it('runs the cache in memory when it will not open, and keeps the durable stores', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.unopenable.add(STORE_IDS.cache);

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(opened.stores.app.getString(QUEUE_KEY)).toBe(QUEUE);
      opened.stores.cache.set('TFTW_QUERY_CACHE', '{"new":true}');
      expect(device.read(STORE_IDS.cache)?.['TFTW_QUERY_CACHE']).toBe('{}');
    });
  });

  describe('secure storage failure', () => {
    it('enters recovery without touching anything while the keystore is down', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.keystoreDown = true;
      const before = snapshot(device);

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'recovery', reason: 'secure-storage-unavailable' });
      expect(opened.diagnostics.cause).toContain('SecureStorageUnavailableError');
      expect(snapshot(device)).toBe(before);
      expect(device.generatedKeys).toEqual([]);
    });

    it('opens normally once the keystore answers again', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.keystoreDown = true;
      await openStorage(device.deps());

      device.keystoreDown = false;
      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(opened.stores.app.getString(QUEUE_KEY)).toBe(QUEUE);
    });

    it('creates no v2 store when the new key does not persist', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);
      device.dropKeystoreWrites = true;

      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'recovery', reason: 'secure-storage-unavailable' });
      for (const id of Object.values(STORE_IDS)) expect(device.files.has(id)).toBe(false);
      expect(legacyLeft(device)).toHaveLength(3);
    });
  });

  describe('background start before the first unlock', () => {
    // The keystore refuses reads until the device has been unlocked once since
    // boot. That must read as "could not tell", never as "no key".
    it('makes no key and keeps the legacy data, then migrates after the unlock', async () => {
      const device = new FakeDevice();
      seedLegacyInstall(device);
      device.keystoreDown = true;
      const before = snapshot(device);

      const locked = await openStorage(device.deps());

      expect(locked.health).toEqual({ status: 'recovery', reason: 'secure-storage-unavailable' });
      expect(device.generatedKeys).toEqual([]);
      expect(snapshot(device)).toBe(before);

      device.keystoreDown = false;
      const unlocked = await openStorage(device.deps());

      expect(unlocked.health).toEqual({ status: 'ready' });
      expectCopied(device);
    });

    it('does not lose a v2 install it cannot unlock yet', async () => {
      const device = new FakeDevice();
      seedV2Install(device, KEY_A);
      device.keystoreDown = true;

      await openStorage(device.deps());
      device.keystoreDown = false;
      const opened = await openStorage(device.deps());

      expect(opened.health).toEqual({ status: 'ready' });
      expect(device.generatedKeys).toEqual([]);
      expect(opened.stores.app.getString(QUEUE_KEY)).toBe(QUEUE);
    });
  });
});

describe('resetStorage', () => {
  it('with no key: deletes every store, and the next open is a fresh install', async () => {
    const device = new FakeDevice();
    seedV2Install(device, KEY_A);
    seedLegacyInstall(device);
    device.keystore = { kind: 'empty' };
    await openStorage(device.deps()); // key-missing: nothing opened

    await resetStorage(device.deps());
    const opened = await openStorage(device.deps());

    expect(opened.health).toEqual({ status: 'ready' });
    expect(device.generatedKeys).toHaveLength(1);
    expect(device.read(STORE_IDS.app)).toEqual(READY);
    expect(legacyLeft(device)).toEqual([]);
    expect(device.deletedWhileOpen).toEqual([]);
  });

  it('with a malformed key: deletes the stores and the entry', async () => {
    const device = new FakeDevice();
    seedV2Install(device, KEY_A);
    device.keystore = { kind: 'value', value: 'not-a-key' };

    await resetStorage(device.deps());
    const opened = await openStorage(device.deps());

    expect(opened.health).toEqual({ status: 'ready' });
    expect(storedKey(device)).toBe(device.generatedKeys[0]);
  });

  it('after a key mismatch in the same process: clears under the current key, deletes nothing', async () => {
    const device = new FakeDevice();
    seedV2Install(device, KEY_A);
    device.keystore = { kind: 'value', value: KEY_B };
    await openStorage(device.deps()); // opens app-v2 under KEY_B, then recovery

    await resetStorage(device.deps());
    const opened = await openStorage(device.deps());

    expect(opened.health).toEqual({ status: 'ready' });
    expect(device.deletedWhileOpen).toEqual([]);
    expect(storedKey(device)).toBe(KEY_B);
    expect(device.generatedKeys).toEqual([]);
    for (const id of Object.values(STORE_IDS)) {
      expect(device.keyOf(id)).toBe(KEY_B);
      expect(device.read(id)).toEqual(READY);
    }

    const next = await nextLaunch(device);
    expect(next.health).toEqual({ status: 'ready' });
  });

  it('after a failed migration: clears the copies and leaves the open legacy files to the next launch', async () => {
    const device = new FakeDevice();
    seedLegacyInstall(device);
    device.legacyKey = 'rotated-key-0000';
    await openStorage(device.deps());

    await resetStorage(device.deps());
    const opened = await openStorage(device.deps());

    expect(opened.health).toEqual({ status: 'ready' });
    expect(device.deletedWhileOpen).toEqual([]);
    expect(device.read(STORE_IDS.app)).toEqual(READY);

    const next = await nextLaunch(device);
    expect(next.health).toEqual({ status: 'ready' });
    expect(legacyLeft(device)).toEqual([]);
    expect(device.read(STORE_IDS.app)).toEqual(READY);
  });

  it('touches nothing when the keystore cannot be reached', async () => {
    const device = new FakeDevice();
    seedV2Install(device, KEY_A);
    device.keystoreDown = true;
    const before = snapshot(device);

    await expect(resetStorage(device.deps())).rejects.toThrow('Secure storage read failed');

    expect(snapshot(device)).toBe(before);
    expect(device.keystore).toEqual({ kind: 'value', value: KEY_A });
  });
});

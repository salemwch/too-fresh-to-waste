/**
 * The store views in storage/mmkv: they follow whatever store is installed,
 * and they never drop the marker that tells the next launch the key fits.
 */

import {
  installTestStorage,
  memoryStores,
  READY_HEALTH,
  recoveryHealth,
} from '@/test-utils/storageFixtures';

import {
  createMemoryStore,
  STORE_MARKER_KEY,
  STORE_MARKER_PENDING,
  STORE_MARKER_READY,
} from '../keyValueStore';
import { cacheStorage, mmkvStorage, reduxStorage, storage } from '../mmkv';

function installMarked(marker: string = STORE_MARKER_READY) {
  const stores = memoryStores();
  for (const store of Object.values(stores)) store.set(STORE_MARKER_KEY, marker);
  return installTestStorage(READY_HEALTH, stores);
}

describe('storage views', () => {
  it('read and write the store installed now, not the one at import time', () => {
    const first = installMarked();
    storage.set('app-language', 'fr');
    const second = installMarked();
    storage.set('app-language', 'ar');

    expect(first.app.getString('app-language')).toBe('fr');
    expect(second.app.getString('app-language')).toBe('ar');
  });

  it.each([
    ['app', () => storage],
    ['cache', () => cacheStorage],
    ['redux', () => reduxStorage],
  ] as const)('keep the %s marker through clearAll', (name, view) => {
    const stores = installMarked();
    view().set('something', 'x');

    view().clearAll();

    expect(stores[name].getAllKeys()).toEqual([STORE_MARKER_KEY]);
  });

  it('keep the marker value it had, pending included', () => {
    const stores = installMarked(STORE_MARKER_PENDING);

    storage.clearAll();

    expect(stores.app.getString(STORE_MARKER_KEY)).toBe(STORE_MARKER_PENDING);
  });

  it('keep the marker through remove', () => {
    const stores = installMarked();

    expect(storage.remove(STORE_MARKER_KEY)).toBe(false);
    mmkvStorage.remove(STORE_MARKER_KEY);

    expect(stores.app.getString(STORE_MARKER_KEY)).toBe(STORE_MARKER_READY);
  });

  it('do not add a marker to a store that had none', () => {
    const bare = createMemoryStore();
    installTestStorage(recoveryHealth('key-missing'), memoryStores({ app: bare }));
    storage.set('k', 'v');

    storage.clearAll();

    expect(bare.getAllKeys()).toEqual([]);
  });
});

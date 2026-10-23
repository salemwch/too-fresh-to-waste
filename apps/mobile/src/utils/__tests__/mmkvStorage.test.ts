/**
 * The redux-persist adapter and the `mmkv` export read by useOncePerOrderFlag:
 * both must use the redux store, where the migration put `persist:root` and
 * the once-per-order flags. Any other store and every user's persisted
 * location and "already reviewed" flags would silently stop being found.
 */

import { installTestStorage, memoryStores, READY_HEALTH } from '@/test-utils/storageFixtures';

import { isMMKVAvailable, mmkv, mmkvStorage } from '../mmkvStorage';

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

describe('redux-persist adapter', () => {
  it('writes and reads persisted state in the redux store only', async () => {
    const stores = installTestStorage(READY_HEALTH, memoryStores());

    await mmkvStorage.setItem('persist:root', '{"location":{}}');

    expect(stores.redux.getString('persist:root')).toBe('{"location":{}}');
    expect(stores.app.getAllKeys()).toEqual([]);
    expect(stores.cache.getAllKeys()).toEqual([]);
    await expect(mmkvStorage.getItem('persist:root')).resolves.toBe('{"location":{}}');
  });

  it('answers null, as redux-persist expects, for a key that is not there', async () => {
    installTestStorage(READY_HEALTH, memoryStores());

    await expect(mmkvStorage.getItem('persist:root')).resolves.toBeNull();
  });

  it('removes from the redux store', async () => {
    const stores = installTestStorage(READY_HEALTH, memoryStores());
    stores.redux.set('persist:root', '{}');

    await mmkvStorage.removeItem('persist:root');

    expect(stores.redux.contains('persist:root')).toBe(false);
  });

  it('gives useOncePerOrderFlag the redux store, where its migrated flags live', () => {
    const stores = installTestStorage(READY_HEALTH, memoryStores());
    stores.redux.set('reviewed_orders', '["order-1"]');

    expect(mmkv.getString('reviewed_orders')).toBe('["order-1"]');
  });

  it('reports durability from the storage health', () => {
    installTestStorage({ status: 'recovery', reason: 'key-missing' });
    expect(isMMKVAvailable()).toBe(false);

    installTestStorage(READY_HEALTH);
    expect(isMMKVAvailable()).toBe(true);
  });
});

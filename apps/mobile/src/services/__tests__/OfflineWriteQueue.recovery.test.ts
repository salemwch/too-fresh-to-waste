/**
 * The offline queue across storage states. Items the user queued are the one
 * thing in local storage that exists nowhere else, so: refused (and said so)
 * while storage is in recovery, never written to memory as if saved, and back
 * and flushed once the encrypted store is open again.
 */

import { createMemoryStore } from '@/storage/keyValueStore';
import {
  installTestStorage,
  memoryStores,
  READY_HEALTH,
  recoveryHealth,
} from '@/test-utils/storageFixtures';

import { offlineWriteQueue } from '../OfflineWriteQueue';

import type { KeyValueStore } from '@/storage/keyValueStore';

jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
// The real logger loads Sentry, whose cleanup interval keeps Jest alive.
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const QUEUE_KEY = '@wfa:offline_write_queue';

const favorite = (offerId: string) =>
  ({
    id: `FAVORITE_TOGGLE:${offerId}`,
    type: 'FAVORITE_TOGGLE',
    payload: { favoriteType: 'offer', offerId },
  }) as const;

function install(status: 'ready' | 'recovery', app: KeyValueStore = createMemoryStore()): void {
  installTestStorage(
    status === 'ready' ? READY_HEALTH : recoveryHealth('key-missing'),
    memoryStores({ app }),
  );
  offlineWriteQueue.setOwner('user-1');
}

afterEach(() => {
  offlineWriteQueue.setOwner(null);
});

describe('OfflineWriteQueue and storage health', () => {
  it('saves an item to the encrypted store and says so', () => {
    const disk = createMemoryStore();
    install('ready', disk);

    expect(offlineWriteQueue.enqueue(favorite('offer-1'))).toBe(true);
    expect(JSON.parse(disk.getString(QUEUE_KEY) ?? '[]')).toEqual([
      expect.objectContaining({ id: 'FAVORITE_TOGGLE:offer-1' }),
    ]);
  });

  it('refuses an item while storage is in recovery and writes nothing', () => {
    const sessionStore = createMemoryStore();
    install('recovery', sessionStore);

    expect(offlineWriteQueue.enqueue(favorite('offer-1'))).toBe(false);
    expect(sessionStore.getAllKeys()).toEqual([]);
  });

  it('leaves the locked queue alone, then flushes it once storage opens again', async () => {
    // Queued before the lock, on the encrypted store.
    const disk = createMemoryStore();
    install('ready', disk);
    offlineWriteQueue.enqueue(favorite('offer-1'));
    offlineWriteQueue.enqueue(favorite('offer-2'));
    const lockedQueue = disk.getString(QUEUE_KEY);

    // Next launch cannot open it: the session runs on memory.
    install('recovery');
    expect(offlineWriteQueue.peek()).toEqual([]);
    offlineWriteQueue.enqueue(favorite('offer-3'));
    await offlineWriteQueue.flush();
    expect(disk.getString(QUEUE_KEY)).toBe(lockedQueue);

    // Unlocked: the same items are there and go out in order.
    install('ready', disk);
    const sent: string[] = [];
    offlineWriteQueue.registerHandler('FAVORITE_TOGGLE', async item => {
      sent.push(item.payload.offerId);
    });
    await offlineWriteQueue.flush();

    expect(sent).toEqual(['offer-1', 'offer-2']);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('reports a write that did not reach the store as not saved', () => {
    const failing: KeyValueStore = {
      ...createMemoryStore(),
      set: () => {
        throw new Error('disk full');
      },
    };
    install('ready', failing);

    expect(offlineWriteQueue.enqueue(favorite('offer-1'))).toBe(false);
  });
});

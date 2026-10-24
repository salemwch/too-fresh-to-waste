/**
 * Queued favourite writes over the server's ids: what the heart shows while a
 * write waits. Driven through the real queue, so the payloads are the ones it
 * stores.
 */

import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { createMemoryStore } from '@/storage/keyValueStore';
import { installTestStorage, memoryStores, READY_HEALTH } from '@/test-utils/storageFixtures';

import {
  favoriteQueueId,
  withFavorite,
  withFavoritesBeingSet,
  withQueuedFavorites,
} from '../queuedFavorites';

jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

function queue(offerId: string, isFavorite?: boolean): void {
  offlineWriteQueue.enqueue({
    id: favoriteQueueId(offerId),
    type: 'FAVORITE_TOGGLE',
    payload: {
      favoriteType: 'offer',
      offerId,
      ...(isFavorite === undefined ? {} : { isFavorite }),
    },
  });
}

const shown = (serverIds: readonly string[]) =>
  withQueuedFavorites(serverIds, offlineWriteQueue.pending('FAVORITE_TOGGLE'));

beforeEach(() => {
  installTestStorage(READY_HEALTH, memoryStores({ app: createMemoryStore() }));
  offlineWriteQueue.setOwner('user-1');
});

afterEach(() => {
  offlineWriteQueue.setOwner(null);
});

describe('withQueuedFavorites', () => {
  it('shows the server ids as they are when nothing waits, the same array', () => {
    const server = ['a', 'b'];
    expect(shown(server)).toBe(server);
  });

  it('hides a favourite whose removal waits', () => {
    queue('a', false);
    expect(shown(['a', 'b'])).toEqual(['b']);
  });

  it('shows a favourite whose addition waits', () => {
    queue('c', true);
    expect(shown(['a'])).toEqual(['a', 'c']);
  });

  it('keeps the latest of two writes to one offer', () => {
    queue('a', false);
    queue('a', true);
    expect(shown(['a'])).toEqual(['a']);
  });

  it('leaves an item from an older build, which says nothing of intent, to the server', () => {
    queue('a');
    expect(shown(['a'])).toEqual(['a']);
    expect(shown([])).toEqual([]);
  });

  it('ignores other queued operations', () => {
    offlineWriteQueue.enqueue({
      id: 'REVIEW_SUBMIT:order-1',
      type: 'REVIEW_SUBMIT',
      payload: { orderId: 'order-1', rating: 5 } as never,
    });
    expect(shown(['a'])).toEqual(['a']);
  });
});

describe('withFavoritesBeingSet', () => {
  it('shows each write still running as the state it sets', () => {
    const beingSet = new Map([
      ['a', false],
      ['c', true],
    ]);
    expect(withFavoritesBeingSet(['a', 'b'], beingSet)).toEqual(['b', 'c']);
  });

  it('returns the same array when nothing is being set', () => {
    const server = ['a'];
    expect(withFavoritesBeingSet(server, new Map())).toBe(server);
  });
});

describe('withFavorite', () => {
  it.each([
    [['a'], 'a', true],
    [[], 'a', false],
  ] as const)('returns the same array when %p already says %p is %p', (ids, id, isFavorite) => {
    expect(withFavorite(ids, id, isFavorite)).toBe(ids);
  });

  it('adds and removes without touching the original', () => {
    const ids = ['a', 'b'];
    expect(withFavorite(ids, 'c', true)).toEqual(['a', 'b', 'c']);
    expect(withFavorite(ids, 'a', false)).toEqual(['b']);
    expect(ids).toEqual(['a', 'b']);
  });
});

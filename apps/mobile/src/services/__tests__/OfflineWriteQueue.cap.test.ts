/**
 * The queue holds at most 100 items, and never drops one to make room.
 *
 * It used to keep the newest 100 and evict the oldest without a word: the
 * user's 101st offline tap silently undid their first. Now a new item past the
 * cap is refused at the moment the user makes it, while they can still see it
 * did not take (the caller says so), and Sentry hears of it once per time the
 * queue fills, not once per tap. Replacing an item already queued never grows
 * the queue, so it is always accepted.
 */

import * as Sentry from '@sentry/react-native';

import { createMemoryStore } from '@/storage/keyValueStore';
import { installTestStorage, memoryStores, READY_HEALTH } from '@/test-utils/storageFixtures';

import { offlineWriteQueue } from '../OfflineWriteQueue';

import type { QueueItem } from '../OfflineWriteQueue';

jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const CAP = 100;
const QUEUE_KEY = '@wfa:offline_write_queue';

const favorite = (offerId: string, isFavorite = true) =>
  ({
    id: `FAVORITE_TOGGLE:${offerId}`,
    type: 'FAVORITE_TOGGLE',
    payload: { favoriteType: 'offer', offerId, isFavorite },
  }) as const;

const captureMessage = jest.mocked(Sentry.captureMessage);
const fullEvents = () =>
  captureMessage.mock.calls.filter(([message]) => String(message).includes('full'));
const ids = () => offlineWriteQueue.peek().map(i => i.id);

/** Queues `count` distinct favourites, offer-0 first; returns what each enqueue said. */
function fill(count: number, from = 0): string[] {
  const results: string[] = [];
  for (let n = from; n < from + count; n += 1) {
    results.push(String(offlineWriteQueue.enqueue(favorite(`offer-${n}`))));
  }
  return results;
}

let disk = createMemoryStore();

beforeEach(() => {
  disk = createMemoryStore();
  installTestStorage(READY_HEALTH, memoryStores({ app: disk }));
  offlineWriteQueue.setOwner('user-1');
});

afterEach(() => {
  offlineWriteQueue.setOwner(null);
});

describe('the 100-item cap', () => {
  it('starts empty and takes the first item', () => {
    expect(ids()).toEqual([]);
    expect(offlineWriteQueue.enqueue(favorite('offer-0'))).toBe('queued');
  });

  it('takes the 100th item and drops none', () => {
    const results = fill(CAP);

    expect(ids()).toHaveLength(CAP);
    expect(ids()[0]).toBe('FAVORITE_TOGGLE:offer-0');
    expect(results.every(r => r === 'queued')).toBe(true);
    expect(fullEvents()).toEqual([]);
  });

  it('refuses the 101st, keeps every item already queued, and says the queue is full', () => {
    fill(CAP);

    const result = offlineWriteQueue.enqueue(favorite('offer-100'));

    // The oldest is still there: nothing the user did was dropped.
    expect(ids()[0]).toBe('FAVORITE_TOGGLE:offer-0');
    expect(ids()).toHaveLength(CAP);
    expect(ids()).not.toContain('FAVORITE_TOGGLE:offer-100');
    expect(result).toBe('full');
    expect(JSON.parse(disk.getString(QUEUE_KEY) ?? '[]')).toHaveLength(CAP);
  });

  it('reports a full queue to Sentry as an event once, not on every refused tap', () => {
    fill(CAP);

    offlineWriteQueue.enqueue(favorite('offer-100'));
    offlineWriteQueue.enqueue(favorite('offer-101'));
    offlineWriteQueue.enqueue(favorite('offer-102'));

    expect(fullEvents()).toEqual([
      [
        expect.any(String),
        expect.objectContaining({
          level: 'warning',
          tags: expect.objectContaining({ offline_queue_type: 'FAVORITE_TOGGLE' }),
        }),
      ],
    ]);
  });

  it('still replaces an item already queued when full', () => {
    fill(CAP);

    const result = offlineWriteQueue.enqueue(favorite('offer-0', false));

    expect(result).toBe('queued');
    expect(ids()).toHaveLength(CAP);
    const replaced = offlineWriteQueue
      .pending('FAVORITE_TOGGLE')
      .find(i => i.id === 'FAVORITE_TOGGLE:offer-0');
    expect(replaced?.payload.isFavorite).toBe(false);
  });

  it('takes new items again once a flush makes room, and reports the next time it fills', async () => {
    fill(CAP);
    offlineWriteQueue.enqueue(favorite('offer-100')); // full, reported
    offlineWriteQueue.registerHandler('FAVORITE_TOGGLE', async (item: QueueItem) => {
      if (item.id !== 'FAVORITE_TOGGLE:offer-0') throw new Error('503');
    });
    await offlineWriteQueue.flush(); // only offer-0 lands

    expect(offlineWriteQueue.enqueue(favorite('offer-100'))).toBe('queued');
    expect(offlineWriteQueue.enqueue(favorite('offer-101'))).toBe('full');
    expect(fullEvents()).toHaveLength(2);
  });
});

describe('the cap is per account', () => {
  // Only the signed-in account's items can be sent. Counting another's meant
  // that one account filling its queue offline and signing out left the next
  // account refused at every tap, for good.
  it("does not refuse an account because another account's queue is full", () => {
    fill(CAP);
    offlineWriteQueue.setOwner('user-2');

    expect(offlineWriteQueue.enqueue(favorite('offer-0'))).toBe('queued');
    expect(offlineWriteQueue.peek()).toHaveLength(CAP + 1);
    // Both accounts' items are kept: user-1's still wait for user-1.
    offlineWriteQueue.setOwner('user-1');
    expect(offlineWriteQueue.pending('FAVORITE_TOGGLE')).toHaveLength(CAP);
  });

  it('refuses the 101st item of the second account, and keeps the first account full', () => {
    fill(CAP);
    offlineWriteQueue.setOwner('user-2');

    const results = fill(CAP, 1000);

    expect(results.every(r => r === 'queued')).toBe(true);
    expect(offlineWriteQueue.enqueue(favorite('offer-2000'))).toBe('full');
    offlineWriteQueue.setOwner('user-1');
    expect(offlineWriteQueue.enqueue(favorite('offer-2001'))).toBe('full');
    expect(offlineWriteQueue.peek()).toHaveLength(2 * CAP);
  });

  it("counts an older build's items (no account) toward whoever is signed in", () => {
    const legacy = Array.from({ length: CAP }, (_, n) => ({
      ...favorite(`old-${n}`),
      enqueuedAt: n + 1,
    }));
    disk.set(QUEUE_KEY, JSON.stringify(legacy));

    expect(offlineWriteQueue.enqueue(favorite('offer-new'))).toBe('full');
  });

  // Every read parses the whole queue, so the store as a whole stays bounded
  // too: three accounts' worth. Past it a new item is refused like a full
  // queue; nothing already queued is dropped.
  it('refuses a new item once the store holds three full queues, whoever is signed in', () => {
    for (const user of ['user-1', 'user-2', 'user-3']) {
      offlineWriteQueue.setOwner(user);
      fill(CAP, Number(user.slice(-1)) * 1000);
    }
    offlineWriteQueue.setOwner('user-4');

    expect(offlineWriteQueue.enqueue(favorite('offer-x'))).toBe('full');
    expect(offlineWriteQueue.peek()).toHaveLength(3 * CAP);
  });
});

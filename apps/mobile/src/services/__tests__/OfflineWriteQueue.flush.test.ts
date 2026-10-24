/**
 * How the queue sends what it holds.
 *
 * A replay removes only the version it sent, so a newer one queued under the
 * same id while it ran (a tap during the replay) is kept and sent too. A flush
 * asked for while one runs makes that one go round again, and its caller's
 * await covers it. Items left after a failure go out when the app comes back to
 * the foreground, not only on the next network change. Only the signed-in
 * account's items are sent or shown; another account's wait.
 */

import { AppState } from 'react-native';

import { createMemoryStore } from '@/storage/keyValueStore';
import { installTestStorage, memoryStores, READY_HEALTH } from '@/test-utils/storageFixtures';

import { offlineWriteQueue } from '../OfflineWriteQueue';

import type { QueueItem } from '../OfflineWriteQueue';
import type { AppStateStatus } from 'react-native';

jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
// The real logger loads Sentry, whose cleanup interval keeps Jest alive.
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const favorite = (offerId: string, isFavorite: boolean) =>
  ({
    id: `FAVORITE_TOGGLE:${offerId}`,
    type: 'FAVORITE_TOGGLE',
    payload: { favoriteType: 'offer', offerId, isFavorite },
  }) as const;

type Sent = QueueItem<'FAVORITE_TOGGLE'>;

/** A handler that records each item and, when held, waits to be released. */
function recordingHandler() {
  const sent: Sent[] = [];
  let hold: Promise<void> | null = null;
  let release: () => void = () => undefined;
  const failing = new Set<string>();

  offlineWriteQueue.registerHandler('FAVORITE_TOGGLE', async item => {
    sent.push(item);
    if (hold) {
      const waiting = hold;
      hold = null;
      await waiting;
    }
    if (failing.has(item.payload.offerId)) throw new Error('503');
  });

  return {
    sent,
    holdNext: () => {
      hold = new Promise<void>(resolve => {
        release = resolve;
      });
    },
    release: () => release(),
    fail: (offerId: string) => failing.add(offerId),
  };
}

const intents = () => offlineWriteQueue.peek().map(i => (i.payload as Sent['payload']).isFavorite);

/** Lets a flush started by a listener run to the end. */
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

const QUEUE_KEY = '@wfa:offline_write_queue';
let disk = createMemoryStore();

beforeEach(() => {
  disk = createMemoryStore();
  installTestStorage(READY_HEALTH, memoryStores({ app: disk }));
  offlineWriteQueue.setOwner('user-1');
});

afterEach(() => {
  offlineWriteQueue.setOwner(null);
  jest.restoreAllMocks();
});

describe('a replay and a newer version of the same item', () => {
  it('keeps the newer version queued when the older one lands', async () => {
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('a', false));

    handler.holdNext();
    const flushing = offlineWriteQueue.flush();
    await Promise.resolve();
    expect(handler.sent).toHaveLength(1);

    offlineWriteQueue.enqueue(favorite('a', true)); // a tap while it was in flight
    handler.release();
    await flushing;

    expect(intents()).toEqual([true]);
  });

  it('sends the newer version in the same flush when one is asked for meanwhile', async () => {
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('a', false));

    handler.holdNext();
    const flushing = offlineWriteQueue.flush();
    await Promise.resolve();
    offlineWriteQueue.enqueue(favorite('a', true));
    const asked = offlineWriteQueue.flush();
    handler.release();
    await asked;

    expect(handler.sent.map(i => i.payload.isFavorite)).toEqual([false, true]);
    expect(offlineWriteQueue.peek()).toEqual([]);
    await flushing;
  });

  it('gives a caller during a flush the running flush, not an early return', async () => {
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('a', false));

    handler.holdNext();
    const first = offlineWriteQueue.flush();
    const second = offlineWriteQueue.flush();
    expect(second).toBe(first);

    let settled = false;
    void second.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    handler.release();
    await second;
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('removes a delivered item and keeps a failed one, in order', async () => {
    const handler = recordingHandler();
    handler.fail('b');
    offlineWriteQueue.enqueue(favorite('a', true));
    offlineWriteQueue.enqueue(favorite('b', true));
    offlineWriteQueue.enqueue(favorite('c', false));

    await offlineWriteQueue.flush();

    expect(handler.sent.map(i => i.payload.offerId)).toEqual(['a', 'b', 'c']);
    expect(offlineWriteQueue.peek().map(i => i.id)).toEqual(['FAVORITE_TOGGLE:b']);
  });

  it('sends the version queued when its turn comes, not the one there when the flush began', async () => {
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('a', true));
    offlineWriteQueue.enqueue(favorite('b', true));

    handler.holdNext(); // a is in flight
    const flushing = offlineWriteQueue.flush();
    await Promise.resolve();
    offlineWriteQueue.enqueue(favorite('b', false)); // a tap on b meanwhile
    handler.release();
    await flushing;

    expect(handler.sent.map(i => [i.payload.offerId, i.payload.isFavorite])).toEqual([
      ['a', true],
      ['b', false],
    ]);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('keeps an item it has no handler for yet, and sends the rest', async () => {
    // A flush in the first moments after launch, before registration. No
    // REVIEW_SUBMIT handler is registered in this file.
    const handler = recordingHandler();
    offlineWriteQueue.enqueue({
      id: 'REVIEW_SUBMIT:order-1',
      type: 'REVIEW_SUBMIT',
      payload: { orderId: 'order-1', rating: 5 } as never,
    });
    offlineWriteQueue.enqueue(favorite('a', true));

    await offlineWriteQueue.flush();

    expect(handler.sent).toHaveLength(1);
    expect(offlineWriteQueue.peek().map(i => i.id)).toEqual(['REVIEW_SUBMIT:order-1']);
  });

  it('stamps two items queued in the same millisecond apart', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_000);

    offlineWriteQueue.enqueue(favorite('a', true));
    offlineWriteQueue.enqueue(favorite('a', false));
    offlineWriteQueue.enqueue(favorite('b', true));

    const stamps = offlineWriteQueue.peek().map(i => i.enqueuedAt);
    expect(stamps).toEqual([1_001, 1_002]);
  });
});

describe('flushing on the way back to the foreground', () => {
  function listen(): (state: AppStateStatus) => void {
    let onChange: ((state: AppStateStatus) => void) | undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type, listener) => {
      if (type === 'change') onChange = listener as (state: AppStateStatus) => void;
      return { remove: jest.fn() };
    });
    offlineWriteQueue.startListening();
    if (!onChange) throw new Error('the queue did not listen to the app state');
    return onChange;
  }

  afterEach(() => {
    offlineWriteQueue.stopListening();
  });

  it('sends what is waiting when the app becomes active', async () => {
    const onChange = listen();
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('a', true));

    onChange('active');
    await settle();

    expect(handler.sent).toHaveLength(1);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it.each<AppStateStatus>(['background', 'inactive'])('sends nothing on %s', state => {
    const onChange = listen();
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('a', true));

    onChange(state);

    expect(handler.sent).toHaveLength(0);
    expect(offlineWriteQueue.peek()).toHaveLength(1);
  });

  it('stops listening when asked', () => {
    const remove = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove });
    offlineWriteQueue.startListening();

    offlineWriteQueue.stopListening();

    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe('whose items the queue sends', () => {
  it("sends only the signed-in account's items, and keeps another's", async () => {
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('a', true));
    offlineWriteQueue.setOwner('user-2');
    offlineWriteQueue.enqueue(favorite('b', true));

    await offlineWriteQueue.flush();

    expect(handler.sent.map(i => i.payload.offerId)).toEqual(['b']);
    expect(offlineWriteQueue.peek().map(i => [i.id, i.ownerId])).toEqual([
      ['FAVORITE_TOGGLE:a', 'user-1'],
    ]);
  });

  it('keeps the same offer queued by two accounts apart', () => {
    offlineWriteQueue.enqueue(favorite('a', true));
    offlineWriteQueue.setOwner('user-2');
    offlineWriteQueue.enqueue(favorite('a', false));

    expect(offlineWriteQueue.peek()).toHaveLength(2);
    expect(offlineWriteQueue.pending('FAVORITE_TOGGLE').map(i => i.payload.isFavorite)).toEqual([
      false,
    ]);
    expect(offlineWriteQueue.isQueued('FAVORITE_TOGGLE:a')).toBe(true);
    offlineWriteQueue.setOwner('user-3');
    expect(offlineWriteQueue.isQueued('FAVORITE_TOGGLE:a')).toBe(false);
    expect(offlineWriteQueue.hasPending()).toBe(false);
  });

  it('gives an item an older build queued, with no owner, to whoever is signed in', () => {
    disk.set(
      QUEUE_KEY,
      JSON.stringify([
        {
          id: 'FAVORITE_TOGGLE:a',
          type: 'FAVORITE_TOGGLE',
          payload: { favoriteType: 'offer', offerId: 'a' },
          enqueuedAt: 5,
        },
      ]),
    );
    expect(offlineWriteQueue.isQueued('FAVORITE_TOGGLE:a')).toBe(true);

    offlineWriteQueue.enqueue(favorite('a', true)); // replaces it, not beside it

    expect(offlineWriteQueue.peek().map(i => [i.ownerId, i.payload])).toEqual([
      ['user-1', { favoriteType: 'offer', offerId: 'a', isFavorite: true }],
    ]);
  });

  it("removes only the sent account's version when two accounts' items share an id and a stamp", async () => {
    // Possible after a merge from storage recovery: a held item is stamped
    // from the clock alone, beside another account's item read from disk.
    const item = (ownerId: string) => ({
      id: 'FAVORITE_TOGGLE:a',
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: 'a', isFavorite: true },
      ownerId,
      enqueuedAt: 5,
    });
    disk.set(QUEUE_KEY, JSON.stringify([item('user-2'), item('user-1')]));
    const handler = recordingHandler();

    await offlineWriteQueue.flush();

    expect(handler.sent.map(i => i.ownerId)).toEqual(['user-1']);
    expect(offlineWriteQueue.peek().map(i => i.ownerId)).toEqual(['user-2']);
  });

  it('signed out, refuses new items and sends or shows none', async () => {
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('a', true));
    offlineWriteQueue.setOwner(null);

    expect(offlineWriteQueue.enqueue(favorite('b', true))).toBe('not-saved');
    expect(offlineWriteQueue.pending('FAVORITE_TOGGLE')).toEqual([]);
    expect(offlineWriteQueue.hasPending()).toBe(false);
    await offlineWriteQueue.flush();

    expect(handler.sent).toEqual([]);
    expect(offlineWriteQueue.peek().map(i => i.id)).toEqual(['FAVORITE_TOGGLE:a']);
  });

  it('sends what an account left waiting when it signs in again', async () => {
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('a', true));
    offlineWriteQueue.setOwner(null);

    offlineWriteQueue.setOwner('user-1');
    await settle();

    expect(handler.sent.map(i => i.payload.offerId)).toEqual(['a']);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });
});

describe('entries a flush cannot use (a corrupt or hand-edited store)', () => {
  const good = {
    id: 'FAVORITE_TOGGLE:good',
    type: 'FAVORITE_TOGGLE',
    payload: { favoriteType: 'offer', offerId: 'good', isFavorite: true },
    ownerId: 'user-1',
    enqueuedAt: 10,
  };
  const { payload: _payload, ...noPayload } = good;
  const { enqueuedAt: _enqueuedAt, ...noStamp } = good;

  // Each one used to be read as an item: a missing payload threw a TypeError
  // in the handler, which has no HTTP status and so was kept for ever (and
  // counted toward the cap); a missing stamp made every later stamp NaN; an
  // owner that is not a string matched no account and waited for ever.
  it.each<[string, unknown]>([
    ['no payload', { ...noPayload, id: 'FAVORITE_TOGGLE:x' }],
    ['a null payload', { ...good, id: 'FAVORITE_TOGGLE:x', payload: null }],
    ['a payload that is a string', { ...good, id: 'FAVORITE_TOGGLE:x', payload: 'x' }],
    ['a payload that is a list', { ...good, id: 'FAVORITE_TOGGLE:x', payload: [] }],
    ['no stamp', { ...noStamp, id: 'FAVORITE_TOGGLE:x' }],
    ['a stamp JSON wrote for NaN (null)', { ...good, id: 'FAVORITE_TOGGLE:x', enqueuedAt: null }],
    ['a stamp that is a string', { ...good, id: 'FAVORITE_TOGGLE:x', enqueuedAt: '10' }],
    ['an owner that is null', { ...good, id: 'FAVORITE_TOGGLE:x', ownerId: null }],
    ['an owner that is a number', { ...good, id: 'FAVORITE_TOGGLE:x', ownerId: 1 }],
    ['no id', { ...good, id: undefined }],
    ['no type', { ...good, id: 'FAVORITE_TOGGLE:x', type: undefined }],
    ['not an object', 'FAVORITE_TOGGLE:x'],
  ])('skips an entry with %s, and sends the good one', async (_case, bad) => {
    disk.set(QUEUE_KEY, JSON.stringify([bad, good]));
    const handler = recordingHandler();

    expect(offlineWriteQueue.peek().map(i => i.id)).toEqual(['FAVORITE_TOGGLE:good']);
    await offlineWriteQueue.flush();

    expect(handler.sent.map(i => i.id)).toEqual(['FAVORITE_TOGGLE:good']);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('stamps a new item from a clock, not from an entry with no stamp', () => {
    disk.set(QUEUE_KEY, JSON.stringify([{ ...noStamp, id: 'FAVORITE_TOGGLE:x' }]));

    offlineWriteQueue.enqueue(favorite('a', true));

    const stamps = offlineWriteQueue.peek().map(i => i.enqueuedAt);
    expect(stamps).toHaveLength(1);
    expect(Number.isFinite(stamps[0])).toBe(true);
  });

  it('does not count skipped entries toward the cap', () => {
    const broken = Array.from({ length: 100 }, (_, n) => ({
      ...noPayload,
      id: `FAVORITE_TOGGLE:broken-${n}`,
    }));
    disk.set(QUEUE_KEY, JSON.stringify(broken));

    expect(offlineWriteQueue.enqueue(favorite('a', true))).toBe('queued');
  });
});

/**
 * How the queue sends what it holds.
 *
 * A replay removes only the version it sent, so a newer one queued under the
 * same id while it ran (a tap during the replay) is kept and sent too. A flush
 * asked for while one runs makes that one go round again, and its caller's
 * await covers it. Items left after a failure go out when the app comes back to
 * the foreground, not only on the next network change.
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

beforeEach(() => {
  installTestStorage(READY_HEALTH, memoryStores({ app: createMemoryStore() }));
});

afterEach(() => {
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
    await offlineWriteQueue.flush();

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

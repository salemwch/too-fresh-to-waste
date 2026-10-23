/**
 * The offline queue across storage states.
 *
 * Items the user queued are the one thing in local storage that exists
 * nowhere else. While storage is in recovery the encrypted queue on disk
 * cannot be read, and is never touched. Items queued meanwhile are held in
 * memory (the recovery banner says changes are not kept after the app closes)
 * and never written to the session's in-memory store or to plaintext.
 *
 * When storage opens again the two are merged: everything on disk and
 * everything held is kept, except that for one item (id and account) the
 * version from the locked session wins, whether it is still waiting or already
 * went out, since it is newer than anything the locked queue holds. So an
 * older queued intent never replays over a tap made while storage was locked.
 *
 * Until 2026-10-23 the queue refused items during recovery, so an online tap
 * went straight to the server and the older intent on disk undid it on unlock.
 */

import * as Sentry from '@sentry/react-native';
import { AppState } from 'react-native';

import { createMemoryStore } from '@/storage/keyValueStore';
import { updateStorageHealth } from '@/storage/storageRuntime';
import {
  installTestStorage,
  memoryStores,
  READY_HEALTH,
  recoveryHealth,
} from '@/test-utils/storageFixtures';

import { offlineWriteQueue } from '../OfflineWriteQueue';

import type { QueueItem } from '../OfflineWriteQueue';
import type { KeyValueStore } from '@/storage/keyValueStore';

jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
// The real logger loads Sentry, whose cleanup interval keeps Jest alive.
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const QUEUE_KEY = '@wfa:offline_write_queue';

const favorite = (offerId: string, isFavorite = true) =>
  ({
    id: `FAVORITE_TOGGLE:${offerId}`,
    type: 'FAVORITE_TOGGLE',
    payload: { favoriteType: 'offer', offerId, isFavorite },
  }) as const;

type Sent = QueueItem<'FAVORITE_TOGGLE'>;

function install(status: 'ready' | 'recovery', app: KeyValueStore = createMemoryStore()): void {
  installTestStorage(
    status === 'ready' ? READY_HEALTH : recoveryHealth('key-missing'),
    memoryStores({ app }),
  );
}

/** What the queue holds, as `offerId:isFavorite@owner`. */
const contents = (items: readonly QueueItem[] = offlineWriteQueue.peek()): string[] =>
  items.map(i => {
    const payload = i.payload as Sent['payload'];
    return `${payload.offerId}:${String(payload.isFavorite)}@${i.ownerId ?? 'none'}`;
  });

const onDisk = (disk: KeyValueStore): string[] =>
  contents(JSON.parse(disk.getString(QUEUE_KEY) ?? '[]') as QueueItem[]);

/** A handler recording what it sends; `failing` offers throw a 503-like error. */
function recordingHandler(failing: readonly string[] = []) {
  const sent: string[] = [];
  let hold: Promise<void> | null = null;
  let release: () => void = () => undefined;
  offlineWriteQueue.registerHandler('FAVORITE_TOGGLE', async item => {
    sent.push(`${item.payload.offerId}:${String(item.payload.isFavorite)}`);
    if (hold) {
      const waiting = hold;
      hold = null;
      await waiting;
    }
    if (failing.includes(item.payload.offerId)) throw new Error('503');
  });
  return {
    sent,
    holdNext: () => {
      hold = new Promise<void>(resolve => {
        release = resolve;
      });
    },
    release: () => release(),
  };
}

/** Lets a flush started by a listener run to the end. */
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

/** Queued before the lock, on the encrypted store, by `owner`. */
function queuedBeforeTheLock(
  items: readonly ReturnType<typeof favorite>[],
  owner = 'user-1',
): KeyValueStore {
  const disk = createMemoryStore();
  install('ready', disk);
  offlineWriteQueue.setOwner(owner);
  for (const item of items) offlineWriteQueue.enqueue(item);
  offlineWriteQueue.setOwner(null);
  return disk;
}

/** The next launch cannot open the store: the session runs on memory. */
function lockedSession(owner = 'user-1'): KeyValueStore {
  const session = createMemoryStore();
  install('recovery', session);
  offlineWriteQueue.setOwner(owner);
  return session;
}

afterEach(() => {
  offlineWriteQueue.stopListening();
  offlineWriteQueue.setOwner(null);
  // Leaves no item held in memory for the next test: the first read on ready
  // storage merges what is held into it.
  install('ready');
  offlineWriteQueue.peek();
  jest.restoreAllMocks();
});

describe('OfflineWriteQueue on healthy storage', () => {
  it('saves an item to the encrypted store and says so', () => {
    const disk = createMemoryStore();
    install('ready', disk);
    offlineWriteQueue.setOwner('user-1');

    expect(offlineWriteQueue.enqueue(favorite('offer-1'))).toBe('queued');
    expect(onDisk(disk)).toEqual(['offer-1:true@user-1']);
  });

  it('reports a write that did not reach the store as not saved', () => {
    const failing: KeyValueStore = {
      ...createMemoryStore(),
      set: () => {
        throw new Error('disk full');
      },
    };
    install('ready', failing);
    offlineWriteQueue.setOwner('user-1');

    expect(offlineWriteQueue.enqueue(favorite('offer-1'))).toBe('not-saved');
  });

  it.each([
    ['an object', '{"id":"x"}'],
    ['a number', '42'],
    ['null', 'null'],
    ['broken JSON', '[{"id":'],
  ])('reads a stored queue that is %s as empty, without throwing', (_case, raw) => {
    const disk = createMemoryStore();
    disk.set(QUEUE_KEY, raw);
    install('ready', disk);
    offlineWriteQueue.setOwner('user-1');

    expect(offlineWriteQueue.hasPending()).toBe(false);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('skips entries that are not items in a stored list, and keeps the rest', () => {
    const disk = createMemoryStore();
    const item = {
      id: 'FAVORITE_TOGGLE:offer-1',
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: 'offer-1', isFavorite: true },
      ownerId: 'user-1',
      enqueuedAt: 5,
    };
    disk.set(QUEUE_KEY, JSON.stringify([null, 7, { id: 3 }, item]));
    install('ready', disk);
    offlineWriteQueue.setOwner('user-1');

    expect(offlineWriteQueue.hasPending()).toBe(true);
    expect(contents()).toEqual(['offer-1:true@user-1']);
  });
});

describe('OfflineWriteQueue while storage is in recovery', () => {
  it('holds an item in memory, never in the session store, and leaves the disk alone', () => {
    const disk = queuedBeforeTheLock([favorite('offer-1', false)]);
    const lockedQueue = disk.getString(QUEUE_KEY);
    const session = lockedSession();

    expect(offlineWriteQueue.peek()).toEqual([]); // the locked queue cannot be read
    expect(offlineWriteQueue.enqueue(favorite('offer-2'))).toBe('queued');

    expect(contents()).toEqual(['offer-2:true@user-1']);
    expect(offlineWriteQueue.isQueued('FAVORITE_TOGGLE:offer-2')).toBe(true);
    expect(session.getAllKeys()).toEqual([]);
    expect(disk.getString(QUEUE_KEY)).toBe(lockedQueue);
  });

  it('routes every write to an item through the queue, as one may be waiting on disk', () => {
    lockedSession();

    expect(offlineWriteQueue.isQueued('FAVORITE_TOGGLE:offer-1')).toBe(false);
    expect(offlineWriteQueue.mustQueue('FAVORITE_TOGGLE:offer-1')).toBe(true);

    install('ready');
    expect(offlineWriteQueue.mustQueue('FAVORITE_TOGGLE:offer-1')).toBe(false);
  });

  it('caps what it holds at 100 items too', () => {
    lockedSession();
    for (let n = 0; n < 100; n += 1) offlineWriteQueue.enqueue(favorite(`offer-${n}`));

    expect(offlineWriteQueue.enqueue(favorite('offer-100'))).toBe('full');
    expect(offlineWriteQueue.peek()).toHaveLength(100);
  });

  it('keeps what it holds when a retry leaves storage locked', () => {
    lockedSession();
    offlineWriteQueue.enqueue(favorite('offer-1'));

    updateStorageHealth(recoveryHealth('secure-storage-unavailable'), {
      migrated: false,
      legacyPending: false,
    });

    expect(contents()).toEqual(['offer-1:true@user-1']);
  });
});

describe('OfflineWriteQueue when storage opens again', () => {
  it('keeps both sides, with the locked session’s version of an item winning', async () => {
    const disk = queuedBeforeTheLock([favorite('offer-1', false), favorite('offer-2', true)]);
    lockedSession();
    offlineWriteQueue.enqueue(favorite('offer-1', true)); // the newer tap
    offlineWriteQueue.enqueue(favorite('offer-3', true));

    install('ready', disk);

    const merged = ['offer-2:true@user-1', 'offer-1:true@user-1', 'offer-3:true@user-1'];
    expect(contents()).toEqual(merged);
    expect(onDisk(disk)).toEqual(merged); // written at once, not left in memory

    const handler = recordingHandler();
    await offlineWriteQueue.flush();
    expect(handler.sent).toEqual(['offer-2:true', 'offer-1:true', 'offer-3:true']);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('never replays the older intent over a version that already went out while locked', async () => {
    const disk = queuedBeforeTheLock([favorite('offer-1', false), favorite('offer-2', true)]);
    lockedSession();
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('offer-1', true)); // online tap while locked
    await offlineWriteQueue.flush(); // delivered, so no longer held

    install('ready', disk);
    await offlineWriteQueue.flush();

    expect(handler.sent).toEqual(['offer-1:true', 'offer-2:true']);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it("keeps another account's item under the same id", () => {
    const disk = queuedBeforeTheLock([favorite('offer-1', false)], 'user-2');
    lockedSession('user-1');
    offlineWriteQueue.enqueue(favorite('offer-1', true));

    install('ready', disk);

    expect(contents()).toEqual(['offer-1:false@user-2', 'offer-1:true@user-1']);
  });

  it('replaces an older build’s item (no account) under the same id, as an enqueue does', () => {
    const disk = createMemoryStore();
    disk.set(
      QUEUE_KEY,
      JSON.stringify([
        {
          id: 'FAVORITE_TOGGLE:offer-1',
          type: 'FAVORITE_TOGGLE',
          payload: { favoriteType: 'offer', offerId: 'offer-1' },
          enqueuedAt: 5,
        },
      ]),
    );
    lockedSession();
    offlineWriteQueue.enqueue(favorite('offer-1', true));

    install('ready', disk);

    expect(contents()).toEqual(['offer-1:true@user-1']);
  });

  it('keeps everything held when storage was reset (nothing left on disk)', () => {
    lockedSession();
    offlineWriteQueue.enqueue(favorite('offer-1'));
    offlineWriteQueue.enqueue(favorite('offer-2'));

    const fresh = createMemoryStore();
    install('ready', fresh);

    // On disk at unlock, before anything reads the queue or sends.
    expect(onDisk(fresh)).toEqual(['offer-1:true@user-1', 'offer-2:true@user-1']);
  });

  it('keeps a merge it could not write, and writes it on the next try', () => {
    const disk = queuedBeforeTheLock([favorite('offer-1', false)]);
    lockedSession();
    offlineWriteQueue.enqueue(favorite('offer-2'));

    let failNextWrite = true;
    const flaky: KeyValueStore = {
      ...disk,
      set: (key, value) => {
        if (failNextWrite) {
          failNextWrite = false;
          throw new Error('disk full');
        }
        disk.set(key, value);
      },
    };
    install('ready', flaky); // the merge's write at unlock fails

    expect(onDisk(disk)).toEqual(['offer-1:false@user-1']);
    // Still held, so nothing is lost; the next read writes it.
    expect(contents()).toEqual(['offer-1:false@user-1', 'offer-2:true@user-1']);
    expect(onDisk(disk)).toEqual(['offer-1:false@user-1', 'offer-2:true@user-1']);
  });

  it('can hold more than 100 items after a merge, dropping none, then refuses new ones', () => {
    const before = Array.from({ length: 100 }, (_, n) => favorite(`offer-${n}`));
    const disk = queuedBeforeTheLock(before);
    lockedSession();
    offlineWriteQueue.enqueue(favorite('offer-held'));

    install('ready', disk);

    expect(offlineWriteQueue.peek()).toHaveLength(101);
    expect(offlineWriteQueue.enqueue(favorite('offer-new'))).toBe('full');
    expect(offlineWriteQueue.enqueue(favorite('offer-0', false))).toBe('queued');
  });

  /** A held item whose replay failed while locked, and the disk it goes to. */
  async function heldAfterAFailedReplay(): Promise<KeyValueStore> {
    jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
    const disk = queuedBeforeTheLock([favorite('offer-1', false)]);
    lockedSession();
    offlineWriteQueue.startListening();
    const failing = recordingHandler(['offer-held']); // still failing while locked
    offlineWriteQueue.enqueue(favorite('offer-held'));
    await offlineWriteQueue.flush();
    expect(failing.sent).toEqual(['offer-held:true']);
    return disk;
  }

  it('sends on its own when storage opens again', async () => {
    const disk = await heldAfterAFailedReplay();
    const accepting = recordingHandler();

    install('ready', disk);
    await settle();

    expect(accepting.sent).toEqual(['offer-1:false', 'offer-held:true']);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('sends each item once when the banner flushes on unlock as well', async () => {
    const disk = await heldAfterAFailedReplay();
    const accepting = recordingHandler();

    install('ready', disk);
    void offlineWriteQueue.flush(); // the banner's own flush on unlock
    await settle();
    await settle();

    expect(accepting.sent).toEqual(['offer-1:false', 'offer-held:true']);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('sends a held item once when storage opens during its replay', async () => {
    const disk = queuedBeforeTheLock([]);
    lockedSession();
    const handler = recordingHandler();
    offlineWriteQueue.enqueue(favorite('offer-1'));

    handler.holdNext();
    const flushing = offlineWriteQueue.flush();
    await Promise.resolve();
    install('ready', disk);
    handler.release();
    await flushing;
    await offlineWriteQueue.flush();

    expect(handler.sent).toEqual(['offer-1:true']);
    expect(offlineWriteQueue.peek()).toEqual([]);
    expect(onDisk(disk)).toEqual([]);
  });

  it('sends nothing to Sentry for a merge', () => {
    const disk = queuedBeforeTheLock([favorite('offer-1', false)]);
    lockedSession();
    offlineWriteQueue.enqueue(favorite('offer-1', true));

    install('ready', disk);
    offlineWriteQueue.peek();

    expect(jest.mocked(Sentry.captureMessage)).not.toHaveBeenCalled();
  });
});

/**
 * OfflineWriteQueue
 *
 * Persists mutating API calls to MMKV when the device is offline, or while an
 * earlier write to the same subject still waits, and replays them in FIFO order
 * once connectivity returns.
 *
 * Adding an operation
 * -------------------
 * Add one entry to `QueueOperations` and register a handler. That map is the
 * single source of truth: `enqueue` and `registerHandler` both derive their
 * types from it, so a payload that does not match its operation is a compile
 * error rather than a runtime surprise during a flush.
 *
 * What belongs here
 * -----------------
 * Only writes that are still correct when they land minutes later. Favouriting
 * and reviewing are — nobody else's state depends on when they arrive.
 *
 * Order creation deliberately is NOT queued: bags are finite and expire the
 * same day, so replaying a stale order would sell stock that is already gone or
 * past its pickup window. Offline checkout must fail loudly at the time, not
 * succeed quietly and surprise the user later.
 *
 * Design decisions:
 *   - MMKV-backed: survives app kills (unlike an in-memory mutation pause)
 *   - While storage is in recovery (storage/bootstrap) the encrypted queue on
 *     disk cannot be read and is never touched. Items queued meanwhile are
 *     held in memory (the recovery banner says changes are not kept after the
 *     app closes): never in plaintext, and never in the session's in-memory
 *     store, which a reopen replaces. Every write to an item goes through the
 *     queue then (`mustQueue`), since one may be waiting on disk. When storage
 *     opens again the two are merged and written at once. All of both is
 *     kept, except that for one item (id and account) the locked session's
 *     version, waiting or already sent, replaces the one on disk: it is newer
 *     than anything the locked queue holds, so an older intent never replays
 *     over a tap made while storage was locked.
 *   - Ids are stable per (type + subject) so repeated edits collapse to the
 *     latest intent rather than replaying every intermediate step. That is
 *     only right when an item carries the intent itself (the state wanted),
 *     never a step relative to the server (a toggle): two toggles collapsed
 *     into one invert the result.
 *   - A flush sends the version queued when the item's turn comes, not the one
 *     there when the flush began, and removes only the version it sent
 *     (`enqueuedAt`): a tap during the flush is sent once, never overtaken.
 *   - Every item belongs to the account that queued it (`ownerId`). Only the
 *     signed-in account's items are sent, shown or replaced; another account's
 *     wait for it to sign in again. Signed out, nothing is sent: a write sent
 *     with no session ends in "session expired" for someone who signed out.
 *   - An item with no handler yet (a flush before registration) is kept.
 *   - A failed replay is classified (offlineReplayOutcome): kept for the next
 *     flush (no reply, a 5xx, 408, 429, 401), removed as delivered (a code
 *     saying it is already in), or removed as refused (any other 4xx). A
 *     refused item is reported to Sentry as an event, and the refusal listener
 *     tells the user once per flush, however many were refused.
 *   - Max 100 items. A new item past that is refused, never made room for by
 *     dropping an older one: the caller tells the user at the tap, while they
 *     can still see it did not take, and Sentry hears once each time the queue
 *     fills. Replacing a queued item never grows the queue and is always
 *     accepted. A merge after recovery may leave more than 100, since both
 *     sides are kept; new items then wait until it drains.
 *   - Flushes when the network comes back, when the app returns to the
 *     foreground, when an account signs in and when storage opens again, so
 *     an item whose replay failed while online is not left waiting for the
 *     next network change
 *   - NetInfo listener is independent of offlineManager to avoid circular deps
 */

import { addEventListener as addNetInfoEventListener } from '@react-native-community/netinfo';
import * as Sentry from '@sentry/react-native';
import { AppState } from 'react-native';

import { storage } from '@/storage/mmkv';
import { isStorageDurable, subscribeStorage } from '@/storage/storageRuntime';
import { apiErrorCodeOf, httpStatusOf } from '@/utils/errorChain';
import { Logger } from '@/utils/logger';

import { replayOutcome } from './offlineReplayOutcome';

import type { CreateReviewRequest } from '@foodwaste/shared';

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Every queueable operation and the payload it carries.
 *
 * One entry per operation — this is the only place that needs editing to add a
 * new one.
 */
interface QueueOperations {
  /**
   * Add or remove a favorite. Collapses by offer: last intent wins.
   *
   * The name is kept for items already on devices; the replay sets the state
   * in `isFavorite`, it does not toggle (offlineHandlers).
   */
  FAVORITE_TOGGLE: {
    favoriteType: string; // FavoriteType enum value (string)
    offerId: string;
    offerName?: string;
    offerImage?: string;
    /**
     * The state the user left the heart in. Absent on items queued by builds
     * before it was recorded (commits before 3f77325a), which are replayed as
     * the single toggle those builds meant.
     */
    isFavorite?: boolean;
  };

  /**
   * Submit an order review. Collapses by order, so re-submitting replaces the
   * earlier draft rather than posting twice.
   *
   * Carries the request DTO itself instead of re-describing its fields — the
   * shape then cannot drift from what the endpoint accepts.
   */
  REVIEW_SUBMIT: CreateReviewRequest;
}

type QueueItemType = keyof QueueOperations;

export interface QueueItem<T extends QueueItemType = QueueItemType> {
  /** Stable id in the form `TYPE:subjectId`, so duplicates collapse. */
  id: string;
  /**
   * The account that queued it (`auth.user.userId`). Absent on items queued by
   * builds before it was recorded: those belong to whoever signs in, as they
   * did then.
   */
  ownerId?: string;
  type: T;
  payload: QueueOperations[T];
  /**
   * When it was queued, in ms. Each enqueue stamps past every item already
   * queued, so two versions of one item never share a stamp and it names the
   * version a replay sent. Items from older builds were stamped with the clock
   * alone; their ids are unique per owner, so the pair still names one item.
   */
  enqueuedAt: number;
}

/**
 * What `enqueue` did with an item. The caller tells the user unless `queued`.
 *   queued     kept: on disk, or held in memory while storage is in recovery
 *   full       refused: 100 items already wait, and none is dropped for it
 *   not-saved  refused: no account is signed in, or the write to disk failed
 */
export type EnqueueResult = 'queued' | 'full' | 'not-saved';

interface HandlerOptions {
  /**
   * Backend codes of a refusal that means this operation's write is already
   * in (its first reply was lost): the item is removed as delivered.
   */
  alreadyDone?: readonly string[];
}

interface Registration {
  run: (item: QueueItem) => Promise<void>;
  alreadyDone: readonly string[];
}

/** One item as far as replacing it goes: its id and its account. */
type ItemKey = Pick<QueueItem, 'id' | 'ownerId'>;

// ─── Constants ────────────────────────────────────────────────────────────────

const QUEUE_KEY = '@wfa:offline_write_queue';
const MAX_ITEMS = 100;
const NO_CODES: readonly string[] = [];

/**
 * True when `newer` is a later version of the item `older`: the same id and
 * account. An item from an older build, with no account, belongs to whoever is
 * signed in (as in `owned`), so any account's version replaces it, exactly as
 * an enqueue by that account would.
 */
const supersedes = (newer: ItemKey, older: QueueItem): boolean =>
  newer.id === older.id && (older.ownerId === undefined || older.ownerId === newer.ownerId);

/** The same version of one item: id, stamp and account. */
const sameVersion = (a: QueueItem, b: QueueItem): boolean =>
  a.id === b.id && a.enqueuedAt === b.enqueuedAt && a.ownerId === b.ownerId;

/** An entry a flush can work with; anything else in a corrupt write is skipped. */
const isQueueItem = (value: unknown): value is QueueItem =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as Record<string, unknown>)['id'] === 'string' &&
  typeof (value as Record<string, unknown>)['type'] === 'string';

// ─── Service ──────────────────────────────────────────────────────────────────

class OfflineWriteQueue {
  /** The running flush, if any. */
  private _flushing: Promise<void> | null = null;
  /** A flush was asked for while one ran: run another pass after it. */
  private _flushRequested = false;
  private _netInfoUnsubscribe: (() => void) | null = null;
  private _appStateSubscription: { remove: () => void } | null = null;
  private _storageUnsubscribe: (() => void) | null = null;
  /** The signed-in account, or null while signed out or not yet known. */
  private _ownerId: string | null = null;

  /** Items queued while storage is in recovery: the queue, until it opens. */
  private _held: QueueItem[] = [];
  /**
   * Items whose version from the locked session already left the queue (sent,
   * or refused): the older one on disk must not replay over it.
   */
  private readonly _settledWhileLocked = new Map<string, ItemKey>();
  /** What was held, or settled, while locked is not on disk yet. */
  private _mergePending = false;

  /** Sentry has heard the queue is full; reset once a new item fits again. */
  private _fullReported = false;
  private _onRefused: ((items: readonly QueueItem[]) => void) | null = null;

  constructor() {
    // Storage opened again after recovery: what was held goes to disk at once,
    // whether or not anything has started listening for flushes yet.
    subscribeStorage(() => {
      if (this._mergePending && isStorageDurable()) this.read();
    });
  }

  // ── Persistence helpers ──────────────────────────────────────────────────

  private readStored(): QueueItem[] {
    try {
      const raw = storage.getString(QUEUE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      // Not a list (a corrupt write): empty, rather than a throw in every
      // caller, the connectivity and app-state listeners included.
      return Array.isArray(parsed) ? parsed.filter(isQueueItem) : [];
    } catch {
      return [];
    }
  }

  /**
   * The queue. While storage is in recovery, what is held in memory. On the
   * first read once storage is open again, the merge of disk and memory, which
   * is written at once (and again on the next read if that write fails).
   */
  private read(): QueueItem[] {
    if (!isStorageDurable()) return this._held;
    if (!this._mergePending) return this.readStored();

    const stored = this.readStored();
    const newer: ItemKey[] = [...this._settledWhileLocked.values(), ...this._held];
    const merged = [...stored.filter(old => !newer.some(n => supersedes(n, old))), ...this._held];
    this.write(merged);
    return merged;
  }

  /** True when the queue was kept: on disk, or in memory while storage is locked. */
  private write(items: QueueItem[]): boolean {
    if (!isStorageDurable()) {
      this._held = items;
      this._mergePending = true;
      return true;
    }
    try {
      storage.set(QUEUE_KEY, JSON.stringify(items));
    } catch (error) {
      Logger.warn('[OfflineWriteQueue] Failed to persist queue', {}, error as Error);
      return false;
    }
    // Every write starts from `read`, which merged what the locked session
    // held: it is on disk now.
    if (this._mergePending) {
      this._held = [];
      this._settledWhileLocked.clear();
      this._mergePending = false;
    }
    return true;
  }

  /** The items the signed-in account may send, see and replace. */
  private owned(items: QueueItem[]): QueueItem[] {
    const owner = this._ownerId;
    if (owner === null) return [];
    return items.filter(i => i.ownerId === undefined || i.ownerId === owner);
  }

  // ── Public API ───────────────────────────────────────────────────────────

  /**
   * Set the signed-in account (null when signed out). Its items waiting from
   * an earlier session are sent now.
   */
  setOwner(ownerId: string | null): void {
    if (ownerId === this._ownerId) return;
    this._ownerId = ownerId;
    if (this.hasPending()) void this.flush();
  }

  /**
   * Add an item to the queue.
   * If an item with the same id already exists it is **replaced** (idempotent toggle logic).
   * A new item when MAX_ITEMS already wait is refused; nothing is evicted.
   *
   * @returns what became of it (`EnqueueResult`); the caller must tell the
   * user when it was not `queued`.
   */
  enqueue<T extends QueueItemType>(
    item: Omit<QueueItem<T>, 'enqueuedAt' | 'ownerId'>,
  ): EnqueueResult {
    const ownerId = this._ownerId;
    if (ownerId === null) {
      Logger.warn('[OfflineWriteQueue] Refused: no account signed in', { id: item.id });
      return 'not-saved';
    }
    const stored = this.read();
    // Two enqueues in one millisecond would share a stamp, and the stamp is how
    // a replay tells the version it sent from a newer one.
    const latest = stored.reduce((max, i) => Math.max(max, i.enqueuedAt), 0);
    const replaced = new Set(this.owned(stored).filter(i => i.id === item.id));
    const items = stored.filter(i => !replaced.has(i)); // deduplicate by id, per owner
    if (replaced.size === 0 && items.length >= MAX_ITEMS) {
      this.reportFull(item.type, items.length);
      return 'full';
    }
    const newItem = {
      ...item,
      ownerId,
      enqueuedAt: Math.max(Date.now(), latest + 1),
    } as QueueItem;
    const saved = this.write([...items, newItem]);
    if (saved && replaced.size === 0) this._fullReported = false;
    Logger.debug('[OfflineWriteQueue] Enqueued', {
      id: item.id,
      total: items.length + 1,
      saved,
      held: !isStorageDurable(),
    });
    return saved ? 'queued' : 'not-saved';
  }

  /**
   * Sentry hears once each time the queue fills, not once per refused tap: a
   * user tapping hearts offline with a full queue would otherwise send one
   * event a tap.
   */
  private reportFull(type: QueueItemType, size: number): void {
    Logger.warn('[OfflineWriteQueue] Refused: queue full', { type, size });
    if (this._fullReported) return;
    this._fullReported = true;
    Sentry.captureMessage('[OfflineWriteQueue] Queue full, new item refused', {
      level: 'warning',
      tags: { offline_queue_type: type },
      fingerprint: ['offline-queue-full'],
      extra: { size },
    });
  }

  /** Remove one version of an item, leaving a newer one queued under its id. */
  private dequeueVersion(item: QueueItem): void {
    const items = this.read();
    const remaining = items.filter(i => !sameVersion(i, item));
    if (remaining.length === items.length) return;
    if (!isStorageDurable()) {
      // Newer than the same item in the locked queue on disk, which must not
      // replay over it once storage opens.
      this._settledWhileLocked.set(`${item.ownerId ?? ''}\u0000${item.id}`, item);
    }
    this.write(remaining);
  }

  /** Return a snapshot of the current queue (for debugging). */
  peek(): QueueItem[] {
    return [...this.read()];
  }

  /** The signed-in account's queued items of one operation, typed by it. */
  pending<T extends QueueItemType>(type: T): QueueItem<T>[] {
    return this.owned(this.read()).filter((i): i is QueueItem<T> => i.type === type);
  }

  /** True if the signed-in account has an item with this id waiting. */
  isQueued(id: string): boolean {
    return this.owned(this.read()).some(i => i.id === id);
  }

  /**
   * True when a write to this item must go through the queue, not straight to
   * the server: the signed-in account has one waiting, or storage is in
   * recovery and one may be waiting in the locked queue on disk. Sent
   * directly, that older one would replay over it once storage opens.
   */
  mustQueue(id: string): boolean {
    return !isStorageDurable() || this.isQueued(id);
  }

  /** True if the signed-in account has items waiting. */
  hasPending(): boolean {
    return this.owned(this.read()).length > 0;
  }

  /**
   * Called once at the end of each flush with every item the server refused
   * for good during it, so the user hears of it once, however many there were.
   */
  onRefused(listener: ((items: readonly QueueItem[]) => void) | null): void {
    this._onRefused = listener;
  }

  /**
   * Process the signed-in account's queued items in FIFO order.
   * Handlers for each operation type must be registered via `registerHandler`.
   * Items that succeed are removed; items that fail for now, or have no
   * handler yet, stay in the queue for the next flush; items the server
   * refuses for good are removed (see the design notes above).
   *
   * Called while a flush runs, it asks the running flush for one more pass and
   * returns its promise, so an item queued meanwhile (a tap while its offer was
   * replaying) goes out now rather than at the next network change, and the
   * caller's await covers it.
   */
  flush(): Promise<void> {
    if (this._flushing) {
      this._flushRequested = true;
      return this._flushing;
    }

    this._flushing = this.flushUntilSettled().finally(() => {
      this._flushing = null;
    });
    return this._flushing;
  }

  private async flushUntilSettled(): Promise<void> {
    const refused: QueueItem[] = [];
    do {
      this._flushRequested = false;
      await this.flushOnce(refused);
    } while (this._flushRequested);
    if (refused.length > 0) this.tellRefused(refused);
  }

  private tellRefused(items: readonly QueueItem[]): void {
    try {
      this._onRefused?.(items);
    } catch (error) {
      Logger.warn('[OfflineWriteQueue] Refusal listener failed', {}, error as Error);
    }
  }

  private async flushOnce(refused: QueueItem[]): Promise<void> {
    const items = this.owned(this.read());
    if (items.length === 0) return;

    Logger.info('[OfflineWriteQueue] Flushing', { count: items.length });

    for (const { id } of items) {
      // Read again: a tap since this pass began replaced it, and the version
      // to send is the newest. An older one sent first would land, then be
      // undone by the newer, as two writes where the user asked for one.
      const item = this.owned(this.read()).find(i => i.id === id);
      if (!item) continue;

      const registration = this._handlers.get(item.type);
      if (!registration) {
        // Before registration (a tap in the first second after launch). It is
        // sent once registration starts listening: NetInfo calls a new listener
        // with the current state at once, and that flushes when online.
        Logger.warn('[OfflineWriteQueue] No handler yet, kept', { type: item.type });
        continue;
      }

      try {
        await registration.run(item);
        this.dequeueVersion(item);
        Logger.debug('[OfflineWriteQueue] Item processed', { id: item.id });
      } catch (error) {
        const outcome = replayOutcome(error, registration.alreadyDone);
        if (outcome === 'retry') {
          Logger.warn(
            '[OfflineWriteQueue] Item failed, will retry',
            { id: item.id },
            error as Error,
          );
          continue;
        }
        this.dequeueVersion(item);
        if (outcome === 'delivered') {
          Logger.info('[OfflineWriteQueue] Already done, removed', {
            id: item.id,
            code: apiErrorCodeOf(error),
          });
          continue;
        }
        this.reportRefused(item, error);
        refused.push(item);
      }
    }

    Logger.info('[OfflineWriteQueue] Flush complete', { remaining: this.read().length });
  }

  /**
   * A Sentry event of its own: a Logger call is only a breadcrumb, which
   * reaches Sentry with a later event or never. Never the payload or the id: a
   * review's text is the user's own words.
   */
  private reportRefused(item: QueueItem, error: unknown): void {
    const status = String(httpStatusOf(error));
    const code = apiErrorCodeOf(error) ?? 'none';
    Logger.warn('[OfflineWriteQueue] Refused for good, removed', { id: item.id, status, code });
    Sentry.captureMessage('[OfflineWriteQueue] Write refused for good, removed', {
      level: 'warning',
      tags: { offline_queue_type: item.type, http_status: status, api_code: code },
      fingerprint: ['offline-queue-refused', item.type, code === 'none' ? status : code],
    });
  }

  // ── Handler registry ─────────────────────────────────────────────────────

  private readonly _handlers = new Map<QueueItemType, Registration>();

  /**
   * Register the replay handler for one operation.
   *
   * Generic on the operation so the handler receives its own payload type —
   * a REVIEW_SUBMIT handler cannot be passed a FAVORITE_TOGGLE item.
   */
  registerHandler<T extends QueueItemType>(
    type: T,
    handler: (item: QueueItem<T>) => Promise<void>,
    options: HandlerOptions = {},
  ): void {
    this._handlers.set(type, {
      run: handler as (item: QueueItem) => Promise<void>,
      alreadyDone: options.alreadyDone ?? NO_CODES,
    });
  }

  // ── NetInfo auto-flush ───────────────────────────────────────────────────

  /**
   * Start listening to NetInfo, to the app state and to storage. When the
   * device comes back online, the app returns to the foreground, or storage
   * opens after recovery, flush the queue.
   * Call once from App.tsx (or offlineManager initialisation).
   *
   * The foreground flush is for an item whose replay failed while online (a
   * 5xx, a timeout): no network change follows, so without it the item waits
   * for the next one, which on a stable connection can be days.
   */
  startListening(): void {
    if (this._netInfoUnsubscribe) return; // already listening

    this._netInfoUnsubscribe = addNetInfoEventListener(state => {
      const isOnline = state.isConnected === true && state.isInternetReachable !== false;
      if (isOnline && this.hasPending()) {
        Logger.info('[OfflineWriteQueue] Online — auto-flushing queue');
        void this.flush();
      }
    });

    // Offline, the replay fails fast and the item stays, so no network check.
    this._appStateSubscription = AppState.addEventListener('change', state => {
      if (state === 'active' && this.hasPending()) {
        void this.flush();
      }
    });

    // Storage opened again (Try again, the foreground retry, or Reset): what
    // was held and what waited on disk go out together.
    this._storageUnsubscribe = subscribeStorage(() => {
      if (isStorageDurable() && this.hasPending()) void this.flush();
    });

    Logger.info('[OfflineWriteQueue] Listening for connectivity changes');
  }

  stopListening(): void {
    this._netInfoUnsubscribe?.();
    this._netInfoUnsubscribe = null;
    this._appStateSubscription?.remove();
    this._appStateSubscription = null;
    this._storageUnsubscribe?.();
    this._storageUnsubscribe = null;
  }
}

// Singleton — one instance for the lifetime of the app
export const offlineWriteQueue = new OfflineWriteQueue();

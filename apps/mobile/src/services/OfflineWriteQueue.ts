/**
 * OfflineWriteQueue
 *
 * Persists mutating API calls to MMKV when the device is offline and replays
 * them in FIFO order once connectivity returns.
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
 *   - Refuses items while storage is in recovery (storage/bootstrap): an item
 *     held only in memory would vanish on the next restart while the user was
 *     told it would sync. The encrypted queue on disk is left untouched.
 *   - Ids are stable per (type + subject) so repeated edits collapse to the
 *     latest intent rather than replaying every intermediate step. That is
 *     only right when an item carries the intent itself (the state wanted),
 *     never a step relative to the server (a toggle): two toggles collapsed
 *     into one invert the result.
 *   - An item replaced while its replay is in flight keeps the newer version:
 *     a replay removes only the version it sent (`enqueuedAt`).
 *   - Max 100 items; oldest drop on overflow (FIFO eviction)
 *   - Flushes when the network comes back and when the app returns to the
 *     foreground, so an item whose replay failed while online is not left
 *     waiting for the next network change
 *   - NetInfo listener is independent of offlineManager to avoid circular deps
 */

import { addEventListener as addNetInfoEventListener } from '@react-native-community/netinfo';
import { AppState } from 'react-native';

import { storage } from '@/storage/mmkv';
import { isStorageDurable } from '@/storage/storageRuntime';
import { Logger } from '@/utils/logger';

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
     * before it was recorded (versionCode 98 and earlier), which are replayed
     * as the single toggle those builds meant.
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
  type: T;
  payload: QueueOperations[T];
  /**
   * When it was queued, in ms. Strictly increasing across the queue, so it
   * also names the version of an item that was replaced under the same id.
   */
  enqueuedAt: number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const QUEUE_KEY = '@wfa:offline_write_queue';
const MAX_ITEMS = 100;

// ─── Service ──────────────────────────────────────────────────────────────────

class OfflineWriteQueue {
  /** The running flush, if any. */
  private _flushing: Promise<void> | null = null;
  /** A flush was asked for while one ran: run another pass after it. */
  private _flushRequested = false;
  private _netInfoUnsubscribe: (() => void) | null = null;
  private _appStateSubscription: { remove: () => void } | null = null;

  // ── Persistence helpers ──────────────────────────────────────────────────

  private read(): QueueItem[] {
    try {
      const raw = storage.getString(QUEUE_KEY);
      if (!raw) return [];
      return JSON.parse(raw) as QueueItem[];
    } catch {
      return [];
    }
  }

  /** True when the queue reached the encrypted store. */
  private write(items: QueueItem[]): boolean {
    try {
      storage.set(QUEUE_KEY, JSON.stringify(items));
      return true;
    } catch (error) {
      Logger.warn('[OfflineWriteQueue] Failed to persist queue', {}, error as Error);
      return false;
    }
  }

  // ── Public API ───────────────────────────────────────────────────────────

  /**
   * Add an item to the queue.
   * If an item with the same id already exists it is **replaced** (idempotent toggle logic).
   * If the queue exceeds MAX_ITEMS, the oldest entries are evicted.
   *
   * @returns whether the item was saved. `false` while storage is in recovery
   * or when the write failed; the caller must tell the user it was not kept.
   */
  enqueue<T extends QueueItemType>(item: Omit<QueueItem<T>, 'enqueuedAt'>): boolean {
    if (!isStorageDurable()) {
      Logger.warn('[OfflineWriteQueue] Refused: storage is in recovery', { id: item.id });
      return false;
    }
    const stored = this.read();
    // Two enqueues in one millisecond would share a stamp, and the stamp is how
    // a replay tells the version it sent from a newer one.
    const latest = stored.reduce((max, i) => Math.max(max, i.enqueuedAt), 0);
    const items = stored.filter(i => i.id !== item.id); // deduplicate by id
    const newItem = { ...item, enqueuedAt: Math.max(Date.now(), latest + 1) } as QueueItem;
    const updated = [...items, newItem].slice(-MAX_ITEMS); // FIFO eviction
    const saved = this.write(updated);
    Logger.debug('[OfflineWriteQueue] Enqueued', { id: item.id, total: updated.length, saved });
    return saved;
  }

  /** Remove one version of an item, leaving a newer one queued under its id. */
  private dequeueVersion(item: QueueItem): void {
    const items = this.read();
    const remaining = items.filter(i => i.id !== item.id || i.enqueuedAt !== item.enqueuedAt);
    if (remaining.length !== items.length) this.write(remaining);
  }

  /** Return a snapshot of the current queue (for debugging). */
  peek(): QueueItem[] {
    return this.read();
  }

  /** The queued items of one operation, typed by it. */
  pending<T extends QueueItemType>(type: T): QueueItem<T>[] {
    return this.read().filter((i): i is QueueItem<T> => i.type === type);
  }

  /** True if an item with this id is waiting. */
  isQueued(id: string): boolean {
    return this.read().some(i => i.id === id);
  }

  /** True if there are pending items. */
  hasPending(): boolean {
    return this.read().length > 0;
  }

  /**
   * Process all queued items in FIFO order.
   * Handlers for each operation type must be registered via `registerHandler`.
   * Items that succeed are removed; items that fail stay in the queue for the next flush.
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
    do {
      this._flushRequested = false;
      await this.flushOnce();
    } while (this._flushRequested);
  }

  private async flushOnce(): Promise<void> {
    const items = this.read();
    if (items.length === 0) return;

    Logger.info('[OfflineWriteQueue] Flushing', { count: items.length });

    for (const item of items) {
      const handler = this._handlers.get(item.type);
      if (!handler) {
        Logger.warn('[OfflineWriteQueue] No handler for type', { type: item.type });
        this.dequeueVersion(item);
        continue;
      }

      try {
        await handler(item);
        this.dequeueVersion(item);
        Logger.debug('[OfflineWriteQueue] Item processed', { id: item.id });
      } catch (error) {
        // Leave item in queue — will retry on next flush
        Logger.warn('[OfflineWriteQueue] Item failed, will retry', { id: item.id }, error as Error);
      }
    }

    Logger.info('[OfflineWriteQueue] Flush complete', { remaining: this.read().length });
  }

  // ── Handler registry ─────────────────────────────────────────────────────

  private readonly _handlers = new Map<QueueItemType, (item: QueueItem) => Promise<void>>();

  /**
   * Register the replay handler for one operation.
   *
   * Generic on the operation so the handler receives its own payload type —
   * a REVIEW_SUBMIT handler cannot be passed a FAVORITE_TOGGLE item.
   */
  registerHandler<T extends QueueItemType>(
    type: T,
    handler: (item: QueueItem<T>) => Promise<void>,
  ): void {
    this._handlers.set(type, handler as (item: QueueItem) => Promise<void>);
  }

  // ── NetInfo auto-flush ───────────────────────────────────────────────────

  /**
   * Start listening to NetInfo and to the app state. When the device comes
   * back online, or the app returns to the foreground, flush the queue.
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

    Logger.info('[OfflineWriteQueue] Listening for connectivity changes');
  }

  stopListening(): void {
    this._netInfoUnsubscribe?.();
    this._netInfoUnsubscribe = null;
    this._appStateSubscription?.remove();
    this._appStateSubscription = null;
  }
}

// Singleton — one instance for the lifetime of the app
export const offlineWriteQueue = new OfflineWriteQueue();

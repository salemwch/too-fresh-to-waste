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
 *     store, which a reopen replaces. Every favourite write goes through the
 *     queue then (`mustQueue`: the hearts and the favourites list's "remove"
 *     on a deleted offer), since one may be waiting on disk. A review is
 *     queued only when offline (ReviewModal), which is enough: once an order
 *     is reviewed its review button is hidden, so the app sends no second
 *     review for it, and one that reaches the server first all the same
 *     (another device) makes the queued one answer REVIEW_ALREADY_EXISTS,
 *     removed as delivered. When storage opens again the two are
 *     merged and written at once. All of both is kept, except that for one
 *     item (id and account) the locked session's version, waiting or already
 *     sent, replaces the one on disk: it is newer than anything the locked
 *     queue holds, so an older intent never replays over a tap made while
 *     storage was locked.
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
 *     saying it can never be posted because its one write is already there),
 *     or removed as refused (any other 4xx). A refused item is reported to
 *     Sentry as an event at once, its operation's `revert` puts back what the
 *     app showed for it (a review button), and the refusal listener tells the
 *     user once per flush, however many were refused: only the account that
 *     sent them, while still signed in, and with the app in the foreground
 *     (held until it is; see `onRefused`).
 *   - Max 100 items per account: only the signed-in account's items can be
 *     sent, so another account's must never fill this one's queue. A new item
 *     past that is refused, never made room for by dropping an older one: the
 *     caller tells the user at the tap, while they can still see it did not
 *     take, and Sentry hears once each time the queue fills (per app launch:
 *     the flag lives in memory). Replacing a queued item never grows the queue
 *     and is always accepted. The store as a whole holds at most 300 (see
 *     MAX_STORED_ITEMS). A merge after recovery may leave more than either,
 *     since both sides are kept; new items then wait until it drains.
 *   - Neither Sentry nor a Logger call above debug (a Sentry breadcrumb once
 *     crash reporting is on) gets an item's id or payload: the id names the
 *     order or offer, and a review's text is the user's own words. They get
 *     the operation, the HTTP status and the API code.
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
import type { ReviewSubmission } from '@/features/offers/services/reviewsService';

import { replayOutcome } from './offlineReplayOutcome';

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
   * Carries the request the app posts (`ReviewSubmission`) instead of
   * re-describing its fields, so the two cannot drift. An item queued by an
   * older build may still carry `comment`; the backend accepts and ignores it.
   */
  REVIEW_SUBMIT: ReviewSubmission;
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
type EnqueueResult = 'queued' | 'full' | 'not-saved';

interface HandlerOptions<T extends QueueItemType> {
  /**
   * Backend codes of a refusal that means this item can never be posted
   * because what it would create is already there (a review for that order,
   * whoever wrote it): the item is removed as delivered, with nothing said.
   */
  alreadyDone?: readonly string[];
  /**
   * Called at once for an item the server refused for good, whoever is
   * signed in by then: put back what the app showed as done when it was
   * queued. Its failure is logged and never stops the flush.
   */
  revert?: (item: QueueItem<T>) => void;
}

interface Registration {
  run: (item: QueueItem) => Promise<void>;
  alreadyDone: readonly string[];
  revert: ((item: QueueItem) => void) | undefined;
}

/** A refused item not told yet, and the sign-in it was sent under. */
interface Untold {
  item: QueueItem;
  session: number;
}

/** One item as far as replacing it goes: its id and its account. */
type ItemKey = Pick<QueueItem, 'id' | 'ownerId'>;

// ─── Constants ────────────────────────────────────────────────────────────────

const QUEUE_KEY = '@wfa:offline_write_queue';
/** Items one account may have waiting. */
const MAX_ITEMS = 100;
/**
 * Items the store may hold, every account together. Each read parses the
 * whole queue (every heart tap, every step of a flush), so it stays bounded
 * even on a device several accounts use offline: three accounts with a full
 * queue each. A fourth such account is refused like a full queue, and nothing
 * already queued is dropped for it.
 */
const MAX_STORED_ITEMS = 3 * MAX_ITEMS;
const NO_CODES: readonly string[] = [];

/**
 * False while the app is in the background (or, on iOS, on its way there),
 * where a toast is seen by nobody. A state React Native has not reported yet
 * (null at launch) counts as the foreground, as in usePaymentConfirmation.
 */
const isInForeground = (): boolean => {
  const state = AppState.currentState as string | null | undefined;
  return state !== 'background' && state !== 'inactive';
};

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * An entry a flush can work with; anything else in a corrupt or hand-edited
 * write is skipped, so it is never sent, never counted toward the cap, and
 * gone from disk at the next write. Every field a flush relies on: the id and
 * type (which handler, which version), a payload the handler can read (an
 * entry without one threw in the handler with no HTTP status, so it was kept
 * and retried for ever), a finite stamp (a missing one made every later
 * stamp NaN), and an owner that is a string or absent (absent is an older
 * build's item; anything else matched no account and waited for ever). Every
 * build has written all of these, so no real item is skipped.
 */
const isQueueItem = (value: unknown): value is QueueItem =>
  isRecord(value) &&
  typeof value['id'] === 'string' &&
  typeof value['type'] === 'string' &&
  isRecord(value['payload']) &&
  typeof value['enqueuedAt'] === 'number' &&
  Number.isFinite(value['enqueuedAt']) &&
  (value['ownerId'] === undefined || typeof value['ownerId'] === 'string');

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

  /**
   * Sentry has heard the queue is full; reset once a new item fits again. In
   * memory, so it is once per fill per app launch.
   */
  private _fullReported = false;
  private _onRefused: ((items: readonly QueueItem[]) => void) | null = null;
  /** Counts changes of account: a refusal is told only in the one it was sent in. */
  private _session = 0;
  /** Refused items not told yet: until the flush ends, or the app is back in front. */
  private _untold: Untold[] = [];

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
    // What the server refused for the previous account is never told to the
    // next one, nor to the same one after it signed out (the item is gone;
    // Sentry has its event).
    this._session += 1;
    this._untold = [];
    if (this.hasPending()) void this.flush();
  }

  /**
   * Add an item to the queue.
   * If an item with the same id already exists it is **replaced** (idempotent toggle logic).
   * A new item when MAX_ITEMS of this account's already wait, or MAX_STORED_ITEMS
   * in all, is refused; nothing is evicted.
   *
   * @returns what became of it (`EnqueueResult`); the caller must tell the
   * user when it was not `queued`.
   */
  enqueue<T extends QueueItemType>(
    item: Omit<QueueItem<T>, 'enqueuedAt' | 'ownerId'>,
  ): EnqueueResult {
    const ownerId = this._ownerId;
    if (ownerId === null) {
      Logger.warn('[OfflineWriteQueue] Refused: no account signed in', { type: item.type });
      return 'not-saved';
    }
    const stored = this.read();
    // Two enqueues in one millisecond would share a stamp, and the stamp is how
    // a replay tells the version it sent from a newer one.
    const latest = stored.reduce((max, i) => Math.max(max, i.enqueuedAt), 0);
    const mine = this.owned(stored);
    const replaced = new Set(mine.filter(i => i.id === item.id));
    const items = stored.filter(i => !replaced.has(i)); // deduplicate by id, per owner
    // Counted per account: only this account's items can be sent, so another
    // account's full queue must not refuse this one for good.
    if (replaced.size === 0 && (mine.length >= MAX_ITEMS || items.length >= MAX_STORED_ITEMS)) {
      this.reportFull(item.type, mine.length, items.length);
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
   * Sentry hears once each time the queue fills (per app launch: the flag is
   * in memory), not once per refused tap: a user tapping hearts offline with a
   * full queue would otherwise send one event a tap.
   */
  private reportFull(type: QueueItemType, size: number, stored: number): void {
    Logger.warn('[OfflineWriteQueue] Refused: queue full', { type, size, stored });
    if (this._fullReported) return;
    this._fullReported = true;
    Sentry.captureMessage('[OfflineWriteQueue] Queue full, new item refused', {
      level: 'warning',
      tags: { offline_queue_type: type },
      fingerprint: ['offline-queue-full'],
      extra: { size, stored },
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
   * Called once at the end of a flush with the items the server refused for
   * good during it, so the user hears of it once, however many there were.
   * Only the account that sent them hears, and only while it is still signed
   * in: refusals for an account that signed out meanwhile are dropped. With the
   * app in the background they are held, in memory, until it comes back to
   * the foreground (with that flush's own, in one call); a kill before that
   * loses only the message, as the items are gone and Sentry has its events.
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
    do {
      this._flushRequested = false;
      await this.flushOnce();
    } while (this._flushRequested);
    this.tellRefused();
  }

  /**
   * Tells the signed-in account what the server refused of its items, if the
   * app is in the foreground; otherwise keeps them for when it is (see
   * `onRefused`).
   */
  private tellRefused(): void {
    if (this._untold.length === 0 || !isInForeground()) return;
    const session = this._session;
    const items = this._untold.filter(u => u.session === session).map(u => u.item);
    this._untold = [];
    if (items.length === 0) return;
    try {
      this._onRefused?.(items);
    } catch (error) {
      Logger.warn('[OfflineWriteQueue] Refusal listener failed', {}, error as Error);
    }
  }

  private async flushOnce(): Promise<void> {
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

      // The account it is sent for: the item's own, or whoever was signed in
      // when an older build's item (no account) was sent.
      const session = this._session;
      try {
        await registration.run(item);
        this.dequeueVersion(item);
        Logger.debug('[OfflineWriteQueue] Item processed', { id: item.id });
      } catch (error) {
        const outcome = replayOutcome(error, registration.alreadyDone);
        if (outcome === 'retry') {
          Logger.warn(
            '[OfflineWriteQueue] Item failed, will retry',
            { type: item.type },
            error as Error,
          );
          continue;
        }
        this.dequeueVersion(item);
        if (outcome === 'delivered') {
          Logger.info('[OfflineWriteQueue] Already done, removed', {
            type: item.type,
            apiCode: apiErrorCodeOf(error),
          });
          continue;
        }
        this.reportRefused(item, error);
        this.revert(registration, item);
        this._untold.push({ item, session });
      }
    }

    Logger.info('[OfflineWriteQueue] Flush complete', { remaining: this.read().length });
  }

  private revert(registration: Registration, item: QueueItem): void {
    try {
      registration.revert?.(item);
    } catch (error) {
      Logger.warn('[OfflineWriteQueue] Revert failed', { type: item.type }, error as Error);
    }
  }

  /**
   * A Sentry event of its own: a Logger call is only a breadcrumb, which
   * reaches Sentry with a later event or never. Never the payload or the id,
   * here or in the breadcrumb: the id names the order or offer, and a review's
   * text is the user's own words. (`apiCode`, not `code`: the scrubber redacts
   * a key named `code`.)
   */
  private reportRefused(item: QueueItem, error: unknown): void {
    const status = String(httpStatusOf(error));
    const code = apiErrorCodeOf(error) ?? 'none';
    Logger.warn('[OfflineWriteQueue] Refused for good, removed', {
      type: item.type,
      status,
      apiCode: code,
    });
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
    options: HandlerOptions<T> = {},
  ): void {
    this._handlers.set(type, {
      run: handler as (item: QueueItem) => Promise<void>,
      alreadyDone: options.alreadyDone ?? NO_CODES,
      revert: options.revert as ((item: QueueItem) => void) | undefined,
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
        Logger.info('[OfflineWriteQueue] Online - auto-flushing queue');
        void this.flush();
      }
    });

    // Offline, the replay fails fast and the item stays, so no network check.
    // Refusals held while the app was in the background are told now: by the
    // end of that flush, with its own, or at once when nothing waits.
    this._appStateSubscription = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      if (this.hasPending()) void this.flush();
      else this.tellRefused();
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

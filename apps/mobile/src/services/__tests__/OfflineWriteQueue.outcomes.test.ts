/**
 * What becomes of a queued write the server answers with an error.
 *
 * It used to stay queued whatever the answer, so a write the server will never
 * accept was sent again on every flush, for ever: a review for an order the
 * user had already reviewed (its first reply lost, or written on another
 * device), answered 409 REVIEW_ALREADY_EXISTS on every retry. Now:
 *   - no answer, a timeout, a 5xx, 408, 429, or 401 (the session, not the
 *     write): kept, and sent again later;
 *   - a 4xx meaning the write is already in (REVIEW_ALREADY_EXISTS): removed,
 *     as delivered, with nothing said;
 *   - any other 4xx: removed, reported to Sentry as an event, and the user is
 *     told, once per flush.
 *
 * Real: the queue, its handlers (registerOfflineHandlers), favoritesService,
 * reviewsService and apiClient. Fake: the server, an axios adapter. Mocked: the
 * query client, the session, NetInfo, the logger and the toasts.
 */

import * as Sentry from '@sentry/react-native';
import { act, renderHook } from '@testing-library/react-native';
import { AxiosError } from 'axios';
import { AppState } from 'react-native';
import Toast from 'react-native-toast-message';

import { favoriteKeys } from '@/features/favorites/hooks/favoriteKeys';
import {
  REVIEWED_ORDERS_KEY,
  useOncePerOrderFlag,
} from '@/features/orders/hooks/useOncePerOrderFlag';
import i18n from '@/i18n';
import { queryClient } from '@/lib/react-query/queryClient';
import { apiClient } from '@/services/apiClient';
import { registerOfflineHandlers } from '@/services/offlineHandlers';
import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { createMemoryStore } from '@/storage/keyValueStore';
import { installTestStorage, memoryStores, READY_HEALTH } from '@/test-utils/storageFixtures';

import type { NetInfoState } from '@react-native-community/netinfo';
import type { AppStateStatus } from 'react-native';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

jest.mock('@/lib/react-query/queryClient', () => {
  const { QueryClient: Client } =
    jest.requireActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  return {
    queryClient: new Client({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    }),
  };
});
// Kept outside the mock's calls, which clearMocks empties before each test.
let mockNetInfoListener: ((state: NetInfoState) => void) | undefined;
jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn((listener: (state: NetInfoState) => void) => {
    mockNetInfoListener = listener;
    return jest.fn();
  }),
}));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn(), logError: jest.fn() },
}));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    getAccessToken: jest.fn().mockResolvedValue('token'),
    clearAll: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('@/services/authRefresh', () => ({
  getInFlightRefresh: () => null,
  // A refresh that fails without the server rejecting the token: the session
  // is kept and the 401 reaches the caller.
  refreshTokenSafe: jest
    .fn()
    .mockResolvedValue({ success: false, isTokenRejected: false, isNetworkError: false }),
}));
jest.mock('@/store/storeAccessor', () => ({ getAppDispatch: () => jest.fn() }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn(), hide: jest.fn() }));

const OFFER = '650000000000000000000001';
const USER = 'user-1';

// ─── The fake server ────────────────────────────────────────────────────────

type Route = 'check' | 'toggle' | 'review';

/** How the next request to a route fails. */
type Failure = { status: number; code?: string } | 'network' | 'timeout';

interface FakeServer {
  readonly favourites: Set<string>;
  readonly reviews: unknown[];
  /** Every request, as `route itemId`. */
  readonly requests: string[];
  /** The next requests to this route fail, in turn. */
  failNext(route: Route, ...failures: Failure[]): void;
  /** Holds the next request to this route until the returned function runs. */
  holdNext(route: Route): () => void;
}

function envelope<T>(config: InternalAxiosRequestConfig, data: T): AxiosResponse {
  return {
    data: { status: 200, message: 'ok', data, timestamp: '' },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  };
}

function routeOf(config: InternalAxiosRequestConfig): { route: Route; itemId: string } {
  const url = config.url ?? '';
  const check = /\/favorites\/check\/offer\/([^/]+)$/u.exec(url);
  if (check?.[1] !== undefined) return { route: 'check', itemId: check[1] };
  if (url.endsWith('/favorites/toggle')) {
    const body = JSON.parse(String(config.data)) as { itemId: string };
    return { route: 'toggle', itemId: body.itemId };
  }
  if (url.endsWith('/reviews') && config.method === 'post') {
    const body = JSON.parse(String(config.data)) as { orderId: string };
    return { route: 'review', itemId: body.orderId };
  }
  throw new Error(`fake server: no route for ${config.method ?? ''} ${url}`);
}

function refusal(config: InternalAxiosRequestConfig, failure: Failure): AxiosError {
  if (failure === 'network') return new AxiosError('Network Error', 'ERR_NETWORK', config);
  if (failure === 'timeout') {
    return new AxiosError('timeout of 15000ms exceeded', 'ECONNABORTED', config);
  }
  // The backend's error envelope: a stable code, a message in the user's language.
  const data = {
    status: failure.status,
    ...(failure.code !== undefined ? { code: failure.code } : {}),
    message: 'Refusé',
    errorId: 'err-1',
  };
  const response: AxiosResponse = {
    data,
    status: failure.status,
    statusText: '',
    headers: {},
    config,
  };
  return new AxiosError(
    `Request failed with status code ${failure.status}`,
    failure.status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
    config,
    null,
    response,
  );
}

function createServer(initial: readonly string[] = []): FakeServer {
  const failures = new Map<Route, Failure[]>();
  const holds = new Map<Route, Promise<void>>();

  const server: FakeServer = {
    favourites: new Set(initial),
    reviews: [],
    requests: [],
    failNext: (route, ...next) => failures.set(route, [...(failures.get(route) ?? []), ...next]),
    holdNext: route => {
      let release!: () => void;
      holds.set(
        route,
        new Promise<void>(resolve => {
          release = resolve;
        }),
      );
      return () => release();
    },
  };

  const adapter: AxiosAdapter = async config => {
    const { route, itemId } = routeOf(config);
    server.requests.push(`${route} ${itemId}`);

    const hold = holds.get(route);
    if (hold) {
      holds.delete(route);
      await hold;
    }

    const failure = failures.get(route)?.shift();
    if (failure !== undefined) throw refusal(config, failure);

    if (route === 'check') return envelope(config, { isFavorite: server.favourites.has(itemId) });
    if (route === 'review') {
      server.reviews.push(JSON.parse(String(config.data)));
      return envelope(config, { _id: 'review-1' });
    }
    const isFavorite = !server.favourites.has(itemId);
    if (isFavorite) server.favourites.add(itemId);
    else server.favourites.delete(itemId);
    return envelope(config, { isFavorite, message: 'ok' });
  };

  apiClient.defaults.adapter = adapter;
  return server;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const originalAdapter = apiClient.defaults.adapter;
const captureMessage = jest.mocked(Sentry.captureMessage);
const showToast = jest.mocked(Toast.show);

function queueReview(orderId: string): void {
  offlineWriteQueue.enqueue({
    id: `REVIEW_SUBMIT:${orderId}`,
    type: 'REVIEW_SUBMIT',
    payload: { orderId, establishmentId: 'est-1', overallRating: 4 } as never,
  });
}

function queueFavorite(offerId: string, isFavorite?: boolean): void {
  offlineWriteQueue.enqueue({
    id: `FAVORITE_TOGGLE:${offerId}`,
    type: 'FAVORITE_TOGGLE',
    payload: {
      favoriteType: 'offer',
      offerId,
      ...(isFavorite !== undefined ? { isFavorite } : {}),
    },
  });
}

const queuedIds = (): string[] => offlineWriteQueue.peek().map(i => i.id);

/** The Sentry events the queue sent about a write it removed. */
const refusalEvents = () =>
  captureMessage.mock.calls.filter(([message]) => String(message).includes('OfflineWriteQueue'));

const notSavedTitle = (count: number): string => i18n.t('offlineQueue.notSaved', { count });

/** Lets a flush started by a listener run to the end. */
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

/** What the app state listener the queue registered hears. */
let onAppState: ((state: AppStateStatus) => void) | undefined;
const originalAppState: unknown = AppState.currentState;

/** The app goes to this state, as React Native reports it: the value, then the event. */
function appStateBecomes(state: AppStateStatus): void {
  (AppState as { currentState: unknown }).currentState = state;
  onAppState?.(state);
}

beforeAll(() => {
  registerOfflineHandlers();
  // Taken now: clearMocks empties the calls before each test.
  const change = jest
    .mocked(AppState.addEventListener)
    .mock.calls.find(([type]) => type === 'change');
  onAppState = change?.[1] as ((state: AppStateStatus) => void) | undefined;
});

beforeEach(() => {
  installTestStorage(READY_HEALTH, memoryStores({ app: createMemoryStore() }));
  offlineWriteQueue.setOwner(USER);
  queryClient.clear();
  captureMessage.mockClear();
  showToast.mockClear();
});

afterEach(() => {
  offlineWriteQueue.setOwner(null);
  (AppState as { currentState: unknown }).currentState = originalAppState;
});

afterAll(() => {
  offlineWriteQueue.stopListening();
  if (originalAdapter === undefined) delete apiClient.defaults.adapter;
  else apiClient.defaults.adapter = originalAdapter;
  queryClient.clear();
});

// ─── Scenarios ──────────────────────────────────────────────────────────────

describe('a write the server could not take now', () => {
  it.each<[string, Failure]>([
    ['no connection', 'network'],
    ['a timeout', 'timeout'],
    ['500', { status: 500 }],
    ['501', { status: 501 }],
    ['502', { status: 502 }],
    ['503', { status: 503 }],
    ['504', { status: 504 }],
    ['408', { status: 408 }],
    ['429', { status: 429, code: 'TOO_MANY_REQUESTS' }],
    ['401, the session and not the write', { status: 401, code: 'SESSION_EXPIRED' }],
  ])('stays queued after %s, with nothing reported or shown', async (_case, failure) => {
    const server = createServer();
    server.failNext('review', failure);
    queueReview('order-1');

    await offlineWriteQueue.flush();

    expect(queuedIds()).toEqual(['REVIEW_SUBMIT:order-1']);
    expect(refusalEvents()).toEqual([]);
    expect(showToast).not.toHaveBeenCalled();

    // And goes out on a later flush, once the server takes it.
    await offlineWriteQueue.flush();
    expect(server.reviews).toHaveLength(1);
    expect(queuedIds()).toEqual([]);
  });

  it('keeps a favourite whose toggle hit the rate limit', async () => {
    const server = createServer();
    server.failNext('toggle', { status: 429 });
    queueFavorite(OFFER, true);

    await offlineWriteQueue.flush();

    expect(queuedIds()).toEqual([`FAVORITE_TOGGLE:${OFFER}`]);
    expect(server.favourites.has(OFFER)).toBe(false);
  });
});

describe('a write that is already in', () => {
  it('a review answered 409 REVIEW_ALREADY_EXISTS (the user already reviewed this order, from this queue or another device) is delivered', async () => {
    const server = createServer();
    server.failNext('review', { status: 409, code: 'REVIEW_ALREADY_EXISTS' });
    queueReview('order-1');

    await offlineWriteQueue.flush();

    expect(queuedIds()).toEqual([]);
    // One review per order, so this one could never be posted, but the order
    // is reviewed either way: nothing is said or reported.
    expect(showToast).not.toHaveBeenCalled();
    expect(refusalEvents()).toEqual([]);

    await offlineWriteQueue.flush();
    expect(server.requests).toEqual(['review order-1']);
  });
});

describe('a write the server refuses for good', () => {
  it.each<[string, Failure]>([
    ['400', { status: 400, code: 'REVIEW_ORDER_NOT_COMPLETED' }],
    ['403', { status: 403, code: 'REVIEW_ORDER_NOT_YOURS' }],
    ['404', { status: 404, code: 'ORDER_NOT_FOUND' }],
    ['409 with another code', { status: 409, code: 'REVIEW_ALREADY_RESPONDED' }],
    ['410 with no code', { status: 410 }],
    ['422 with no code', { status: 422 }],
  ])('a review answered %s is removed, reported and the user told', async (_case, failure) => {
    const server = createServer();
    server.failNext('review', failure);
    queueReview('order-1');

    await offlineWriteQueue.flush();

    expect(queuedIds()).toEqual([]);
    const status = typeof failure === 'object' ? failure.status : 0;
    const code = typeof failure === 'object' ? (failure.code ?? 'none') : 'none';
    expect(refusalEvents()).toEqual([
      [
        expect.any(String),
        expect.objectContaining({
          level: 'warning',
          tags: expect.objectContaining({
            offline_queue_type: 'REVIEW_SUBMIT',
            http_status: String(status),
            api_code: code,
          }),
        }),
      ],
    ]);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        text1: notSavedTitle(1),
        text2: i18n.t('offlineQueue.notSavedHint'),
      }),
    );

    // Never sent again.
    await offlineWriteQueue.flush();
    expect(server.requests).toEqual(['review order-1']);
  });

  it('never sends the review text to Sentry', async () => {
    createServer().failNext('review', { status: 400, code: 'VALIDATION_ERROR' });
    offlineWriteQueue.enqueue({
      id: 'REVIEW_SUBMIT:order-1',
      type: 'REVIEW_SUBMIT',
      payload: { orderId: 'order-1', comment: 'Mon adresse est 12 rue X' } as never,
    });

    await offlineWriteQueue.flush();

    expect(refusalEvents()).toHaveLength(1);
    expect(JSON.stringify(refusalEvents())).not.toContain('12 rue X');
    expect(JSON.stringify(refusalEvents())).not.toContain('order-1');
  });

  it.each([
    ['its read', 'check' as const],
    ['its toggle', 'toggle' as const],
  ])(
    'a favourite whose %s answers 400 is removed, and the hearts are refreshed',
    async (_case, route) => {
      const server = createServer();
      server.failNext(route, { status: 400, code: 'INVALID_ID' });
      queueFavorite(OFFER, true);
      // The heart showed the queued intent; it must go back to what the server holds.
      queryClient.setQueryData(favoriteKeys.ids(), [OFFER]);

      await offlineWriteQueue.flush();

      expect(queuedIds()).toEqual([]);
      expect(refusalEvents()).toHaveLength(1);
      expect(refusalEvents()[0]?.[1]).toEqual(
        expect.objectContaining({
          tags: expect.objectContaining({ offline_queue_type: 'FAVORITE_TOGGLE' }),
        }),
      );
      expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ text1: notSavedTitle(1) }));
      expect(queryClient.getQueryState(favoriteKeys.ids())?.isInvalidated).toBe(true);
    },
  );

  it('an older build’s toggle (no intent) answered 404 is removed', async () => {
    const server = createServer();
    server.failNext('toggle', { status: 404 });
    queueFavorite(OFFER);

    await offlineWriteQueue.flush();

    expect(queuedIds()).toEqual([]);
    expect(refusalEvents()).toHaveLength(1);
    expect(server.requests).toEqual([`toggle ${OFFER}`]);
  });

  it('says it once for every write refused in one flush, counted', async () => {
    const server = createServer();
    server.failNext('review', { status: 400 }, { status: 403 });
    server.failNext('check', { status: 400 });
    queueReview('order-1');
    queueReview('order-2');
    queueFavorite(OFFER, true);
    queueReview('order-3'); // accepted

    await offlineWriteQueue.flush();

    expect(queuedIds()).toEqual([]);
    expect(server.reviews).toHaveLength(1);
    expect(refusalEvents()).toHaveLength(3);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ text1: notSavedTitle(3) }));
  });

  it('keeps a newer version queued under the same id while the older was refused', async () => {
    const server = createServer();
    server.failNext('check', { status: 400 });
    queueFavorite(OFFER, true);

    const release = server.holdNext('check');
    const flushing = offlineWriteQueue.flush();
    await settle();
    queueFavorite(OFFER, false); // a tap while the older version was in flight
    release();
    await flushing;

    // Only the refused version is gone; the newer one is the user's latest word.
    expect(offlineWriteQueue.pending('FAVORITE_TOGGLE').map(i => i.payload.isFavorite)).toEqual([
      false,
    ]);
    expect(refusalEvents()).toHaveLength(1);

    await offlineWriteQueue.flush();
    expect(server.requests).toEqual([`check ${OFFER}`, `check ${OFFER}`]);
    expect(queuedIds()).toEqual([]);
  });

  it('online reported twice: a refused write is reported and shown once', async () => {
    const server = createServer();
    server.failNext('review', { status: 400 });
    queueReview('order-1');
    const onNetInfo = mockNetInfoListener;
    if (onNetInfo === undefined) throw new Error('the queue did not listen to NetInfo');
    const online = { isConnected: true, isInternetReachable: true } as NetInfoState;

    onNetInfo(online);
    onNetInfo(online);
    await settle();
    await settle();

    expect(server.requests).toEqual(['review order-1']);
    expect(refusalEvents()).toHaveLength(1);
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});

describe('who is told of a refusal, and when', () => {
  it('the refusal toast stays until the user closes it (DESIGN.md §13.10)', async () => {
    createServer().failNext('review', { status: 400 });
    queueReview('order-1');

    await offlineWriteQueue.flush();

    expect(showToast).toHaveBeenCalledTimes(1);
    const shown = showToast.mock.calls[0]?.[0];
    expect(shown).toEqual(expect.objectContaining({ type: 'error', autoHide: false }));
    expect(shown).not.toHaveProperty('visibilityTime');
    // A tap closes it: its accessibility hint says so.
    shown?.onPress?.();
    expect(Toast.hide).toHaveBeenCalledTimes(1);
  });

  it('is not told to the account that signs in after the one that sent it', async () => {
    const server = createServer();
    server.failNext('check', { status: 400, code: 'INVALID_ID' });
    queueFavorite(OFFER, true);
    queryClient.setQueryData(favoriteKeys.ids(), [OFFER]);
    const release = server.holdNext('check');

    const flushing = offlineWriteQueue.flush();
    await settle();
    offlineWriteQueue.setOwner(null); // user-1 signs out mid-flush
    offlineWriteQueue.setOwner('user-2'); // and user-2 signs in
    release();
    await flushing;

    // Still removed and reported: the server refused it for good.
    expect(queuedIds()).toEqual([]);
    expect(refusalEvents()).toHaveLength(1);
    // But user-2 is not told of user-1's write, nor do their hearts refetch.
    expect(showToast).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(favoriteKeys.ids())?.isInvalidated).toBe(false);

    appStateBecomes('active');
    await settle();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('is held while the app is in the background, and told when it comes back', async () => {
    appStateBecomes('background');
    createServer().failNext('review', { status: 400 });
    queueReview('order-1');

    await offlineWriteQueue.flush(); // NetInfo flushes in the background too

    expect(refusalEvents()).toHaveLength(1);
    expect(showToast).not.toHaveBeenCalled();

    appStateBecomes('active');
    await settle();

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ text1: notSavedTitle(1) }));
  });

  it('is dropped when another account signs in while the app is in the background', async () => {
    appStateBecomes('background');
    createServer().failNext('review', { status: 400 });
    queueReview('order-1');
    await offlineWriteQueue.flush();

    offlineWriteQueue.setOwner(null);
    offlineWriteQueue.setOwner('user-2');
    appStateBecomes('active');
    await settle();

    expect(showToast).not.toHaveBeenCalled();
  });

  it('tells what was held and what the foreground flush refused in one toast', async () => {
    appStateBecomes('background');
    const server = createServer();
    server.failNext('review', { status: 400 }, { status: 403 });
    queueReview('order-1');
    server.failNext('check', 'network');
    queueFavorite(OFFER, true); // kept: no reply
    await offlineWriteQueue.flush();
    expect(showToast).not.toHaveBeenCalled();
    queueReview('order-2'); // refused by the foreground flush

    appStateBecomes('active');
    await settle();
    await settle();

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ text1: notSavedTitle(2) }));
  });
});

describe('a refused review and the order screen', () => {
  // OrderDetailsScreen hides "Rate your bag" once a review is submitted, even
  // offline (the `reviewed_orders` flag). A queued review the server refuses
  // for good was never posted, so the button must come back.
  const reviewedFlag = (orderId = 'order-1') =>
    renderHook(() => useOncePerOrderFlag(REVIEWED_ORDERS_KEY, orderId));

  it('a review refused for good shows the review button again, on screen and after a remount', async () => {
    createServer().failNext('review', { status: 400, code: 'REVIEW_ESTABLISHMENT_INACTIVE' });
    const screen = reviewedFlag();
    const other = reviewedFlag('order-2');
    act(() => screen.result.current[1]()); // the offline submit marked it reviewed
    act(() => other.result.current[1]());
    queueReview('order-1');

    await act(async () => {
      await offlineWriteQueue.flush();
    });

    expect(screen.result.current[0]).toBe(false);
    expect(reviewedFlag().result.current[0]).toBe(false);
    // Another order's flag is left alone.
    expect(other.result.current[0]).toBe(true);
  });

  it.each<[string, Failure]>([
    ['already in (409 REVIEW_ALREADY_EXISTS)', { status: 409, code: 'REVIEW_ALREADY_EXISTS' }],
    ['kept for a later flush (503)', { status: 503 }],
  ])('a review %s keeps the button hidden', async (_case, failure) => {
    createServer().failNext('review', failure);
    const screen = reviewedFlag();
    act(() => screen.result.current[1]());
    queueReview('order-1');

    await act(async () => {
      await offlineWriteQueue.flush();
    });

    expect(screen.result.current[0]).toBe(true);
  });
});

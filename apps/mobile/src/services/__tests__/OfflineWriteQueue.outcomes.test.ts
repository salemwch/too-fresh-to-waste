/**
 * What becomes of a queued write the server answers with an error.
 *
 * It used to stay queued whatever the answer, so a write the server will never
 * accept was sent again on every flush, for ever: a review whose first reply
 * was lost, answered 409 REVIEW_ALREADY_EXISTS on every retry. Now:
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
import { AxiosError } from 'axios';
import Toast from 'react-native-toast-message';

import { favoriteKeys } from '@/features/favorites/hooks/favoriteKeys';
import i18n from '@/i18n';
import { queryClient } from '@/lib/react-query/queryClient';
import { apiClient } from '@/services/apiClient';
import { registerOfflineHandlers } from '@/services/offlineHandlers';
import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { createMemoryStore } from '@/storage/keyValueStore';
import { installTestStorage, memoryStores, READY_HEALTH } from '@/test-utils/storageFixtures';

import type { NetInfoState } from '@react-native-community/netinfo';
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

beforeAll(() => {
  registerOfflineHandlers();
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
  it('a review answered 409 REVIEW_ALREADY_EXISTS (its first reply was lost) is delivered', async () => {
    const server = createServer();
    server.failNext('review', { status: 409, code: 'REVIEW_ALREADY_EXISTS' });
    queueReview('order-1');

    await offlineWriteQueue.flush();

    expect(queuedIds()).toEqual([]);
    // Nothing the user did is lost, so nothing is said or reported.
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

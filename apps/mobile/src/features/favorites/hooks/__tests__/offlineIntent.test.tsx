/**
 * A favourite lands as the state the user left the heart in.
 *
 * The backend only offers a toggle, and the offline queue used to replay one.
 * A toggle sent against a server state the app did not expect does the
 * opposite of what the user asked: two taps queued offline collapse into one
 * toggle, a retry after a lost reply flips it back, and a heart that went stale
 * flips the wrong way. Found on a device on 2026-10-23
 * (`.claude/work/offline-favourite-intent.md`).
 *
 * Real from the hook down to axios: useFavoriteToggle, useIsFavorite, the
 * offline queue and its handlers, favoritesService, reviewsService and
 * apiClient. Fake or mocked:
 *   - the server: an axios adapter holding one user's favourites and reviews
 *   - the network state, a flag; "reconnect" is the flush NetInfo would start
 *   - the shared query client (one instance, no retries), the session
 *     (SecureStorage, authRefresh, the auth selector), the store accessor,
 *     navigation, NetInfo, the logger and the toasts
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { AxiosError } from 'axios';
import React from 'react';
import Toast from 'react-native-toast-message';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { queryClient } from '@/lib/react-query/queryClient';
import { apiClient } from '@/services/apiClient';
import { registerOfflineHandlers } from '@/services/offlineHandlers';
import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { createMemoryStore } from '@/storage/keyValueStore';
import {
  installTestStorage,
  memoryStores,
  READY_HEALTH,
  recoveryHealth,
} from '@/test-utils/storageFixtures';

import { DeletedOfferCard } from '../../components/DeletedOfferCard';
import { favoriteKeys } from '../favoriteKeys';
import { useFavoriteToggle } from '../useFavoriteToggle';

import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

// The client the queue handler refreshes after a write lands. Mocked so the
// hook under test and the handler share one, with no retries or timers.
jest.mock('@/lib/react-query/queryClient', () => {
  const { QueryClient: Client } =
    jest.requireActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  return {
    queryClient: new Client({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    }),
  };
});

let mockOffline = false;
jest.mock('@/utils/offlineManager', () => ({
  offlineManager: { isOffline: () => mockOffline },
}));

jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn(), logError: jest.fn() },
}));
jest.mock('@/utils/toast', () => ({ showErrorToast: jest.fn() }));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    getAccessToken: jest.fn().mockResolvedValue('token'),
    clearAll: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('@/services/authRefresh', () => ({
  getInFlightRefresh: () => null,
  refreshTokenSafe: jest
    .fn()
    .mockResolvedValue({ success: false, isTokenRejected: false, isNetworkError: false }),
}));
jest.mock('@/store/storeAccessor', () => ({ getAppDispatch: () => jest.fn() }));
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ dispatch: jest.fn() }) }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn(), hide: jest.fn() }));
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) =>
    fn({ auth: { isAuthenticated: true, sessionExpiresAt: null, isRecoveringSession: false } }),
}));

const OFFER = '650000000000000000000001';
const OTHER_OFFER = '650000000000000000000002';
const USER = 'user-1';

// ─── The fake server ────────────────────────────────────────────────────────

type Route = 'ids' | 'check' | 'toggle' | 'review' | 'delete';

interface FakeServer {
  readonly favourites: Set<string>;
  /** Review bodies received, in order. */
  readonly reviews: unknown[];
  /** Every request, as `route itemId`. */
  readonly requests: string[];
  /** Toggles applied, including one whose reply was lost. */
  toggles: number;
  /** The next request to this route answers with this status, and the backend code if given. */
  failNext(route: Route, status: number, code?: string): void;
  /** The next toggle is applied, then the reply never arrives. */
  loseNextToggleReply(): void;
  /** Runs just before the next toggle is applied (another device). */
  beforeNextToggle(change: () => void): void;
  /** Holds the next request to this route until the returned function runs. */
  holdNext(route: Route): () => void;
  /**
   * Answers the next request to this route as the server is now, then holds
   * the reply until the returned function runs: a reply already on its way.
   */
  holdNextReply(route: Route): () => void;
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
  if (url.endsWith('/favorites/ids')) return { route: 'ids', itemId: '' };
  const check = /\/favorites\/check\/offer\/([^/]+)$/u.exec(url);
  if (check?.[1] !== undefined) return { route: 'check', itemId: check[1] };
  if (url.endsWith('/favorites/toggle')) {
    const body = JSON.parse(String(config.data)) as { itemId: string };
    return { route: 'toggle', itemId: body.itemId };
  }
  // DELETE /favorites/:favoriteId, by the favourite's own id (`fav-<offerId>` here).
  const removal = /\/favorites\/fav-([^/]+)$/u.exec(url);
  if (removal?.[1] !== undefined && config.method === 'delete') {
    return { route: 'delete', itemId: removal[1] };
  }
  if (url.endsWith('/reviews') && config.method === 'post') {
    const body = JSON.parse(String(config.data)) as { orderId: string };
    return { route: 'review', itemId: body.orderId };
  }
  throw new Error(`fake server: no route for ${config.method ?? ''} ${url}`);
}

function createServer(initial: readonly string[]): FakeServer {
  const failures = new Map<Route, { status: number; code: string | undefined }>();
  const holds = new Map<Route, Promise<void>>();
  const replyHolds = new Map<Route, Promise<void>>();
  let loseReply = false;

  const held = (into: Map<Route, Promise<void>>, route: Route): (() => void) => {
    let release!: () => void;
    into.set(
      route,
      new Promise<void>(resolve => {
        release = resolve;
      }),
    );
    return () => release();
  };
  let beforeToggle: (() => void) | undefined;

  const server: FakeServer = {
    favourites: new Set(initial),
    reviews: [],
    requests: [],
    toggles: 0,
    failNext: (route, status, code) => failures.set(route, { status, code }),
    loseNextToggleReply: () => {
      loseReply = true;
    },
    beforeNextToggle: change => {
      beforeToggle = change;
    },
    holdNext: route => held(holds, route),
    holdNextReply: route => held(replyHolds, route),
  };

  const adapter: AxiosAdapter = async config => {
    const { route, itemId } = routeOf(config);
    server.requests.push(`${route} ${itemId}`.trim());

    const hold = holds.get(route);
    if (hold) {
      holds.delete(route);
      await hold;
    }

    const failure = failures.get(route);
    if (failure !== undefined) {
      failures.delete(route);
      const { status, code } = failure;
      // The backend's error envelope when a code is given: what apiClient
      // passes on, raw, for a 4xx.
      const data = code === undefined ? {} : { status, code, message: 'Refusé', errorId: 'e-1' };
      const response: AxiosResponse = { data, status, statusText: '', headers: {}, config };
      throw new AxiosError(
        `Request failed with status code ${status}`,
        status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
        config,
        null,
        response,
      );
    }

    if (route === 'ids') {
      const reply = envelope(config, { ids: [...server.favourites] });
      const replyHold = replyHolds.get(route);
      if (replyHold) {
        replyHolds.delete(route);
        await replyHold;
      }
      return reply;
    }
    if (route === 'check') return envelope(config, { isFavorite: server.favourites.has(itemId) });
    if (route === 'review') {
      server.reviews.push(JSON.parse(String(config.data)));
      return envelope(config, { _id: 'review-1' });
    }
    if (route === 'delete') {
      server.favourites.delete(itemId);
      return envelope(config, null);
    }

    beforeToggle?.();
    beforeToggle = undefined;
    server.toggles += 1;
    const isFavorite = !server.favourites.has(itemId);
    if (isFavorite) server.favourites.add(itemId);
    else server.favourites.delete(itemId);

    if (loseReply) {
      loseReply = false;
      throw new AxiosError('Network Error', 'ERR_NETWORK', config);
    }
    return envelope(config, { isFavorite, message: 'ok' });
  };

  apiClient.defaults.adapter = adapter;
  return server;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const originalAdapter = apiClient.defaults.adapter;

function renderHeart(offerId: string = OFFER) {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient as QueryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useFavoriteToggle(offerId, 'Panier', 'img'), { wrapper });
}

type Heart = ReturnType<typeof renderHeart>;

/**
 * A tap on the heart, then the heart showing it: the next tap is on the heart
 * the user sees, as a person's would be, never on a render still in flight.
 */
async function tap(view: Heart): Promise<void> {
  const before = view.result.current.isFavorite;
  await act(async () => {
    await view.result.current.toggle();
  });
  await waitFor(() => expect(view.result.current.isFavorite).toBe(!before));
}

/** What reconnecting does: NetInfo reports online and the queue flushes. */
async function reconnect(): Promise<void> {
  mockOffline = false;
  await act(async () => {
    await offlineWriteQueue.flush();
  });
}

async function heartLoaded(view: Heart, isFavorite: boolean): Promise<void> {
  await waitFor(() => expect(view.result.current.isFavorite).toBe(isFavorite));
}

beforeAll(() => {
  registerOfflineHandlers();
});

beforeEach(() => {
  mockOffline = false;
  installTestStorage(READY_HEALTH, memoryStores({ app: createMemoryStore() }));
  offlineWriteQueue.setOwner(USER);
  queryClient.clear();
  jest.mocked(Toast.show).mockClear();
});

afterEach(() => {
  offlineWriteQueue.setOwner(null);
});

afterAll(() => {
  if (originalAdapter === undefined) delete apiClient.defaults.adapter;
  else apiClient.defaults.adapter = originalAdapter;
  queryClient.clear();
});

// ─── Scenarios ──────────────────────────────────────────────────────────────

describe('a favourite queued offline', () => {
  it('two taps that cancel out leave the favourite where it was, with no write', async () => {
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);

    mockOffline = true;
    await tap(view); // remove
    await tap(view); // add back
    await heartLoaded(view, true);

    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(true);
    expect(server.toggles).toBe(0);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('two taps from no favourite leave none', async () => {
    const server = createServer([]);
    const view = renderHeart();
    await heartLoaded(view, false);

    mockOffline = true;
    await tap(view); // add
    await tap(view); // remove

    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(false);
    expect(server.toggles).toBe(0);
  });

  it.each([
    ['a removal', [OFFER], false],
    ['an addition', [], true],
  ])('delivers %s once the network is back', async (_case, initial, expected) => {
    const server = createServer(initial);
    const view = renderHeart();
    await heartLoaded(view, !expected);

    mockOffline = true;
    await tap(view);
    expect(server.toggles).toBe(0);

    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(expected);
    expect(server.toggles).toBe(1);
    expect(offlineWriteQueue.peek()).toEqual([]);
    await heartLoaded(view, expected);
  });

  it('a retry after a lost reply does not flip the favourite back', async () => {
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);

    mockOffline = true;
    await tap(view); // remove

    server.loseNextToggleReply();
    await reconnect();
    // Applied on the server, but the app never heard: still queued.
    expect(server.favourites.has(OFFER)).toBe(false);
    expect(offlineWriteQueue.peek()).toHaveLength(1);

    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(false);
    expect(server.toggles).toBe(1);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('sends nothing when the server already holds what the user asked for', async () => {
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);

    mockOffline = true;
    await tap(view); // remove
    server.favourites.delete(OFFER); // removed on another device meanwhile

    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(false);
    expect(server.toggles).toBe(0);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('keeps the write when the server changes between the read and the toggle, then lands it', async () => {
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);

    mockOffline = true;
    await tap(view); // remove
    // Another device removes it after the read, so the toggle adds it back.
    server.beforeNextToggle(() => server.favourites.delete(OFFER));

    await reconnect();
    expect(offlineWriteQueue.peek()).toHaveLength(1);

    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(false);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it.each([
    ['the read', 'check' as const],
    ['the toggle', 'toggle' as const],
  ])('keeps the write when %s fails, and changes nothing', async (_case, route) => {
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);

    mockOffline = true;
    await tap(view); // remove

    server.failNext(route, 503);
    await reconnect();
    expect(server.favourites.has(OFFER)).toBe(true);
    expect(offlineWriteQueue.peek()).toHaveLength(1);

    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(false);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('replays an item an older build queued, which says nothing of intent, as one toggle', async () => {
    const server = createServer([OFFER]);
    offlineWriteQueue.enqueue({
      id: `FAVORITE_TOGGLE:${OFFER}`,
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: OFFER },
    });

    await reconnect();

    expect(server.toggles).toBe(1);
    expect(server.favourites.has(OFFER)).toBe(false);
    expect(server.requests).toEqual([`toggle ${OFFER}`]);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });
});

describe('the heart while a write is queued', () => {
  it('a refetch before the queue drains still shows what the user asked for', async () => {
    // On the device: the startup refetch reached the server (write not sent
    // yet) and put the favourite back on screen.
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);

    mockOffline = true;
    await tap(view); // remove

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: favoriteKeys.all });
    });

    // The cache, not the rendered heart: a render lagging behind would read
    // false here whatever the refetch returned.
    expect(server.requests.filter(r => r === 'ids')).toHaveLength(2);
    expect(queryClient.getQueryData(favoriteKeys.ids())).toEqual([]);
  });

  it('after the queue drains, shows what the server holds', async () => {
    // On the device: after the flush the button still offered "remove from
    // favourites", from the snapshot fetched before the write was sent.
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);
    offlineWriteQueue.enqueue({
      id: `FAVORITE_TOGGLE:${OFFER}`,
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: OFFER, isFavorite: false },
    });

    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(false);
    await waitFor(() => expect(queryClient.getQueryData(favoriteKeys.ids())).toEqual([]));
    await heartLoaded(view, false);
  });

  it('a tap online while a write is still queued wins over the queued one', async () => {
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);

    mockOffline = true;
    await tap(view); // remove, queued
    server.failNext('check', 503);
    await reconnect(); // the flush fails: still queued, and the app is online

    await tap(view); // add back, online
    await act(async () => {
      await offlineWriteQueue.flush();
    });

    expect(server.favourites.has(OFFER)).toBe(true);
    expect(offlineWriteQueue.peek()).toEqual([]);
    expect(view.result.current.isFavorite).toBe(true);
  });

  it('a tap during the replay of the same offer is delivered, not dropped', async () => {
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);

    mockOffline = true;
    await tap(view); // remove, queued
    mockOffline = false;

    const release = server.holdNext('check');
    let flushing!: Promise<void>;
    act(() => {
      flushing = offlineWriteQueue.flush();
    });
    await waitFor(() => expect(server.requests).toContain(`check ${OFFER}`));

    await tap(view); // add back while the removal is in flight
    release();
    await act(async () => {
      await flushing;
    });

    expect(server.favourites.has(OFFER)).toBe(true);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });
});

describe('what a queued write refreshes', () => {
  it('marks the Favorites tab list stale once a queued write lands', async () => {
    createServer([]);
    const list = favoriteKeys.infinite({});
    queryClient.setQueryData(list, { pages: [], pageParams: [] });
    offlineWriteQueue.enqueue({
      id: `FAVORITE_TOGGLE:${OFFER}`,
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: OFFER, isFavorite: true },
    });

    await reconnect();

    expect(queryClient.getQueryState(list)?.isInvalidated).toBe(true);
  });

  // The alerts row on OfferDetails reads this offer's own favourite. Its read
  // can land before the queued save and cache "not saved", hiding the row.
  it("marks the offer's own favourite (the alerts row's read) stale once a queued write lands", async () => {
    createServer([]);
    const check = favoriteKeys.check('offer', OFFER);
    queryClient.setQueryData(check, { isFavorite: false });
    offlineWriteQueue.enqueue({
      id: `FAVORITE_TOGGLE:${OFFER}`,
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: OFFER, isFavorite: true },
    });

    await reconnect();

    expect(queryClient.getQueryState(check)?.isInvalidated).toBe(true);
  });
});

describe('what a heart tap online refreshes', () => {
  it("marks the offer's own favourite (the alerts row's read) stale once the write settles", async () => {
    createServer([]);
    const view = renderHeart();
    await heartLoaded(view, false);
    const check = favoriteKeys.check('offer', OFFER);
    // A read that raced the save and answered "not saved".
    queryClient.setQueryData(check, { isFavorite: false });

    await tap(view);

    await waitFor(() => expect(queryClient.getQueryState(check)?.isInvalidated).toBe(true));
  });
});

describe('a reply that left before a queued write landed', () => {
  it('is not kept as fresh when its screen closed before it arrived', async () => {
    // A refetch starts, the screen closes (nothing watches the ids), the queued
    // write lands, then the reply, computed before it, arrives.
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);

    const release = server.holdNextReply('ids');
    act(() => {
      void queryClient.invalidateQueries({ queryKey: favoriteKeys.all });
    });
    await waitFor(() => expect(server.requests.filter(r => r === 'ids')).toHaveLength(2));
    view.unmount();

    offlineWriteQueue.enqueue({
      id: `FAVORITE_TOGGLE:${OFFER}`,
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: OFFER, isFavorite: false },
    });
    await reconnect();
    expect(server.favourites.has(OFFER)).toBe(false);
    release();
    await act(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
    });

    const reopened = renderHeart();
    await heartLoaded(reopened, false);
  });
});

describe('a review queued offline', () => {
  it('is sent as it was written once the network is back', async () => {
    const server = createServer([]);
    const review = { orderId: 'order-1', rating: 4, comment: 'Très bon' };
    offlineWriteQueue.enqueue({
      id: 'REVIEW_SUBMIT:order-1',
      type: 'REVIEW_SUBMIT',
      payload: review as never,
    });

    await reconnect();

    expect(server.reviews).toEqual([review]);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('stays queued when the send fails', async () => {
    const server = createServer([]);
    server.failNext('review', 503);
    offlineWriteQueue.enqueue({
      id: 'REVIEW_SUBMIT:order-1',
      type: 'REVIEW_SUBMIT',
      payload: { orderId: 'order-1', rating: 4 } as never,
    });

    await reconnect();

    expect(server.reviews).toEqual([]);
    expect(offlineWriteQueue.peek()).toHaveLength(1);
  });
});

describe('a tap online with nothing queued', () => {
  it('adds a favourite with one toggle and says it was saved', async () => {
    const server = createServer([]);
    const view = renderHeart();
    await heartLoaded(view, false);

    await tap(view);

    expect(server.favourites.has(OFFER)).toBe(true);
    expect(server.toggles).toBe(1);
    expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('does what the heart showed when the server changed on another device', async () => {
    // The heart loaded empty; another device then added the favourite. A
    // toggle would remove it, the opposite of the tap.
    const server = createServer([]);
    const view = renderHeart();
    await heartLoaded(view, false);
    server.favourites.add(OFFER);

    await tap(view);

    expect(server.favourites.has(OFFER)).toBe(true);
    expect(server.toggles).toBe(0);
  });

  it('two hearts on one offer: the last tap wins', async () => {
    // The card's heart and the details screen's, each with its own mutation.
    const server = createServer([]);
    const card = renderHeart();
    const details = renderHeart();
    await heartLoaded(card, false);

    const release = server.holdNext('check');
    let adding!: Promise<void>;
    act(() => {
      adding = card.result.current.toggle();
    });
    await heartLoaded(details, true);
    let removing!: Promise<void>;
    act(() => {
      removing = details.result.current.toggle(); // while the add is in flight
    });
    release();
    await act(async () => {
      await Promise.all([adding, removing]);
    });

    expect(server.favourites.has(OFFER)).toBe(false);
    await heartLoaded(card, false);
  });

  it('a failed write puts back its own offer and leaves another one changed meanwhile', async () => {
    const server = createServer([]);
    const first = renderHeart(OFFER);
    const second = renderHeart(OTHER_OFFER);
    await heartLoaded(first, false);

    const release = server.holdNext('check');
    let failing!: Promise<void>;
    act(() => {
      failing = first.result.current.toggle();
    });
    await tap(second); // lands while the first is still in flight
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    server.failNext('toggle', 503); // the first one's, the only toggle left
    server.holdNext('ids'); // the refetch after the failure never lands here
    release();
    await act(async () => {
      await failing;
    });

    expect(queryClient.getQueryData(favoriteKeys.ids())).toEqual([OTHER_OFFER]);
  });

  it('a refetch while the write runs keeps the heart the user set', async () => {
    // Another offer's queued write landing refetches the ids mid-request.
    const server = createServer([]);
    const view = renderHeart();
    await heartLoaded(view, false);

    const release = server.holdNext('toggle');
    let adding!: Promise<void>;
    act(() => {
      adding = view.result.current.toggle();
    });
    await waitFor(() => expect(server.requests).toContain(`toggle ${OFFER}`));

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: favoriteKeys.all });
    });
    expect(server.requests.filter(r => r === 'ids')).toHaveLength(2);
    expect(queryClient.getQueryData(favoriteKeys.ids())).toEqual([OFFER]);

    release();
    await act(async () => {
      await adding;
    });
    expect(server.favourites.has(OFFER)).toBe(true);
  });
});

describe('after a write has landed', () => {
  it('shows what the server holds again, not the state that write set', async () => {
    const server = createServer([]);
    const view = renderHeart();
    await heartLoaded(view, false);
    await tap(view); // add, online
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    server.favourites.delete(OFFER); // removed on another device
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: favoriteKeys.all });
    });

    expect(queryClient.getQueryData(favoriteKeys.ids())).toEqual([]);
  });
});

describe('before the favourites have loaded', () => {
  it('shows an offline tap, and marks it stale so the rest is fetched', async () => {
    const server = createServer([OTHER_OFFER]);
    server.failNext('ids', 503);
    const view = renderHeart();
    await waitFor(() =>
      expect(queryClient.getQueryState(favoriteKeys.ids())?.status).toBe('error'),
    );

    mockOffline = true;
    await tap(view);

    expect(queryClient.getQueryData(favoriteKeys.ids())).toEqual([OFFER]);
    expect(queryClient.getQueryState(favoriteKeys.ids())?.isInvalidated).toBe(true);
  });
});

describe('writes queued by another account', () => {
  it('are neither shown nor sent, and go out when that account signs in again', async () => {
    const server = createServer([]);
    offlineWriteQueue.enqueue({
      id: `FAVORITE_TOGGLE:${OFFER}`,
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: OFFER, isFavorite: true },
    });

    offlineWriteQueue.setOwner('user-2');
    renderHeart();
    await waitFor(() =>
      expect(queryClient.getQueryState(favoriteKeys.ids())?.status).toBe('success'),
    );
    expect(queryClient.getQueryData(favoriteKeys.ids())).toEqual([]);
    await reconnect();
    expect(server.toggles).toBe(0);
    expect(offlineWriteQueue.peek()).toHaveLength(1);

    await act(async () => {
      offlineWriteQueue.setOwner(USER);
      await offlineWriteQueue.flush();
    });
    expect(server.favourites.has(OFFER)).toBe(true);
    expect(offlineWriteQueue.peek()).toEqual([]);
  });

  it('a signed-out app sends nothing and keeps what is queued', async () => {
    const server = createServer([]);
    offlineWriteQueue.enqueue({
      id: `FAVORITE_TOGGLE:${OFFER}`,
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: OFFER, isFavorite: true },
    });

    offlineWriteQueue.setOwner(null);
    await reconnect();

    expect(server.requests).toEqual([]);
    expect(offlineWriteQueue.peek()).toHaveLength(1);
  });
});

describe('while storage is locked (recovery)', () => {
  /** Queued in an earlier session, on the encrypted store, and never sent. */
  function queuedEarlier(
    intents: readonly (readonly [string, boolean])[],
  ): ReturnType<typeof createMemoryStore> {
    const disk = createMemoryStore();
    installTestStorage(READY_HEALTH, memoryStores({ app: disk }));
    for (const [offerId, isFavorite] of intents) {
      offlineWriteQueue.enqueue({
        id: `FAVORITE_TOGGLE:${offerId}`,
        type: 'FAVORITE_TOGGLE',
        payload: { favoriteType: 'offer', offerId, isFavorite },
      });
    }
    return disk;
  }

  /** This launch cannot open the encrypted store: the session runs on memory. */
  const lock = () =>
    installTestStorage(recoveryHealth('secure-storage-unavailable'), memoryStores());

  /** Try again (or the foreground retry) opens it. */
  const unlock = (disk: ReturnType<typeof createMemoryStore>) =>
    installTestStorage(READY_HEALTH, memoryStores({ app: disk }));

  it('online taps while locked are not undone by the older intent once storage opens', async () => {
    const server = createServer([OFFER]);
    const disk = queuedEarlier([[OFFER, false]]); // removed offline earlier, never sent
    lock();

    const view = renderHeart();
    await heartLoaded(view, true); // the locked queue cannot be read: the server's state
    await tap(view); // remove, online
    await tap(view); // add back, online
    await act(async () => {
      await offlineWriteQueue.flush();
    });
    expect(server.favourites.has(OFFER)).toBe(true);

    unlock(disk);
    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(true);
    expect(offlineWriteQueue.peek()).toEqual([]);
    await heartLoaded(view, true);
  });

  it('an offline tap while locked is kept, and sent after unlock in place of the older one', async () => {
    const server = createServer([OFFER]);
    // Removed and added offline earlier, never sent.
    const disk = queuedEarlier([
      [OFFER, false],
      [OTHER_OFFER, true],
    ]);
    lock();

    const view = renderHeart();
    await heartLoaded(view, true);
    mockOffline = true;
    await tap(view); // remove
    await tap(view); // add back: the user's latest word on this offer

    unlock(disk);
    await reconnect();

    expect(server.favourites.has(OFFER)).toBe(true);
    expect(server.favourites.has(OTHER_OFFER)).toBe(true); // the other side, kept
    expect(server.toggles).toBe(1); // OTHER_OFFER's only
    expect(offlineWriteQueue.peek()).toEqual([]);
    await heartLoaded(view, true);
  });
});

describe('a tap online on an offer deleted meanwhile', () => {
  // Seeded under the keys the offer lists use (useOffers, useNearbyOffers):
  // cards still showing the deleted offer.
  const OFFERS_LIST = ['offers', 'list', {}, null] as const;
  const NEARBY_LIST = ['nearbyOffers', 'offers', null] as const;

  it.each(['OFFER_NOT_FOUND', 'ESTABLISHMENT_NOT_FOUND'])(
    'answered 404 %s: says it is no longer available, puts the heart back, refreshes the lists',
    async code => {
      const server = createServer([]);
      const view = renderHeart();
      await heartLoaded(view, false);
      queryClient.setQueryData(OFFERS_LIST, { offers: [] });
      queryClient.setQueryData(NEARBY_LIST, []);
      server.failNext('toggle', 404, code);

      await act(async () => {
        await view.result.current.toggle();
      });

      await heartLoaded(view, false);
      expect(server.favourites.has(OFFER)).toBe(false);
      expect(Toast.show).toHaveBeenCalledTimes(1);
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          text1: en.favorites.offerGone,
          text2: en.favorites.offerGoneHint,
          autoHide: false,
        }),
      );
      expect(queryClient.getQueryState(OFFERS_LIST)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(NEARBY_LIST)?.isInvalidated).toBe(true);
    },
  );

  it('a 404 with another code still says the update failed', async () => {
    const server = createServer([]);
    const view = renderHeart();
    await heartLoaded(view, false);
    server.failNext('toggle', 404, 'FAVORITE_NOT_FOUND');

    await act(async () => {
      await view.result.current.toggle();
    });

    await heartLoaded(view, false);
    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', text1: en.favorites.failedToUpdate }),
    );
  });
});

describe("removing a deleted offer's favourite (the Favorites list)", () => {
  it('with an add still queued for it, leaves no favourite once the queue drains', async () => {
    const server = createServer([OFFER]);
    const view = renderHeart();
    await heartLoaded(view, true);
    // Offline: removed, then added back. Online, its replay fails (503), so
    // the add waits in the queue for the next flush.
    mockOffline = true;
    await tap(view);
    await tap(view);
    server.failNext('check', 503);
    await reconnect();
    expect(offlineWriteQueue.pending('FAVORITE_TOGGLE')).toHaveLength(1);

    // The offer was deleted; the Favorites list shows its card with "Remove".
    const card = render(
      <QueryClientProvider client={queryClient as QueryClient}>
        <ThemeProvider>
          <DeletedOfferCard offerId={OFFER} />
        </ThemeProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      fireEvent.press(card.getByText(en.favorites.removeFromFavorites));
    });
    await reconnect(); // the next flush

    expect(server.favourites.has(OFFER)).toBe(false);
    expect(offlineWriteQueue.peek()).toEqual([]);
    // One writer per offer: the removal replaced the queued add instead of
    // racing it with a DELETE of its own.
    expect(server.requests.filter(r => r.startsWith('delete'))).toEqual([]);
  });
});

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
 * Everything real from the hook down to axios: useFavoriteToggle, useIsFavorite,
 * the offline queue and its handlers, favoritesService and apiClient. Only the
 * server is fake, an axios adapter holding one user's favourites, and the
 * network state is a flag.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AxiosError } from 'axios';
import React from 'react';

import { queryClient } from '@/lib/react-query/queryClient';
import { apiClient } from '@/services/apiClient';
import { registerOfflineHandlers } from '@/services/offlineHandlers';
import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { createMemoryStore } from '@/storage/keyValueStore';
import { installTestStorage, memoryStores, READY_HEALTH } from '@/test-utils/storageFixtures';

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

// ─── The fake server ────────────────────────────────────────────────────────

type Route = 'ids' | 'check' | 'toggle';

interface FakeServer {
  readonly favourites: Set<string>;
  /** Every request, as `route itemId`. */
  readonly requests: string[];
  /** Toggles applied, including one whose reply was lost. */
  toggles: number;
  /** The next request to this route answers with this status. */
  failNext(route: Route, status: number): void;
  /** The next toggle is applied, then the reply never arrives. */
  loseNextToggleReply(): void;
  /** Runs just before the next toggle is applied (another device). */
  beforeNextToggle(change: () => void): void;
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
  if (url.endsWith('/favorites/ids')) return { route: 'ids', itemId: '' };
  const check = /\/favorites\/check\/offer\/([^/]+)$/u.exec(url);
  if (check?.[1] !== undefined) return { route: 'check', itemId: check[1] };
  if (url.endsWith('/favorites/toggle')) {
    const body = JSON.parse(String(config.data)) as { itemId: string };
    return { route: 'toggle', itemId: body.itemId };
  }
  throw new Error(`fake server: no route for ${config.method ?? ''} ${url}`);
}

function createServer(initial: readonly string[]): FakeServer {
  const failures = new Map<Route, number>();
  const holds = new Map<Route, Promise<void>>();
  let loseReply = false;
  let beforeToggle: (() => void) | undefined;

  const server: FakeServer = {
    favourites: new Set(initial),
    requests: [],
    toggles: 0,
    failNext: (route, status) => failures.set(route, status),
    loseNextToggleReply: () => {
      loseReply = true;
    },
    beforeNextToggle: change => {
      beforeToggle = change;
    },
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
    server.requests.push(`${route} ${itemId}`.trim());

    const hold = holds.get(route);
    if (hold) {
      holds.delete(route);
      await hold;
    }

    const status = failures.get(route);
    if (status !== undefined) {
      failures.delete(route);
      const response: AxiosResponse = { data: {}, status, statusText: '', headers: {}, config };
      throw new AxiosError(
        `Request failed with status code ${status}`,
        'ERR_BAD_RESPONSE',
        config,
        null,
        response,
      );
    }

    if (route === 'ids') return envelope(config, { ids: [...server.favourites] });
    if (route === 'check') return envelope(config, { isFavorite: server.favourites.has(itemId) });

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

function renderHeart() {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient as QueryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useFavoriteToggle(OFFER, 'Panier', 'img'), { wrapper });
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
  queryClient.clear();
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

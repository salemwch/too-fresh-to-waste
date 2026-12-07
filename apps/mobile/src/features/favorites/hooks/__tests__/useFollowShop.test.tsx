/**
 * useFollowShop - "Follow shop", a favourite of type ESTABLISHMENT (owner
 * decision 2026-12-07). Following is what brings the shop's "Price reduced"
 * notice, so a follow must reach the server as `establishment` + the shop's id.
 *
 * Real from the hook down to the HTTP call: useFollowShop, useFavoriteWrite,
 * favoritesService. Fake: the favourites routes (`fakeFavoritesApi`). Mocked:
 * the offline queue (its own suites run it for real), the network flag, the
 * session, the consent sheet's signal, navigation, toasts and the logger.
 *
 * Pinned, as the offer heart's (useFavoriteToggle.test) are:
 *   1. the control flips before the request answers, and back on a failure,
 *      with a translated toast that stays
 *   2. offline, the follow is queued as `establishment`, never sent
 *   3. signed out, nothing is read, an offline tap is refused and said, an
 *      online one is rolled back
 *   4. a follow saved online raises the consent sheet's signal once; an
 *      unfollow, an offline follow and a failed one never do
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';
import Toast from 'react-native-toast-message';

import { NEARBY_OFFERS_QUERY_ROOT } from '@/features/offers/hooks/offerQueryRoots';
import en from '@/i18n/locales/en.json';
import {
  failNextToggle,
  fakeFavoritesServer,
  holdNextToggle,
  resetFavoritesServer,
} from '@/test-utils/fakeFavoritesApi';

import { FavoriteType } from '../../types';
import { favoriteKeys } from '../favoriteKeys';

jest.mock(
  '@/services/apiClient',
  () =>
    jest.requireActual<typeof import('@/test-utils/fakeFavoritesApi')>(
      '@/test-utils/fakeFavoritesApi',
    ).apiClientModule,
);

const mockEnqueue = jest.fn((..._args: unknown[]): string => 'queued');
const mockMustQueue = jest.fn((_id: string) => false);
const mockFlush = jest.fn(() => Promise.resolve());
const mockPending = jest.fn((): unknown[] => []);
jest.mock('@/services/OfflineWriteQueue', () => ({
  offlineWriteQueue: {
    enqueue: (...a: unknown[]) => mockEnqueue(...a),
    mustQueue: (id: string) => mockMustQueue(id),
    flush: () => mockFlush(),
    pending: () => mockPending(),
  },
}));

const mockIsOffline = jest.fn(() => false);
jest.mock('@/utils/offlineManager', () => ({
  offlineManager: { isOffline: () => mockIsOffline() },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockConsentRequest = jest.fn();
jest.mock('@/features/notifications/services/favoriteBackPrompt', () => ({
  favoriteBackPrompt: { request: (...a: unknown[]) => mockConsentRequest(...a) },
}));

jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ dispatch: jest.fn() }) }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn(), hide: jest.fn() }));

let mockSignedIn = true;
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) =>
    fn({
      auth: { isAuthenticated: mockSignedIn, sessionExpiresAt: null, isRecoveringSession: false },
    }),
}));

import { useFollowShop } from '../useFollowShop';

const SHOP = '650000000000000000000abc';
const HELD = `establishment:${SHOP}`;
const BUTTON = { current: null };
const copy = en.favorites.followShop;

const clients: QueryClient[] = [];

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(queryClient);
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = renderHook(() => useFollowShop(SHOP, 'Boulangerie Messadine', undefined, BUTTON), {
    wrapper,
  });
  return { ...view, queryClient };
}

/** The shop's answer loaded, as the control shows it. */
async function loaded(view: ReturnType<typeof setup>, isFollowing: boolean) {
  await waitFor(() => expect(fakeFavoritesServer.checks).toContain(HELD));
  await waitFor(() => expect(view.result.current.isFollowing).toBe(isFollowing));
}

async function tap(view: ReturnType<typeof setup>) {
  await act(async () => {
    await view.result.current.toggle();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  resetFavoritesServer();
  mockSignedIn = true;
  mockIsOffline.mockReturnValue(false);
  mockMustQueue.mockReturnValue(false);
  mockEnqueue.mockReturnValue('queued');
  mockPending.mockReturnValue([]);
});

afterEach(() => {
  for (const c of clients) {
    void c.cancelQueries();
    c.clear();
  }
  clients.length = 0;
});

describe('following and unfollowing online', () => {
  it('follows: one toggle of type establishment for this shop, and the server holds it', async () => {
    const view = setup();
    await loaded(view, false);

    await tap(view);

    expect(fakeFavoritesServer.toggles).toEqual([
      { type: FavoriteType.ESTABLISHMENT, itemId: SHOP },
    ]);
    expect(fakeFavoritesServer.held.has(HELD)).toBe(true);
    await waitFor(() => expect(view.result.current.isFollowing).toBe(true));
  });

  it('unfollows a followed shop the same way', async () => {
    resetFavoritesServer([HELD]);
    const view = setup();
    await loaded(view, true);

    await tap(view);

    expect(fakeFavoritesServer.toggles).toEqual([
      { type: FavoriteType.ESTABLISHMENT, itemId: SHOP },
    ]);
    expect(fakeFavoritesServer.held.has(HELD)).toBe(false);
    await waitFor(() => expect(view.result.current.isFollowing).toBe(false));
  });

  it('shows "Following" before the server answers, and ignores a second tap meanwhile', async () => {
    const view = setup();
    await loaded(view, false);
    const release = holdNextToggle();

    let first!: Promise<void>;
    act(() => {
      first = view.result.current.toggle();
    });
    await waitFor(() => expect(view.result.current.isFollowing).toBe(true));
    expect(view.result.current.isLoading).toBe(true);

    await act(async () => {
      await view.result.current.toggle();
    });
    expect(fakeFavoritesServer.toggles).toHaveLength(1);

    release();
    await act(async () => {
      await first;
    });
    expect(view.result.current.isFollowing).toBe(true);
  });

  it('says nothing of a follow in a toast: the control says it', async () => {
    const view = setup();
    await loaded(view, false);

    await tap(view);

    expect(Toast.show).not.toHaveBeenCalled();
  });
});

describe('a failed write', () => {
  it('puts the control back and says so in one translated toast that stays', async () => {
    failNextToggle(500);
    const view = setup();
    await loaded(view, false);

    await tap(view);

    await waitFor(() => expect(view.result.current.isFollowing).toBe(false));
    expect(Toast.show).toHaveBeenCalledTimes(1);
    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        text1: copy.failed,
        text2: en.favorites.checkConnection,
        autoHide: false,
      }),
    );
  });

  it('a failed unfollow leaves the shop followed', async () => {
    resetFavoritesServer([HELD]);
    failNextToggle(500);
    const view = setup();
    await loaded(view, true);

    await tap(view);

    await waitFor(() => expect(view.result.current.isFollowing).toBe(true));
    expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ text1: copy.failed }));
  });

  it('a shop removed meanwhile is said to be gone, not a connection failure', async () => {
    failNextToggle(404, 'ESTABLISHMENT_NOT_FOUND');
    const view = setup();
    await loaded(view, false);
    const invalidate = jest.spyOn(view.queryClient, 'invalidateQueries');

    await tap(view);

    await waitFor(() => expect(view.result.current.isFollowing).toBe(false));
    expect(Toast.show).toHaveBeenCalledTimes(1);
    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', text1: copy.gone, text2: copy.goneHint }),
    );
    // The map's pins are refetched: the shop may still be one.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: NEARBY_OFFERS_QUERY_ROOT });
  });
});

describe('offline', () => {
  it.each([
    ['a follow', false, true, copy.followed],
    ['an unfollow', true, false, copy.unfollowed],
  ])(
    'queues %s as an establishment favourite, sends nothing, and says it will sync',
    async (_c, held, next, said) => {
      if (held) resetFavoritesServer([HELD]);
      const view = setup();
      await loaded(view, held);
      mockIsOffline.mockReturnValue(true);

      await tap(view);

      expect(fakeFavoritesServer.toggles).toEqual([]);
      expect(mockEnqueue).toHaveBeenCalledWith({
        id: `FAVORITE_TOGGLE:${SHOP}`,
        type: 'FAVORITE_TOGGLE',
        payload: {
          favoriteType: FavoriteType.ESTABLISHMENT,
          offerId: SHOP,
          offerName: 'Boulangerie Messadine',
          isFavorite: next,
        },
      });
      // The cache is patched in the tap; React Query tells the hook a tick later.
      await waitFor(() => expect(view.result.current.isFollowing).toBe(next));
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'info',
          text1: said,
          text2: en.favorites.willSyncOnline,
        }),
      );
    },
  );

  it('shows a queued follow over a server answer fetched before it lands', async () => {
    mockPending.mockReturnValue([
      {
        id: `FAVORITE_TOGGLE:${SHOP}`,
        type: 'FAVORITE_TOGGLE',
        payload: { favoriteType: FavoriteType.ESTABLISHMENT, offerId: SHOP, isFavorite: true },
      },
    ]);
    const view = setup();

    await loaded(view, true);
  });

  it('a queued offer favourite with the same id does not count as a follow', async () => {
    mockPending.mockReturnValue([
      {
        id: `FAVORITE_TOGGLE:${SHOP}`,
        type: 'FAVORITE_TOGGLE',
        payload: { favoriteType: FavoriteType.OFFER, offerId: SHOP, isFavorite: true },
      },
    ]);
    const view = setup();

    const key = favoriteKeys.check(FavoriteType.ESTABLISHMENT, SHOP);
    await waitFor(() => expect(view.queryClient.getQueryState(key)?.status).toBe('success'));
    expect(view.queryClient.getQueryData(key)).toEqual({ isFavorite: false });
    expect(view.result.current.isFollowing).toBe(false);
  });
});

describe('signed out', () => {
  it('reads nothing and shows "Follow shop"', async () => {
    mockSignedIn = false;
    const view = setup();
    await act(async () => undefined);

    expect(fakeFavoritesServer.checks).toEqual([]);
    expect(view.result.current.isFollowing).toBe(false);
  });

  it('offline, the queue keeps nothing: the control stays and the user is told', async () => {
    mockSignedIn = false;
    mockIsOffline.mockReturnValue(true);
    mockEnqueue.mockReturnValueOnce('not-saved');
    const view = setup();

    await tap(view);

    expect(view.result.current.isFollowing).toBe(false);
    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        text1: en.favorites.offlineNotSaved,
        text2: en.favorites.offlineNotSavedHint,
        autoHide: false,
      }),
    );
    expect(mockConsentRequest).not.toHaveBeenCalled();
  });

  it('online, the refused write is rolled back and said', async () => {
    mockSignedIn = false;
    failNextToggle(401);
    const view = setup();

    await tap(view);

    await waitFor(() => expect(view.result.current.isFollowing).toBe(false));
    expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ text1: copy.failed }));
    expect(mockConsentRequest).not.toHaveBeenCalled();
  });
});

describe("the consent sheet's signal", () => {
  it('is raised once after a follow is saved online, naming the control', async () => {
    const view = setup();
    await loaded(view, false);

    await tap(view);

    expect(mockConsentRequest).toHaveBeenCalledTimes(1);
    expect(mockConsentRequest).toHaveBeenCalledWith(BUTTON);
  });

  it('is raised once for a follow that goes through the queue online', async () => {
    mockMustQueue.mockImplementation(id => id === `FAVORITE_TOGGLE:${SHOP}`);
    const view = setup();
    await loaded(view, false);

    await tap(view);

    expect(mockFlush).toHaveBeenCalledTimes(1);
    expect(mockConsentRequest).toHaveBeenCalledTimes(1);
    expect(mockConsentRequest).toHaveBeenCalledWith(BUTTON);
  });

  it('is not raised for an unfollow, online or through the queue', async () => {
    resetFavoritesServer([HELD]);
    const online = setup();
    await loaded(online, true);
    await tap(online);

    mockMustQueue.mockImplementation(id => id === `FAVORITE_TOGGLE:${SHOP}`);
    resetFavoritesServer([HELD]);
    const queued = setup();
    await loaded(queued, true);
    await tap(queued);

    expect(mockEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ isFavorite: false }) }),
    );
    expect(mockConsentRequest).not.toHaveBeenCalled();
  });

  it('is not raised for an offline follow', async () => {
    const view = setup();
    await loaded(view, false);
    mockIsOffline.mockReturnValue(true);

    await tap(view);

    expect(mockEnqueue).toHaveBeenCalled();
    expect(mockConsentRequest).not.toHaveBeenCalled();
  });

  it('is not raised when the follow fails', async () => {
    failNextToggle(500);
    const view = setup();
    await loaded(view, false);

    await tap(view);

    expect(mockConsentRequest).not.toHaveBeenCalled();
  });
});

describe('the cache it writes', () => {
  it("is the shop's own favourite check, not the offer ids", async () => {
    const view = setup();
    await loaded(view, false);

    await tap(view);

    expect(view.queryClient.getQueryData(favoriteKeys.ids())).toBeUndefined();
    expect(
      view.queryClient.getQueryData(favoriteKeys.check(FavoriteType.ESTABLISHMENT, SHOP)),
    ).toEqual(expect.objectContaining({ isFavorite: true }));
  });
});

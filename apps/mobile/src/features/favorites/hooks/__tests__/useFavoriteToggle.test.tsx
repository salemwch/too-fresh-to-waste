/**
 * useFavoriteToggle — the optimistic contract
 *
 * These guarantees used to live in `favoritesSlice` and were verified only by
 * inspection. They now live in React Query's mutation lifecycle, so they are
 * pinned here:
 *
 *   1. the heart flips before the request resolves
 *   2. it goes back if the request fails, for this offer only
 *   3. a second tap on this heart waits for the first
 *   4. offline taps are queued and never sent
 *   5. a write sets the state the heart now shows, never a toggle
 *   6. while the offer has a write queued, the queue stays its only writer
 *   7. an addition that is kept says so; a refused one says why
 *
 * (4) is the one that made this migration non-trivial: the optimistic patch has
 * to survive a cold start until the write queue drains, which is why the
 * favourites query is on the persister allowlist. offlineIntent.test.tsx runs
 * the real queue, handlers and service against a fake server; here they are
 * mocks, to pin the hook alone.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, act, waitFor } from '@testing-library/react-native';
import React from 'react';
import Toast from 'react-native-toast-message';

import en from '@/i18n/locales/en.json';

import { FavoriteType } from '../../types';

import { favoriteKeys } from '../favoriteKeys';

const mockSetFavorite = jest.fn();
const mockGetFavoriteIds = jest.fn();
jest.mock('../../services', () => ({
  favoritesService: {
    setFavorite: (...args: unknown[]) => mockSetFavorite(...args),
    getFavoriteIds: () => mockGetFavoriteIds(),
    favoritesBeingSet: () => new Map(),
  },
}));

// enqueue says whether the item was kept, and when not, why (the queue is full).
const mockEnqueue = jest.fn((..._args: unknown[]): string => 'queued');
const mockMustQueue = jest.fn((_id: string) => false);
const mockFlush = jest.fn(() => Promise.resolve());
jest.mock('@/services/OfflineWriteQueue', () => ({
  offlineWriteQueue: {
    enqueue: (...a: unknown[]) => mockEnqueue(...a),
    mustQueue: (id: string) => mockMustQueue(id),
    flush: () => mockFlush(),
    pending: () => [],
  },
}));

const mockIsOffline = jest.fn(() => false);
jest.mock('@/utils/offlineManager', () => ({
  offlineManager: { isOffline: () => mockIsOffline() },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// The first-save consent sheet's signal (FavoriteBackConsentHost decides whether to ask).
const mockConsentRequest = jest.fn();
jest.mock('@/features/notifications/services/favoriteBackPrompt', () => ({
  favoriteBackPrompt: { request: (...a: unknown[]) => mockConsentRequest(...a) },
}));

jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ dispatch: jest.fn() }) }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn(), hide: jest.fn() }));

// The read hook is exercised separately; here we only need its value to come
// from the same cache the mutation patches.
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) =>
    fn({ auth: { isAuthenticated: true, sessionExpiresAt: null } }),
}));

import { useFavoriteToggle } from '../useFavoriteToggle';

const OFFER = 'offer-1';

/** `seedIds: null` leaves the ids unloaded, as before the first fetch lands. */
function setup(seedIds: string[] | null = []) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  createdClients.push(queryClient);
  if (seedIds !== null) queryClient.setQueryData(favoriteKeys.ids(), seedIds);

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  const view = renderHook(() => useFavoriteToggle(OFFER, 'Bag', 'img', HEART), { wrapper });
  return { ...view, queryClient };
}

/** The heart that toggles: the consent sheet sends focus back to it. */
const HEART = { current: null };

/** Clients created per test, torn down so their timers do not outlive the run. */
const createdClients: QueryClient[] = [];

const idsIn = (qc: QueryClient) => qc.getQueryData<readonly string[]>(favoriteKeys.ids()) ?? [];

describe('useFavoriteToggle', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsOffline.mockReturnValue(false);
    mockSetFavorite.mockResolvedValue(undefined);
    mockMustQueue.mockReturnValue(false);
    mockGetFavoriteIds.mockResolvedValue({ ids: [] });
  });

  afterEach(() => {
    createdClients.forEach(c => {
      c.cancelQueries();
      c.clear();
    });
    createdClients.length = 0;
  });

  describe('optimistic update', () => {
    it('adds the id to the cache before the request resolves', async () => {
      let release!: () => void;
      mockSetFavorite.mockReturnValue(
        new Promise<void>(resolve => {
          release = resolve;
        }),
      );

      const { result, queryClient } = setup([]);
      void act(() => {
        void result.current.toggle();
      });

      // Patched while the request is still in flight — the whole point.
      await waitFor(() => expect(idsIn(queryClient)).toContain(OFFER));

      release();
    });

    it('removes the id when toggling an existing favourite', async () => {
      const { result, queryClient } = setup([OFFER]);

      await act(async () => {
        await result.current.toggle();
      });

      await waitFor(() => expect(idsIn(queryClient)).not.toContain(OFFER));
    });

    it.each([
      ['adding', [], true],
      ['removing', [OFFER], false],
    ])('asks the server for the state the heart now shows when %s', async (_case, seed, next) => {
      const { result } = setup(seed);

      await act(async () => {
        await result.current.toggle();
      });

      expect(mockSetFavorite).toHaveBeenCalledWith('offer', OFFER, next, 'Bag', 'img');
    });

    it('reports isFavorite from the same cache it patches', async () => {
      const { result } = setup([OFFER]);
      await waitFor(() => expect(result.current.isFavorite).toBe(true));
    });
  });

  describe('rollback', () => {
    it('puts the offer back as it was when the request fails', async () => {
      mockSetFavorite.mockRejectedValue(new Error('network'));
      // The write failed, so the server still holds the original list — the
      // refetch that onSettled triggers must agree with the rollback.
      const seed = ['other-offer'];
      mockGetFavoriteIds.mockResolvedValue({ ids: seed });
      const { result, queryClient } = setup(seed);

      await act(async () => {
        await result.current.toggle();
      });

      await waitFor(() => expect(idsIn(queryClient)).toEqual(seed));
    });

    it('leaves another offer changed while the request ran as it is', async () => {
      // A snapshot of the whole set, restored, would undo that other change.
      let fail!: (error: Error) => void;
      mockSetFavorite.mockReturnValue(
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
      );
      mockGetFavoriteIds.mockReturnValue(new Promise(() => undefined)); // no refetch lands
      const { result, queryClient } = setup(['other-offer']);

      let toggling!: Promise<void>;
      act(() => {
        toggling = result.current.toggle();
      });
      await waitFor(() => expect(idsIn(queryClient)).toContain(OFFER));
      act(() => {
        queryClient.setQueryData<readonly string[]>(favoriteKeys.ids(), ids => [
          ...(ids ?? []),
          'third-offer',
        ]);
      });

      fail(new Error('network'));
      await act(async () => {
        await toggling;
      });

      expect(idsIn(queryClient)).toEqual(['other-offer', 'third-offer']);
    });

    it('says the update failed in a toast that stays until it is closed', async () => {
      mockSetFavorite.mockRejectedValue(new Error('network'));
      const { result } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(Toast.show).toHaveBeenCalledTimes(1);
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          text1: en.favorites.failedToUpdate,
          autoHide: false,
        }),
      );
    });

    it('does not throw out of toggle when the request fails', async () => {
      mockSetFavorite.mockRejectedValue(new Error('network'));
      const { result } = setup([]);

      await expect(
        act(async () => {
          await result.current.toggle();
        }),
      ).resolves.not.toThrow();
    });
  });

  describe('offline', () => {
    it('queues the write and never calls the API', async () => {
      mockIsOffline.mockReturnValue(true);
      const { result, queryClient } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(mockSetFavorite).not.toHaveBeenCalled();
      expect(mockEnqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          id: `FAVORITE_TOGGLE:${OFFER}`,
          type: 'FAVORITE_TOGGLE',
          payload: expect.objectContaining({ offerId: OFFER, isFavorite: true }),
        }),
      );
      expect(mockFlush).not.toHaveBeenCalled();
      // The cache is still patched, so the heart stays filled — and because
      // this query is persisted, it survives a restart until the queue drains.
      expect(idsIn(queryClient)).toContain(OFFER);
    });

    it('leaves the heart alone and says so when the queue refuses the write', async () => {
      // Signed out, or a failed write: the intent was not saved, so
      // showing it as saved would be a change that never reaches the server.
      mockIsOffline.mockReturnValue(true);
      mockEnqueue.mockReturnValueOnce('not-saved');
      const { result, queryClient } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(mockSetFavorite).not.toHaveBeenCalled();
      expect(idsIn(queryClient)).not.toContain(OFFER);
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          text1: en.favorites.offlineNotSaved,
          text2: en.favorites.offlineNotSavedHint,
          autoHide: false, // DESIGN.md §13.10: an error stays until closed
        }),
      );
      expect(Toast.show).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'info' }));
    });

    it.each([
      ['offline', true],
      ['online, with this offer queued', false],
    ])('%s, leaves the heart alone and says the queue is full', async (_case, offline) => {
      // 100 writes already waiting: the queue refuses a new one rather than
      // dropping the oldest, and the user must hear it did not take.
      mockIsOffline.mockReturnValue(offline);
      mockMustQueue.mockReturnValue(true);
      mockEnqueue.mockReturnValueOnce('full');
      const { result, queryClient } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(idsIn(queryClient)).not.toContain(OFFER);
      expect(mockSetFavorite).not.toHaveBeenCalled();
      expect(mockFlush).not.toHaveBeenCalled();
      expect(Toast.show).toHaveBeenCalledTimes(1);
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          text1: en.offlineQueue.full,
          text2: en.offlineQueue.fullHint,
          autoHide: false,
        }),
      );
    });
  });

  describe('what the user is told', () => {
    const saved = expect.objectContaining({
      type: 'success',
      text1: en.favorites.addedToFavorites,
    });

    it('says an addition was saved once it lands', async () => {
      const { result } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(Toast.show).toHaveBeenCalledWith(saved);
    });

    it('says nothing of saving a removal', async () => {
      const { result } = setup([OFFER]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(Toast.show).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
    });

    it('says an addition was saved when it goes through the queue online', async () => {
      mockMustQueue.mockImplementation(id => id === `FAVORITE_TOGGLE:${OFFER}`);
      const { result } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(Toast.show).toHaveBeenCalledWith(saved);
    });

    it('online, says the update failed, not "offline", when the queue refuses it', async () => {
      mockMustQueue.mockImplementation(id => id === `FAVORITE_TOGGLE:${OFFER}`);
      mockEnqueue.mockReturnValueOnce('not-saved');
      const { result, queryClient } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(idsIn(queryClient)).not.toContain(OFFER);
      expect(mockFlush).not.toHaveBeenCalled();
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          text1: en.favorites.failedToUpdate,
          text2: en.favorites.checkConnection,
          autoHide: false,
        }),
      );
      expect(Toast.show).not.toHaveBeenCalledWith(saved);
    });
  });

  describe('the consent sheet signal (an offer saved online)', () => {
    const toggleWith = async (seed: string[]) => {
      const { result } = setup(seed);
      await act(async () => {
        await result.current.toggle();
      });
    };

    it('is raised once after an online save lands, naming the heart', async () => {
      await toggleWith([]);
      expect(mockConsentRequest).toHaveBeenCalledTimes(1);
      expect(mockConsentRequest).toHaveBeenCalledWith(HEART);
    });

    it('is raised once after an online save that goes through the queue, naming the heart', async () => {
      mockMustQueue.mockImplementation(id => id === `FAVORITE_TOGGLE:${OFFER}`);
      await toggleWith([]);
      expect(mockFlush).toHaveBeenCalled();
      expect(mockConsentRequest).toHaveBeenCalledTimes(1);
      expect(mockConsentRequest).toHaveBeenCalledWith(HEART);
    });

    it('is not raised for a removal, online or queued', async () => {
      await toggleWith([OFFER]);
      mockMustQueue.mockImplementation(id => id === `FAVORITE_TOGGLE:${OFFER}`);
      await toggleWith([OFFER]);
      expect(mockConsentRequest).not.toHaveBeenCalled();
    });

    it('is not raised for an offline save', async () => {
      mockIsOffline.mockReturnValue(true);
      await toggleWith([]);
      expect(mockEnqueue).toHaveBeenCalled();
      expect(mockConsentRequest).not.toHaveBeenCalled();
    });

    it('is not raised when the save fails', async () => {
      mockSetFavorite.mockRejectedValue(new Error('500'));
      await toggleWith([]);
      expect(mockConsentRequest).not.toHaveBeenCalled();
    });

    it.each(['full', 'not-saved'])(
      'is not raised when the queue refuses an online save (%s)',
      async refusal => {
        mockMustQueue.mockImplementation(id => id === `FAVORITE_TOGGLE:${OFFER}`);
        mockEnqueue.mockReturnValueOnce(refusal);
        await toggleWith([]);
        expect(mockConsentRequest).not.toHaveBeenCalled();
      },
    );
  });

  describe('remove (the Favorites list card of a deleted offer)', () => {
    // That card has no heart, and the ids may not hold a deleted offer: a
    // toggle would read "not a favourite" and add it back.
    it('asks for "not a favourite" even when the heart shows none', async () => {
      const { result } = setup([]);

      await act(async () => {
        await result.current.remove();
      });

      expect(mockSetFavorite).toHaveBeenCalledTimes(1);
      expect(mockSetFavorite.mock.calls[0]?.slice(0, 3)).toEqual([
        FavoriteType.OFFER,
        OFFER,
        false,
      ]);
      expect(Toast.show).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
    });

    it('offline, queues "not a favourite" and says it was removed', async () => {
      mockIsOffline.mockReturnValue(true);
      const { result } = setup([OFFER]);

      await act(async () => {
        await result.current.remove();
      });

      expect(mockSetFavorite).not.toHaveBeenCalled();
      expect(mockEnqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          id: `FAVORITE_TOGGLE:${OFFER}`,
          payload: expect.objectContaining({ offerId: OFFER, isFavorite: false }),
        }),
      );
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'info', text1: en.favorites.removedFromFavorites }),
      );
    });
  });

  describe('before the favourite ids have loaded', () => {
    it('shows the tap and marks the ids stale, so the rest is fetched', async () => {
      mockIsOffline.mockReturnValue(true);
      mockGetFavoriteIds.mockReturnValue(new Promise(() => undefined)); // still loading
      const { result, queryClient } = setup(null);

      await act(async () => {
        await result.current.toggle();
      });

      expect(idsIn(queryClient)).toEqual([OFFER]);
      expect(queryClient.getQueryState(favoriteKeys.ids())?.isInvalidated).toBe(true);
    });

    it('does not mark loaded ids stale', async () => {
      mockIsOffline.mockReturnValue(true);
      const { result, queryClient } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(queryClient.getQueryState(favoriteKeys.ids())?.isInvalidated).toBe(false);
    });
  });

  describe('online, with a write for this offer still queued', () => {
    // A direct request now would race the queued one, which could land after
    // it and undo it. The queue replaces its item and sends it.
    it('hands the write to the queue and sends it, not a request of its own', async () => {
      mockMustQueue.mockImplementation(id => id === `FAVORITE_TOGGLE:${OFFER}`);
      const { result, queryClient } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(mockSetFavorite).not.toHaveBeenCalled();
      expect(mockEnqueue).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ isFavorite: true }) }),
      );
      expect(mockFlush).toHaveBeenCalledTimes(1);
      expect(idsIn(queryClient)).toContain(OFFER);
      // Online: no "will sync when connected".
      expect(Toast.show).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'info' }));
    });

    it('sends nothing directly for another offer queued, only for this one', async () => {
      mockMustQueue.mockImplementation(id => id === 'FAVORITE_TOGGLE:other-offer');
      const { result } = setup([]);

      await act(async () => {
        await result.current.toggle();
      });

      expect(mockSetFavorite).toHaveBeenCalledTimes(1);
      expect(mockEnqueue).not.toHaveBeenCalled();
    });
  });

  describe('concurrency', () => {
    it('ignores a second toggle while the first is in flight', async () => {
      let release!: () => void;
      mockSetFavorite.mockReturnValue(
        new Promise<void>(resolve => {
          release = resolve;
        }),
      );

      const { result } = setup([]);
      void act(() => {
        void result.current.toggle();
      });
      await waitFor(() => expect(result.current.isLoading).toBe(true));

      await act(async () => {
        await result.current.toggle();
      });

      expect(mockSetFavorite).toHaveBeenCalledTimes(1);
      release();
    });
  });
});

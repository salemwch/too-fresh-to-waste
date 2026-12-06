import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';

import { dashboardKeys } from '@/hooks/use-merchant-dashboard';
import { useBagListingPhoto, useDayChange, useShopPause } from '@/hooks/use-daily-bags';

/**
 * A decision on today's bags and the shop's pause both change what is on
 * sale: a day goes on sale or comes off it, a pause takes the shop's offers
 * off sale. The offer lists, their counts and shortcuts must be read again
 * after either, or the Offers page shows the old state until its next read.
 */

jest.mock('@/services/availability.service', () => ({
  availabilityService: {
    publishToday: jest.fn(),
    pauseShop: jest.fn(),
    resumeShop: jest.fn(),
    setBagListingImage: jest.fn(),
  },
}));

const mockShop = (
  jest.requireMock('@/services/availability.service') as {
    availabilityService: Record<string, jest.Mock>;
  }
).availabilityService;

const envelope = <T,>(data: T) => ({ data: { status: 200, data, timestamp: '' } });

/** One key under each part `invalidateOfferLists` refreshes. */
const OFFER_LISTS = [
  dashboardKeys.offers(1, 20, 'active'),
  dashboardKeys.offersStatusCount('active', 'shop-1'),
  dashboardKeys.offerShortcuts('shop-1'),
  dashboardKeys.activeOfferCount('shop-1'),
] as const;
/** A key outside the offer lists, left alone. */
const ORDERS = dashboardKeys.recentOrders(1, 10);
/** The shop's bags and today's bags, which show a bag's photo. */
const BAG_VIEWS = [dashboardKeys.bagListings('shop-1'), dashboardKeys.todayBags('shop-1')] as const;

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const key of [...OFFER_LISTS, ORDERS]) client.setQueryData(key, { seeded: true });
  // Lists, as the bag hooks read and write them.
  for (const key of BAG_VIEWS) client.setQueryData(key, []);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const invalidated = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  return { wrapper, invalidated };
}

beforeEach(() => {
  for (const fn of Object.values(mockShop)) fn.mockReset();
});

describe('the offer lists are read again', () => {
  it("after a decision on one of today's bags", async () => {
    mockShop.publishToday.mockResolvedValue(
      envelope({
        listingId: 'listing-1',
        date: '2026-12-03',
        state: 'published',
        autoPublish: false,
      }),
    );
    const { wrapper, invalidated } = setup();
    const { result } = renderHook(() => useDayChange('shop-1'), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ action: 'publish', listingId: 'listing-1' });
    });

    for (const key of OFFER_LISTS) expect([key, invalidated(key)]).toEqual([key, true]);
    expect(invalidated(ORDERS)).toBe(false);
  });

  it.each(['pause', 'resume'] as const)("after the shop's %s", async action => {
    const answer = envelope({ _id: 'shop-1', paused: action === 'pause', offersChanged: 1 });
    mockShop.pauseShop.mockResolvedValue(answer);
    mockShop.resumeShop.mockResolvedValue(answer);
    const { wrapper, invalidated } = setup();
    const { result } = renderHook(() => useShopPause('shop-1'), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(action);
    });

    for (const key of OFFER_LISTS) expect([key, invalidated(key)]).toEqual([key, true]);
    expect(invalidated(ORDERS)).toBe(false);
  });

  it('not after a refused decision: nothing went on sale or came off it', async () => {
    mockShop.publishToday.mockRejectedValue(new Error('Network Error'));
    const { wrapper, invalidated } = setup();
    const { result } = renderHook(() => useDayChange('shop-1'), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ action: 'publish', listingId: 'listing-1' }).catch(() => {
        // The refusal is the card's to show; the lists are what this test reads.
      });
    });

    for (const key of OFFER_LISTS) expect(invalidated(key)).toBe(false);
  });

  it("after a bag's photo is saved: today's offer shows it, and so do the shop's bags", async () => {
    mockShop.setBagListingImage.mockResolvedValue(envelope({ id: 'listing-1' }));
    const { wrapper, invalidated } = setup();
    const { result } = renderHook(() => useBagListingPhoto('shop-1'), { wrapper });
    const image = new File(['x'], 'bag.jpg', { type: 'image/jpeg' });

    await act(async () => {
      await result.current.mutateAsync({ listingId: 'listing-1', image });
    });

    expect(mockShop.setBagListingImage).toHaveBeenCalledWith('listing-1', image);
    for (const key of [...OFFER_LISTS, ...BAG_VIEWS]) {
      expect([key, invalidated(key)]).toEqual([key, true]);
    }
    expect(invalidated(ORDERS)).toBe(false);
  });

  it('not after a refused photo', async () => {
    mockShop.setBagListingImage.mockRejectedValue(new Error('Network Error'));
    const { wrapper, invalidated } = setup();
    const { result } = renderHook(() => useBagListingPhoto('shop-1'), { wrapper });

    await act(async () => {
      await result.current
        .mutateAsync({ listingId: 'listing-1', image: new File(['x'], 'bag.jpg') })
        .catch(() => {
          // The refusal is the form's to show; the lists are what this test reads.
        });
    });

    for (const key of [...OFFER_LISTS, ...BAG_VIEWS]) expect(invalidated(key)).toBe(false);
  });
});

'use client';

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { dashboardKeys, useMyEstablishments } from '@/hooks/use-merchant-dashboard';
import { useAuthStore } from '@/lib/auth';
import { serverCode } from '@/lib/server-message';
import {
  availabilityService,
  type BagListing,
  type CreateBagListingBody,
  type DailyBag,
  type UpdateBagListingBody,
} from '@/services/availability.service';
import type { MyEstablishment } from '@/types/dashboard';

/** The API's answer while scheduled Surprise Bags are switched off for everyone. */
const FEATURE_OFF = 'DAILY_BAGS_UNAVAILABLE';

/** The daily bag routes are switched off: the sections hide instead of failing. */
export function isDailyBagsOff(error: unknown): boolean {
  return serverCode(error) === FEATURE_OFF;
}

/** One retry for a failure that may pass; none for the feature being off, which will not. */
function retryUnlessOff(failureCount: number, error: unknown): boolean {
  return !isDailyBagsOff(error) && failureCount < 1;
}

const ONE_MINUTE = 60 * 1000;

/** The shop whose bags a page shows. */
export interface BagShop {
  shop: MyEstablishment | null;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

/**
 * The shop the merchant picked in the switcher, or their first shop when
 * none is picked ("all"): bags belong to one shop, and a location manager has
 * only one. The same list the switcher reads, so it is one request.
 */
export function useBagShop(): BagShop {
  const picked = useAuthStore(s => s.activeEstablishmentId);
  const query = useMyEstablishments();
  const shops = query.data;
  const shop = shops ? (shops.find(s => s._id === picked) ?? shops[0] ?? null) : null;
  return {
    shop,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: () => void query.refetch(),
  };
}

/** The shop's Surprise Bags, default first. */
export function useBagListings(establishmentId: string | undefined) {
  return useQuery({
    queryKey: dashboardKeys.bagListings(establishmentId ?? ''),
    queryFn: async (): Promise<BagListing[]> => {
      const response = await availabilityService.listBagListings(establishmentId ?? '');
      return response.data.data;
    },
    enabled: Boolean(establishmentId),
    staleTime: ONE_MINUTE,
    retry: retryUnlessOff,
  });
}

/** The shop's Surprise Bags today, each with where it stands. */
export function useTodayBags(establishmentId: string | undefined) {
  return useQuery({
    queryKey: dashboardKeys.todayBags(establishmentId ?? ''),
    queryFn: async (): Promise<DailyBag[]> => {
      const response = await availabilityService.todayBags(establishmentId ?? '');
      return response.data.data;
    },
    enabled: Boolean(establishmentId),
    // Derived from the clock on each read (on sale, ended): kept short. Not
    // asked again while the feature is switched off.
    staleTime: ONE_MINUTE,
    refetchInterval: query => (isDailyBagsOff(query.state.error) ? false : ONE_MINUTE),
    retry: retryUnlessOff,
  });
}

/** The offer lists, their counts and shortcuts: a day going on sale changes them. */
function invalidateOfferLists(queryClient: QueryClient) {
  for (const part of ['offers', 'offers-count', 'offer-shortcuts', 'active-offer-count']) {
    void queryClient.invalidateQueries({ queryKey: [...dashboardKeys.all, part] });
  }
}

/** Puts the API's answer for one bag into today's list, in its place. */
function storeDay(queryClient: QueryClient, establishmentId: string, day: DailyBag) {
  queryClient.setQueryData<DailyBag[]>(dashboardKeys.todayBags(establishmentId), list =>
    list?.map(bag => (bag.listingId === day.listingId ? day : bag)),
  );
}

export type DayChange =
  | { action: 'publish' | 'pause' | 'resume'; listingId: string }
  | { action: 'quantity'; listingId: string; quantity: number };

function sendDayChange(change: DayChange) {
  switch (change.action) {
    case 'publish':
      return availabilityService.publishToday(change.listingId);
    case 'pause':
      return availabilityService.pauseToday(change.listingId);
    case 'resume':
      return availabilityService.resumeToday(change.listingId);
    case 'quantity':
      return availabilityService.setTodayQuantity(change.listingId, change.quantity);
  }
}

/** Every decision on one bag today: publish (Yes, Retry), the number, pause, resume. */
export function useDayChange(establishmentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (change: DayChange): Promise<DailyBag> => {
      const response = await sendDayChange(change);
      return response.data.data;
    },
    onSuccess: day => {
      storeDay(queryClient, establishmentId, day);
      invalidateOfferLists(queryClient);
    },
    // A refused publication is recorded on the day (state failed, its
    // reason): read it again so the card shows it.
    onError: () =>
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.todayBags(establishmentId) }),
  });
}

/** The shop pausing or resuming its orders. */
export function useShopPause(establishmentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (action: 'pause' | 'resume') => {
      const response =
        action === 'pause'
          ? await availabilityService.pauseShop(establishmentId)
          : await availabilityService.resumeShop(establishmentId);
      return response.data.data;
    },
    onSuccess: () => {
      // Both shop queries (`useMyEstablishment`, `useMyEstablishments`) start with this key.
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.myEstablishment() });
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.todayBags(establishmentId) });
      invalidateOfferLists(queryClient);
    },
  });
}

export type BagListingChange =
  | { action: 'create'; body: CreateBagListingBody }
  | { action: 'update'; listingId: string; body: UpdateBagListingBody }
  | { action: 'deactivate' | 'activate'; listingId: string };

/** Setting up, changing, switching off and on one of the shop's Surprise Bags. */
export function useBagListingChange(establishmentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (change: BagListingChange): Promise<BagListing> => {
      const response =
        change.action === 'create'
          ? await availabilityService.createBagListing(establishmentId, change.body)
          : change.action === 'update'
            ? await availabilityService.updateBagListing(change.listingId, change.body)
            : change.action === 'deactivate'
              ? await availabilityService.deactivateBagListing(change.listingId)
              : await availabilityService.activateBagListing(change.listingId);
      return response.data.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.bagListings(establishmentId) });
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.todayBags(establishmentId) });
    },
  });
}

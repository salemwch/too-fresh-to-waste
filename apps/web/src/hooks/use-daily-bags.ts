'use client';

import { useMemo } from 'react';
import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';

import { dashboardKeys, useMyEstablishment } from '@/hooks/use-merchant-dashboard';
import { serverCode } from '@/lib/server-message';
import {
  availabilityService,
  type BagListing,
  type BagSuggestion,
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
 * only one. The shop every dashboard reader shows (`useMyEstablishment`), from
 * the same list the switcher reads, so it is one request.
 */
export function useBagShop(): BagShop {
  const query = useMyEstablishment();
  return {
    shop: query.data ?? null,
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

/** Read from offers over several days: a few minutes old is still right. */
const FIVE_MINUTES = 5 * ONE_MINUTE;
const NO_SUGGESTIONS: readonly BagSuggestion[] = Object.freeze([]);

/**
 * The shop's daily bag suggestions, most recent first. An extra beside
 * today's bags: a failed read is not retried and shows nothing (the card's
 * own read says when the bags cannot be read).
 */
export function useBagSuggestions(establishmentId: string | undefined): readonly BagSuggestion[] {
  const query = useQuery({
    queryKey: dashboardKeys.bagSuggestions(establishmentId ?? ''),
    queryFn: async (): Promise<BagSuggestion[]> => {
      const response = await availabilityService.listSuggestions(establishmentId ?? '');
      return response.data.data;
    },
    enabled: Boolean(establishmentId),
    staleTime: FIVE_MINUTES,
    retry: false,
  });
  return query.data ?? NO_SUGGESTIONS;
}

/**
 * "Not now" on a suggestion: hidden at once, then the list the API answers.
 * A refusal is only logged, and the list is read again, so the suggestion
 * comes back as the API still has it.
 */
export function useDismissSuggestion(establishmentId: string) {
  const queryClient = useQueryClient();
  const key = dashboardKeys.bagSuggestions(establishmentId);
  return useMutation({
    mutationFn: async (suggestionKey: string): Promise<BagSuggestion[]> => {
      const response = await availabilityService.dismissSuggestion(establishmentId, suggestionKey);
      return response.data.data;
    },
    onMutate: async suggestionKey => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<BagSuggestion[]>(key, list =>
        list?.filter(suggestion => suggestion.key !== suggestionKey),
      );
    },
    onSuccess: left => queryClient.setQueryData<BagSuggestion[]>(key, left),
    onError: error => {
      console.warn('[DailyBags] Not now was not saved:', serverCode(error) ?? 'no code');
      void queryClient.invalidateQueries({ queryKey: key });
    },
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
    // Keyed, so the card can tell which bags still wait (`usePendingDayChanges`).
    mutationKey: dashboardKeys.dayChange(establishmentId),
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

/** The string `field` of a mutation's variables, or null when it has none. */
function idOf(variables: unknown, field: 'listingId' | 'offerId'): string | null {
  if (typeof variables !== 'object' || variables === null || !(field in variables)) return null;
  const value: unknown = Reflect.get(variables, field);
  return typeof value === 'string' ? value : null;
}

const NO_IDS: ReadonlySet<string> = Object.freeze(new Set<string>());

/**
 * The ids (`field` of each request) of every mutation under `mutationKey` still
 * waiting for its answer. One mutation hook serves every row, and its own
 * `variables` follow only the latest call: a row tapped second would free the
 * first while its request still runs. The cache keeps each call, so each row
 * waits for its own.
 */
function usePendingIds(mutationKey: QueryKey, field: 'listingId' | 'offerId'): ReadonlySet<string> {
  // The same array while nothing changes (`useMutationState` keeps equal results).
  const ids = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: mutation => idOf(mutation.state.variables, field),
  });
  return useMemo(() => {
    const pending = ids.filter((id): id is string => id !== null);
    return pending.length === 0 ? NO_IDS : new Set(pending);
  }, [ids]);
}

/** The bags of `establishmentId` whose decision today is still on its way. */
export function usePendingDayChanges(establishmentId: string): ReadonlySet<string> {
  return usePendingIds(dashboardKeys.dayChange(establishmentId), 'listingId');
}

/** The offers whose pause or resume is still on its way (`useOfferPause`). */
export function usePendingOfferPauses(): ReadonlySet<string> {
  return usePendingIds(dashboardKeys.offerPause(), 'offerId');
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
      // The shops list both shop hooks read starts with this key.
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
    onSuccess: (_listing, change) => {
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.bagListings(establishmentId) });
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.todayBags(establishmentId) });
      // A new bag named as a suggested offer ends that suggestion.
      if (change.action === 'create') {
        void queryClient.invalidateQueries({
          queryKey: dashboardKeys.bagSuggestions(establishmentId),
        });
      }
    },
  });
}

/**
 * A Surprise Bag's photo, sent once the bag is saved (`PUT /bag-listings/:id/image`).
 * Today's offer of the bag shows it at once, so the offer lists are read again too.
 */
export function useBagListingPhoto(establishmentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ listingId, image }: { listingId: string; image: File }) => {
      const response = await availabilityService.setBagListingImage(listingId, image);
      return response.data.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.bagListings(establishmentId) });
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.todayBags(establishmentId) });
      invalidateOfferLists(queryClient);
    },
  });
}

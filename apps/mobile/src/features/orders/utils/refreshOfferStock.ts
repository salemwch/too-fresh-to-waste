/**
 * Every card that shows an offer's bags left, refreshed after an order moves
 * its stock: placed (reserved), paid or not (the reservation held or released)
 * and cancelled (released, `releaseReservation` on the API).
 *
 * - `['offers']`: Home's sections and offer details (`offerKeys`)
 * - `['nearbyOffers']`: Search's list and map (`nearbyOffersKeys`)
 * - `['favorites', 'infinite']`: the favorites list, which shows bags left
 *
 * Until 2026-10-28 these call sites invalidated `['nearby-offers']` and
 * `['featured-offers']`, keys no query has ever had, so Search and Favorites
 * kept the stock from before the order.
 *
 * `cancelRefetch: false`: a list already fetching (an offer detail refreshed
 * a moment earlier) keeps that request instead of being cancelled and asked
 * again.
 */

import { favoriteKeys } from '@/features/favorites/hooks/favoriteKeys';
import {
  NEARBY_OFFERS_QUERY_ROOT,
  OFFERS_QUERY_ROOT,
} from '@/features/offers/hooks/offerQueryRoots';

import type { QueryClient, QueryKey } from '@tanstack/react-query';

const OFFER_STOCK_QUERY_ROOTS: readonly QueryKey[] = Object.freeze([
  OFFERS_QUERY_ROOT,
  NEARBY_OFFERS_QUERY_ROOT,
  [...favoriteKeys.all, 'infinite'],
]);

export function refreshOfferStock(queryClient: QueryClient): void {
  for (const queryKey of OFFER_STOCK_QUERY_ROOTS) {
    void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
  }
}

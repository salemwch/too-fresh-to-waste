/**
 * The first segment of every offer list's query key: `offerKeys` (useOffers:
 * Home's sections and the offer detail) and `nearbyOffersKeys`
 * (useNearbyOffers: Search's list and map). The factories build on these, so
 * code outside the offers feature that must refresh every card of an offer
 * (a heart tap answered "this offer no longer exists") reaches them all
 * without loading the hooks. A leaf module for that reason.
 */

export const OFFERS_QUERY_ROOT = ['offers'] as const;
export const NEARBY_OFFERS_QUERY_ROOT = ['nearbyOffers'] as const;

/**
 * One offer's detail, as offer details and checkout both read it: a leaf so
 * the order hooks can refresh it without loading the offer hooks.
 */
export const offerDetailQueryKey = (id: string) => [...OFFERS_QUERY_ROOT, 'detail', id] as const;

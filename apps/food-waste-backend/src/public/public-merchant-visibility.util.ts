import { EstablishmentStatus } from '@foodwaste/shared';

import { storeStopCode, type StoreTradingInput } from '../establishments/utils/store-trading.util';

/**
 * What a store's public page shows (owner, 2026-11-23):
 * - `trading`: the page and its offers on sale;
 * - `lapsed`: the page without offers, because only its subscription stopped
 *   it (a trial or paid period that ended, or an admin suspension of kind
 *   `subscription`). The page is what the merchant linked from Instagram and
 *   put on their door; a lapse must not break it. A shop held for its
 *   owner's account (`ownerHold`, owner 2026-12-05) shows the same way: to
 *   its customers it is a stopped store, and its page stays for when the
 *   owner is back;
 * - `hidden`: 404. Pending, rejected, closed (INACTIVE, also set on delete) or
 *   deleted, and admin suspensions of kind `administrative` or `safety`: a
 *   store stopped for cause gets no public page.
 */
export type PublicPageState = 'trading' | 'lapsed' | 'hidden';

export interface PublicPageInput extends StoreTradingInput {
  isActive?: boolean | null | undefined;
  isDeleted?: boolean | null | undefined;
  tradingStop?: { code?: string | null | undefined; kind?: string | null | undefined } | null;
  /** Set while the shop is held for its owner's account (`Establishment.ownerHold`). */
  ownerHold?: object | null | undefined;
}

export function publicPageState(store: PublicPageInput, now: Date = new Date()): PublicPageState {
  if (store.isDeleted === true) {
    return 'hidden';
  }
  switch (store.status) {
    case EstablishmentStatus.ACTIVE:
      // Only a lapsed subscription stops an ACTIVE store (`storeStopCode`),
      // or the owner hold, which keeps the page without offers.
      return storeStopCode(store, now) === null && store.isActive !== false && !store.ownerHold
        ? 'trading'
        : 'lapsed';
    case EstablishmentStatus.SUSPENDED:
      return store.tradingStop?.kind === 'subscription' ? 'lapsed' : 'hidden';
    default:
      // PENDING, REJECTED, INACTIVE, and any status added later until it is decided here.
      return 'hidden';
  }
}

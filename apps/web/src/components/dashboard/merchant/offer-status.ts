import { OfferStatus } from '@foodwaste/shared';

import { isOfferStatus } from '@/lib/offer-enums';

/** How the merchant's offers page names and colours one offer status. */
export interface MerchantOfferStatusView {
  /** Under `dashboard.merchantOffers`: the status tab's label (plural in French). */
  readonly tabKey:
    | 'tabActive'
    | 'tabPaused'
    | 'tabDraft'
    | 'tabSoldOut'
    | 'tabExpired'
    | 'tabCancelled'
    | 'tabSuspended';
  /** Under `dashboard.merchantOffers`: the card's badge, one offer's status. */
  readonly badgeKey: `card.status.${OfferStatus}`;
  /** The card's badge colours. */
  readonly badge: string;
}

/**
 * Every offer status on the merchant's offers page, in the order of its status
 * tabs. A `Record` over the shared enum: a status added to it fails to compile
 * here until it has a label and a tab. A paused offer used to show as Draft
 * and had no tab, so it vanished from every list but All.
 */
export const MERCHANT_OFFER_STATUS: Readonly<Record<OfferStatus, MerchantOfferStatusView>> =
  Object.freeze({
    [OfferStatus.ACTIVE]: {
      tabKey: 'tabActive',
      badgeKey: 'card.status.active',
      badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    },
    [OfferStatus.PAUSED]: {
      tabKey: 'tabPaused',
      badgeKey: 'card.status.paused',
      // The primary/10 tint pair DESIGN.md §2.5 measures at 8.95.
      badge: 'bg-primary/10 text-primary-500 border-primary-500/20',
    },
    [OfferStatus.DRAFT]: {
      tabKey: 'tabDraft',
      badgeKey: 'card.status.draft',
      badge: 'bg-slate-100 text-slate-600 border-slate-200',
    },
    [OfferStatus.SOLD_OUT]: {
      tabKey: 'tabSoldOut',
      badgeKey: 'card.status.sold_out',
      badge: 'bg-red-50 text-red-600 border-red-200',
    },
    [OfferStatus.EXPIRED]: {
      tabKey: 'tabExpired',
      badgeKey: 'card.status.expired',
      badge: 'bg-amber-50 text-amber-700 border-amber-200',
    },
    [OfferStatus.CANCELLED]: {
      tabKey: 'tabCancelled',
      badgeKey: 'card.status.cancelled',
      badge: 'bg-slate-100 text-slate-500 border-slate-200',
    },
    [OfferStatus.SUSPENDED]: {
      tabKey: 'tabSuspended',
      badgeKey: 'card.status.suspended',
      badge: 'bg-rose-50 text-rose-700 border-rose-200',
    },
  });

/** The status tabs after All, in the order above. */
export const MERCHANT_OFFER_STATUS_TABS = Object.freeze(
  Object.keys(MERCHANT_OFFER_STATUS) as OfferStatus[],
);

/** `status` as the API sent it, as an offer status; null for a value that is none. */
export function merchantOfferStatusOf(status: string): OfferStatus | null {
  return isOfferStatus(status) ? status : null;
}

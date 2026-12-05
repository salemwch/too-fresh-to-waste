import { OfferStatus } from '@foodwaste/shared';

import type { Badge } from '@/components/ui/badge';
import { isOfferStatus } from '@/lib/offer-enums';

type BadgeVariant = React.ComponentProps<typeof Badge>['variant'];

/** How the admin offers page names and colours one offer status. */
export interface AdminOfferStatusView {
  /** Under `dashboard.adminOffers`. */
  readonly labelKey: `status.${OfferStatus}`;
  readonly variant: BadgeVariant;
}

/**
 * Every offer status, as the admin offers page shows it, in the order its
 * status filter lists them. A `Record` over the shared enum: a status added to
 * it fails to compile here until it has a label, instead of rendering a raw
 * key (paused and suspended offers did, both in the table and the filter).
 */
export const ADMIN_OFFER_STATUS: Readonly<Record<OfferStatus, AdminOfferStatusView>> =
  Object.freeze({
    [OfferStatus.ACTIVE]: { labelKey: 'status.active', variant: 'default' },
    [OfferStatus.PAUSED]: { labelKey: 'status.paused', variant: 'secondary' },
    [OfferStatus.DRAFT]: { labelKey: 'status.draft', variant: 'secondary' },
    [OfferStatus.SOLD_OUT]: { labelKey: 'status.sold_out', variant: 'secondary' },
    [OfferStatus.EXPIRED]: { labelKey: 'status.expired', variant: 'destructive' },
    [OfferStatus.CANCELLED]: { labelKey: 'status.cancelled', variant: 'destructive' },
    [OfferStatus.SUSPENDED]: { labelKey: 'status.suspended', variant: 'destructive' },
  });

/** The statuses the admin filter offers, in the order above. */
export const ADMIN_OFFER_STATUS_FILTER = Object.freeze(
  Object.keys(ADMIN_OFFER_STATUS) as OfferStatus[],
);

/** The view of `status` as the API sent it; null for a value that is no offer status. */
export function adminOfferStatusView(status: string): AdminOfferStatusView | null {
  return isOfferStatus(status) ? ADMIN_OFFER_STATUS[status] : null;
}

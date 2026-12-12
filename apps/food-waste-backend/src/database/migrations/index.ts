import { anonymizeClosedAccounts } from './20261022-01-anonymize-closed-accounts';
import { reviewPointsBackfill } from './20261024-01-review-points-backfill';
import { unsetReviewMetadataShares } from './20261025-01-unset-review-metadata-shares';
import { oneLiveReviewPerOrder } from './20261025-02-one-live-review-per-order';
import { reviewsBelongToAnOrder } from './20261026-01-reviews-belong-to-an-order';
import { deliveredCashOrdersPaid } from './20261104-01-delivered-cash-orders-paid';
import { offerMerchantIsOwner } from './20261104-02-offer-merchant-is-owner';
import { indexesMatchTheirSchemas } from './20261106-01-indexes-match-their-schemas';
import { backfillOrderItemImpact } from './20261108-01-backfill-order-item-impact';
import { backfillOrderItemImpactAgain } from './20261112-01-backfill-order-item-impact-again';
import { oneActiveConfigVersion } from './20261120-01-one-active-config-version';
import { trialEndsAtTunisMidnight } from './20261121-01-trial-ends-at-tunis-midnight';
import { notificationsFiledByTrigger } from './20261122-01-notifications-filed-by-trigger';
import { unsetUnreadSwitches } from './20261122-02-unset-unread-switches';
import { openVotesCloseAtSeasonEnd } from './20261122-03-open-votes-close-at-season-end';
import { donationsCarryTheirMerchant } from './20261123-01-donations-carry-their-merchant';
import { foundingPartners } from './20261123-02-founding-partners';
import { donationGoalsOpenTogether } from './20261211-01-donation-goals-open-together';
import { poolContributorsFromGifts } from './20261212-01-pool-contributors-from-gifts';
import type { Migration } from './migration';

/**
 * Every data migration, in the order they run. Add a new one as its own file
 * in this folder (`YYYYMMDD-NN-name.ts`, exporting a `Migration`) and append
 * it here; database/__tests__/migrations-registry.spec.ts fails if a file is
 * not listed, or if ids repeat or go out of order.
 *
 * Index changes that only add an index need no migration: the release step
 * creates every missing schema index. Changing or dropping one does.
 *
 * The scripts in scripts/migrations/ predate this registry and were run by
 * hand; they are not repeated here.
 */
export const MIGRATIONS: readonly Migration[] = [
  anonymizeClosedAccounts,
  reviewPointsBackfill,
  unsetReviewMetadataShares,
  oneLiveReviewPerOrder,
  reviewsBelongToAnOrder,
  deliveredCashOrdersPaid,
  offerMerchantIsOwner,
  indexesMatchTheirSchemas,
  backfillOrderItemImpact,
  backfillOrderItemImpactAgain,
  oneActiveConfigVersion,
  trialEndsAtTunisMidnight,
  notificationsFiledByTrigger,
  unsetUnreadSwitches,
  openVotesCloseAtSeasonEnd,
  donationsCarryTheirMerchant,
  foundingPartners,
  donationGoalsOpenTogether,
  poolContributorsFromGifts,
];

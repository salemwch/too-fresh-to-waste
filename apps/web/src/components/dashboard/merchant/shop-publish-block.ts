/**
 * Why a merchant's shop cannot put offers on sale now, read from what
 * `GET /establishments/my` answers. The same rule the API applies before
 * publishing (`assertApprovedAndTrading` in the backend's
 * `offers/utils/publish-gate.util.ts`, one refusal code per establishment
 * status), so the page says the right reason before the merchant tries.
 *
 * One reader for the offers page and the Surprise Bag panel, so they cannot
 * disagree about a shop's state.
 */

import type { MyEstablishment } from '@/types/dashboard';

/** Each reason the API refuses publishing for, in the order it checks them. */
export type ShopPublishBlock =
  /** `subscriptionStatus: 'suspended'`: nothing is saved, not even a draft. */
  | 'subscriptionSuspended'
  /** Awaiting approval (`ESTABLISHMENT_PENDING_APPROVAL`): drafts only. */
  | 'pending'
  /** Suspended by the platform (`ESTABLISHMENT_SUSPENDED`). */
  | 'suspended'
  /** The application was refused (`ESTABLISHMENT_REJECTED`). */
  | 'rejected'
  /** Closed (`ESTABLISHMENT_INACTIVE`). */
  | 'inactive';

export type ShopStatusBlock = Exclude<ShopPublishBlock, 'subscriptionSuspended'>;

/** The two fields of `MyEstablishmentDto` the rule reads. */
type ShopState = Pick<MyEstablishment, 'status' | 'subscriptionStatus'>;

/**
 * The establishment status's own block, or null for an active shop. No shop
 * reads as awaiting approval, as does a status a newer API adds before this
 * page knows it (the server and the web deploy apart).
 */
export function shopStatusBlock(
  status: MyEstablishment['status'] | undefined,
): ShopStatusBlock | null {
  switch (status) {
    case 'active':
      return null;
    case 'suspended':
    case 'rejected':
    case 'inactive':
      return status;
    default:
      return 'pending';
  }
}

/** Why the shop cannot publish now, or null when it can (or is not loaded yet). */
export function shopPublishBlock(shop: ShopState | null | undefined): ShopPublishBlock | null {
  if (!shop) return null;
  if (shop.subscriptionStatus === 'suspended') return 'subscriptionSuspended';
  return shopStatusBlock(shop.status);
}

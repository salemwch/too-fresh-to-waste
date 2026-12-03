import { tunisNow } from '@/lib/tunis-clock';
import type { MyEstablishment } from '@/types/dashboard';

import { shopStatusBlock, type ShopStatusBlock } from '../shop-publish-block';

/**
 * Why the platform keeps a shop from taking orders: its establishment status
 * (`shopStatusBlock`), or a trial or paid period that has ended.
 */
export type ShopOrdersBlock = ShopStatusBlock | 'subscriptionEnded';

/** What the shop status card shows, and the one switch it offers. */
export interface ShopOrdersState {
  /** Why the platform stops the shop, or null when it lets it trade. */
  block: ShopOrdersBlock | null;
  /** The shop paused its own orders (`ordersPause`). */
  paused: boolean;
  /** An administrator stopped its publications for today (`publishingStop`). */
  publishingStopped: boolean;
  /**
   * The switch the server accepts, or null. Resume is refused unless the shop
   * is approved and trading (`assertApprovedAndTrading` in the backend's
   * `ShopPauseService.resume`); a pause is accepted whatever the status, but
   * a shop that takes no orders anyway has nothing to pause, so it is not
   * offered either.
   */
  action: 'pause' | 'resume' | null;
}

type ShopFields = Pick<
  MyEstablishment,
  | 'status'
  | 'subscriptionStatus'
  | 'trialEndsAt'
  | 'subscriptionExpiresAt'
  | 'ordersPause'
  | 'publishingStop'
>;

/** The instant of an ISO date, or null when it is missing or does not parse. */
function timeOf(iso: string | undefined): number | null {
  if (!iso) return null;
  const time = new Date(iso).getTime();
  return Number.isFinite(time) ? time : null;
}

/**
 * Whether the shop's trial or paid period has ended at `now`, read from the
 * clock the way the backend's `storeStopCode` reads it (the scan that marks a
 * store suspended may run late): a trial ends at its end, inclusive, and one
 * with no end never does; a paid period with no end is ended.
 */
function subscriptionEnded(shop: ShopFields, now: number): boolean {
  switch (shop.subscriptionStatus) {
    case 'suspended':
      return true;
    case 'trial': {
      const end = timeOf(shop.trialEndsAt);
      return end !== null && end <= now;
    }
    case 'paid': {
      const end = timeOf(shop.subscriptionExpiresAt);
      return end === null || end <= now;
    }
    default:
      return false;
  }
}

/** Where the shop stands for orders at `now`, from what `GET /establishments/my-establishment` answers. */
export function shopOrdersState(shop: ShopFields, now: Date = new Date()): ShopOrdersState {
  const block =
    shopStatusBlock(shop.status) ??
    (subscriptionEnded(shop, now.getTime()) ? 'subscriptionEnded' : null);
  const paused = Boolean(shop.ordersPause);
  return {
    block,
    paused,
    publishingStopped: block === null && shop.publishingStop?.date === tunisNow(now).day,
    action: block !== null ? null : paused ? 'resume' : 'pause',
  };
}

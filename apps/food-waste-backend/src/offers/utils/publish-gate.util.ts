import { ForbiddenException } from '@nestjs/common';
import { EstablishmentStatus, type ShopTradingBlockCode } from '@foodwaste/shared';

import { appError } from '../../common/errors';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import {
  storeStopCode,
  type StoreTradingInput,
} from '../../establishments/utils/store-trading.util';

/** The parts of an establishment that decide whether it may publish. */
export interface PublishGateInput {
  status: EstablishmentStatus;
  subscriptionStatus: 'trial' | 'paid' | 'suspended';
  trialEndsAt?: Date | null | undefined;
  subscriptionExpiresAt?: Date | null | undefined;
  tradingStop?: StoreTradingInput['tradingStop'];
  /** The shop's own pause (`Establishment.ordersPause`), if any. */
  ordersPause?: { at: Date } | null | undefined;
  /** An administrator's stop of its publications (`Establishment.publishingStop`), if any. */
  publishingStop?: { date: string } | null | undefined;
  /** The hold of a shop whose owner's account is not ACTIVE (`Establishment.ownerHold`), if any. */
  ownerHold?: OwnerHoldInput['ownerHold'];
}

/** The owner hold, as the gate reads it (`Establishment.ownerHold`, `OwnerHoldService`). */
export interface OwnerHoldInput {
  ownerHold?: { at: Date } | null | undefined;
}

/**
 * One code per status that blocks publishing, so the merchant is told what
 * blocks them and who unblocks it - in their language, not as a raw enum
 * value. Typed over every non-ACTIVE status: a status added to the enum does
 * not compile until it has a message here.
 */
export const BLOCKED_PUBLISH_CODES: Readonly<
  Record<Exclude<EstablishmentStatus, EstablishmentStatus.ACTIVE>, ShopTradingBlockCode>
> = {
  [EstablishmentStatus.PENDING]: 'ESTABLISHMENT_PENDING_APPROVAL',
  [EstablishmentStatus.SUSPENDED]: 'ESTABLISHMENT_SUSPENDED',
  [EstablishmentStatus.REJECTED]: 'ESTABLISHMENT_REJECTED',
  [EstablishmentStatus.INACTIVE]: 'ESTABLISHMENT_INACTIVE',
};

/**
 * Whether an establishment is allowed to have a **live** offer.
 *
 * Extracted as a pure function because two routes can publish an offer and they
 * kept drifting:
 *
 * - `PATCH /offers/:id/status` → `updateStatus()`
 * - `PATCH /offers/:id` with `{"status":"active"}` → `update()`
 *
 * The second one had no approval check at all. `UpdateOfferDto` carries an
 * optional `status` and `update()` spreads the DTO straight into
 * `findByIdAndUpdate`, so a merchant whose establishment was still PENDING could
 * publish by choosing the unguarded route. Ownership was verified; approval was
 * not.
 *
 * Keeping the decision here means both call sites share one implementation and
 * a test can drive it directly across every `EstablishmentStatus` rather than
 * re-describing the branches.
 *
 * Draft and cancelled are deliberately **not** gated - a merchant waiting on
 * approval is meant to be able to prepare listings.
 *
 * A shop that paused its orders publishes nothing until it resumes
 * (`assertShopNotPaused`): approval and trading are checked first, so the
 * platform's reason is the one given when both apply.
 *
 * @throws ForbiddenException with the code of the blocking condition. A bare
 *         "forbidden" tells a merchant nothing they can act on.
 */
export function assertCanPublish(establishment: PublishGateInput, now: Date = new Date()): void {
  assertApprovedAndTrading(establishment, now);
  assertShopNotPaused(establishment);
}

/**
 * Whether the platform lets an establishment trade: approved (ACTIVE) and
 * trading (`assertStoreTrading`). The part of `assertCanPublish` the shop's
 * own pause does not change, so resuming that pause asks it alone.
 *
 * @throws ForbiddenException with the code of the blocking condition
 */
export function assertApprovedAndTrading(
  establishment: PublishGateInput,
  now: Date = new Date(),
): void {
  if (establishment.status !== EstablishmentStatus.ACTIVE) {
    throw new ForbiddenException(
      appError(BLOCKED_PUBLISH_CODES[establishment.status], undefined, {
        status: establishment.status,
      }),
    );
  }
  assertStoreTrading(establishment, now);
  assertNoOwnerHold(establishment);
}

/**
 * Why the platform keeps a shop from trading at `now`, or null when it lets
 * it: the code `assertApprovedAndTrading` refuses with (not approved, then
 * its store stopped: `storeTradingRefusal`, then held for its owner's
 * account: `assertNoOwnerHold`). Also the `block` of the shop's
 * orders state (`shopOrdersState`), so the dashboard and the gate answer alike.
 */
export function tradingRefusal(
  establishment: PublishGateInput,
  now: Date = new Date(),
): ShopTradingBlockCode | null {
  if (establishment.status !== EstablishmentStatus.ACTIVE) {
    return BLOCKED_PUBLISH_CODES[establishment.status];
  }
  // A stop is named first, as the more specific reason; then the owner
  // hold, which to the shop's staff is a suspension only the platform lifts.
  const stop = storeTradingRefusal(establishment, now);
  if (stop !== null) {
    return stop;
  }
  return establishment.ownerHold ? 'ESTABLISHMENT_SUSPENDED' : null;
}

/**
 * Whether the shop takes orders by its own choice: refused while its owner or
 * location manager has paused it (`Establishment.ordersPause`). Every path
 * that puts an offer on sale asks it, an administrator's included: an offer
 * on sale in a paused shop would be shown and every order refused.
 *
 * @throws ForbiddenException SHOP_PAUSED
 */
export function assertShopNotPaused(store: Pick<PublishGateInput, 'ordersPause'>): void {
  if (store.ordersPause) {
    throw new ForbiddenException(appError('SHOP_PAUSED'));
  }
}

/**
 * The shop's calendar day `now` falls on (Tunis): the day a publishing stop
 * holds for. A stop holds only on its own day, so it ends by itself.
 */
export function publishingDayOf(now: Date): string {
  const day = TimezoneUtil.getCalendarDay(now);
  if (day === null) {
    throw new RangeError(`Not a date: ${String(now)}`);
  }
  return day;
}

/**
 * Whether the shop may publish today: refused after an administrator
 * cancelled one of its offers today (`Establishment.publishingStop`), for any
 * offer, a Surprise Bag day included, until the day ends or an administrator
 * lifts it. An administrator's own publication too: lifting is explicit.
 * Resuming a pause is not a publication and does not ask it.
 * @throws ForbiddenException SHOP_PUBLISHING_STOPPED
 */
export function assertPublishingNotStopped(
  store: Pick<PublishGateInput, 'publishingStop'>,
  now: Date = new Date(),
): void {
  if (publishingStoppedOn(store, now)) {
    throw new ForbiddenException(appError('SHOP_PUBLISHING_STOPPED'));
  }
}

/** Whether an administrator's stop of the shop's publications holds on the day of `now`. */
export function publishingStoppedOn(
  store: Pick<PublishGateInput, 'publishingStop'>,
  now: Date = new Date(),
): boolean {
  return store.publishingStop?.date === publishingDayOf(now);
}

/**
 * Whether a store is trading, for every path that puts one of its offers on
 * sale or creates one: the merchant's (after `assertCanPublish`'s approval
 * check) and an administrator's, who bypasses ownership and approval but not
 * a stopped store. Read from the clock (`storeStopCode`): a trial or paid
 * period that ended stops publishing at its end, not when the scan next runs.
 * The owner hold is not a stop: a held shop still prepares drafts
 * (`OffersService.validateEstablishmentOwnerOnly`); what puts an offer on
 * sale asks `assertNoOwnerHold` too.
 *
 * @throws ForbiddenException ESTABLISHMENT_SUSPENDED for an admin suspension,
 *         TRIAL_EXPIRED for an ended trial or paid period
 */
export function assertStoreTrading(store: StoreTradingInput, now: Date = new Date()): void {
  const code = storeTradingRefusal(store, now);
  if (code !== null) {
    throw new ForbiddenException(appError(code));
  }
}

/**
 * The code `assertStoreTrading` refuses with, or null while the store trades:
 * ESTABLISHMENT_SUSPENDED for an administrator's suspension, TRIAL_EXPIRED
 * for an ended trial or paid period (`storeStopCode`, read from the clock).
 */
function storeTradingRefusal(
  store: StoreTradingInput,
  now: Date,
): Extract<ShopTradingBlockCode, 'ESTABLISHMENT_SUSPENDED' | 'TRIAL_EXPIRED'> | null {
  const code = storeStopCode(store, now);
  if (code === null) {
    return null;
  }
  return code === 'STORE_SUSPENDED' ? 'ESTABLISHMENT_SUSPENDED' : 'TRIAL_EXPIRED';
}

/** Marks an ESTABLISHMENT_SUSPENDED refusal as the owner hold's (`isOwnerHoldRefusal`). */
const OWNER_HOLD_DETAILS = Object.freeze({ ownerHold: true });

/**
 * The refusal of a sale in a shop held for its owner's account: to its staff
 * the shop is suspended (ESTABLISHMENT_SUSPENDED, a code every client words),
 * marked as the hold's in its `details`, so a Surprise Bag day records the
 * hold's own reason (`DAILY_BAG_OWNER_INACTIVE`, `DailyBagsService`).
 */
export function ownerHoldRefusal(): ForbiddenException {
  return new ForbiddenException(appError('ESTABLISHMENT_SUSPENDED', undefined, OWNER_HOLD_DETAILS));
}

/** Whether `error` is the owner hold's refusal (`ownerHoldRefusal`). */
export function isOwnerHoldRefusal(error: unknown): boolean {
  if (!(error instanceof ForbiddenException)) {
    return false;
  }
  const body = error.getResponse() as { details?: { ownerHold?: unknown } } | string;
  return typeof body === 'object' && body.details?.ownerHold === true;
}

/**
 * Refused while the shop is held for its owner's account
 * (`Establishment.ownerHold`): every path that puts an offer on sale, after
 * the store's own stops, and the sale claim when the hold landed after the
 * gate read the shop (`OffersService.claimShopForSale`).
 *
 * @throws ForbiddenException ESTABLISHMENT_SUSPENDED (`ownerHoldRefusal`)
 */
export function assertNoOwnerHold(store: OwnerHoldInput): void {
  if (store.ownerHold) {
    throw ownerHoldRefusal();
  }
}

import { EstablishmentStatus, type OrderCancellationCode } from '@foodwaste/shared';

import { TimezoneUtil } from '../../common/utils/timezone.util';

/** The parts of a store that decide whether it is trading. */
export interface StoreTradingInput {
  status?: EstablishmentStatus | string | null | undefined;
  subscriptionStatus?: string | null | undefined;
  trialEndsAt?: Date | null | undefined;
  subscriptionExpiresAt?: Date | null | undefined;
  /** The stop recorded on the store, if any: says which period a stored `suspended` ended. */
  tradingStop?: { code?: string | null | undefined } | null | undefined;
}

/**
 * Why a store is not trading at `now`, or null when it is. The answer is the
 * cancellation code its open orders get.
 *
 * Read from the clock, not only from the stored subscription status: the scan
 * that flips a trial to `suspended` may run late or not at all on a replica,
 * and the cut must still be exact (owner, 2026-11-18). A trial or a paid
 * period ends at its end instant, inclusive. A paid store with no period end
 * is stopped, as the scan stops it (`TrialExpiryTask.suspendExpiredSubscriptions`
 * selects `subscriptionExpiresAt: null` too).
 *
 * For a stored `suspended`, the code the scan recorded (`tradingStop.code`)
 * names the period that ended; without one, a store that has a subscription
 * end is taken to have ended a paid period, else its trial.
 *
 * Not a stop: PENDING, REJECTED and INACTIVE stores, and a trial with no end
 * date (`$lte` never matches a missing field, so the scan has never stopped
 * such stores). None of the three may publish (`assertCanPublish`), but an
 * admin moving a trading store to REJECTED or INACTIVE does not withdraw the
 * offers it already has on sale, and this function does not refuse their
 * orders: those statuses are not a store stop.
 */
export function storeStopCode(
  store: StoreTradingInput,
  now: Date = new Date(),
): OrderCancellationCode | null {
  if (store.status === EstablishmentStatus.SUSPENDED) {
    return 'STORE_SUSPENDED';
  }
  const at = now.getTime();
  switch (store.subscriptionStatus) {
    case 'trial':
      return store.trialEndsAt && store.trialEndsAt.getTime() <= at ? 'TRIAL_EXPIRED' : null;
    case 'paid':
      return !store.subscriptionExpiresAt || store.subscriptionExpiresAt.getTime() <= at
        ? 'SUBSCRIPTION_EXPIRED'
        : null;
    case 'suspended': {
      const recorded = store.tradingStop?.code;
      if (recorded === 'TRIAL_EXPIRED' || recorded === 'SUBSCRIPTION_EXPIRED') {
        return recorded;
      }
      return store.subscriptionExpiresAt ? 'SUBSCRIPTION_EXPIRED' : 'TRIAL_EXPIRED';
    }
    default:
      return null;
  }
}

/**
 * The end of a trial whose last day contains `lastInstant`: the next Tunis
 * midnight, or `lastInstant` itself when it already is one (the day before was
 * the last). Idempotent, so the migration that rounds stored trials can run
 * again. A trial ends where the merchant lives, never at the hour of the day
 * an admin happened to approve the store.
 */
export function trialEndAtTunisMidnight(lastInstant: Date): Date {
  const startOfDay = TimezoneUtil.getStartOfDay(lastInstant);
  if (startOfDay.getTime() === lastInstant.getTime()) {
    return startOfDay;
  }
  return TimezoneUtil.addDays(startOfDay, 1);
}

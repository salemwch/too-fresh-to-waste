import { EstablishmentStatus, type OrderCancellationCode } from '@foodwaste/shared';

import { TimezoneUtil } from '../../common/utils/timezone.util';

/** The parts of a store that decide whether it is trading. */
export interface StoreTradingInput {
  status?: EstablishmentStatus | string | null | undefined;
  subscriptionStatus?: string | null | undefined;
  trialEndsAt?: Date | null | undefined;
  subscriptionExpiresAt?: Date | null | undefined;
}

/**
 * Why a store is not trading at `now`, or null when it is. The answer is the
 * cancellation code its open orders get, so the refusal and the clean-up
 * cannot disagree.
 *
 * Read from the clock, not only from the stored subscription status: the scan
 * that flips a trial to `suspended` may run late or not at all on a replica,
 * and the cut must still be exact (owner, 2026-11-18). A trial or a paid
 * period ends at its end instant, inclusive.
 *
 * Not a stop: PENDING, REJECTED and INACTIVE stores. They cannot publish an
 * offer (`assertCanPublish`), so they have nothing on sale to refuse, and a
 * trial with no end date (`$lt` never matched a missing field, so such stores
 * have always kept trading).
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
      return store.subscriptionExpiresAt && store.subscriptionExpiresAt.getTime() <= at
        ? 'SUBSCRIPTION_EXPIRED'
        : null;
    case 'suspended':
      // The scan suspended it: a store whose last period was a paid one has a
      // subscription end; one that never paid ended its trial.
      return store.subscriptionExpiresAt ? 'SUBSCRIPTION_EXPIRED' : 'TRIAL_EXPIRED';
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

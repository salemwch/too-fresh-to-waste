import { EstablishmentStatus, type OrderCancellationCode } from '@foodwaste/shared';

import { TimezoneUtil } from '../../common/utils/timezone.util';
import type { TradingStop } from '../schemas/establishment.schema';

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
 * The statuses an admin sets that stop a store trading (STORE_SUSPENDED).
 * PENDING is not one: see `storeStopCode`.
 */
export const ADMIN_STOP_STATUSES: readonly EstablishmentStatus[] = [
  EstablishmentStatus.SUSPENDED,
  EstablishmentStatus.INACTIVE,
  EstablishmentStatus.REJECTED,
];

const isAdminStopStatus = (status: StoreTradingInput['status']): boolean =>
  (ADMIN_STOP_STATUSES as readonly unknown[]).includes(status);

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
 * An admin closing a store (SUSPENDED, INACTIVE or REJECTED, `ADMIN_STOP_STATUSES`)
 * stops it with STORE_SUSPENDED, whatever its subscription: an admin moving a
 * trading store to INACTIVE or REJECTED must not leave its offers on sale and
 * its orders accepted (2026-11-21).
 *
 * Not a stop: a PENDING store (a merchant awaiting approval prepares drafts;
 * it cannot publish, `assertCanPublish`), and a trial with no end date (`$lte`
 * never matches a missing field, so the scan has never stopped such stores).
 */
export function storeStopCode(
  store: StoreTradingInput,
  now: Date = new Date(),
): OrderCancellationCode | null {
  if (isAdminStopStatus(store.status)) {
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
 * The stop recorded on a store found stopped by a writer that offers no
 * choice (the reject route, a soft delete, a store found stopped with no
 * record, an end found by a reactivation, an extension or a payment): its
 * open orders are cancelled unless `cancelOpenOrders` says otherwise. The
 * one builder, so every writer records the same shape.
 */
export function newTradingStop(
  code: OrderCancellationCode,
  at: Date,
  options: {
    kind?: TradingStop['kind'];
    cancelOpenOrders?: boolean;
    reason?: string | undefined;
  } = {},
): TradingStop {
  return {
    code,
    at,
    ...(options.kind ? { kind: options.kind } : {}),
    cancelOpenOrders: options.cancelOpenOrders ?? true,
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
  };
}

/** What a store becomes trading-wise after a change. */
export interface TradingState {
  /** On only when it trades. */
  isActive: boolean;
  /** The stop it keeps or gets; null clears it (it trades). */
  tradingStop: TradingStop | null;
  /** A stop is left to settle (`StoreStopService.settleSafely`). */
  settle: boolean;
}

/**
 * The one rule for a store after a change that may let it trade again (a
 * reactivation, a trial extension, a payment), read on the store as it will
 * be at `now`, status included:
 *
 * - it trades (`storeStopCode` null): switched on, its stop (settled or not)
 *   is over;
 * - it is still stopped (an admin closure, a lapsed trial or paid period):
 *   it stays off. A stop already recording that reason is kept as it is,
 *   with its own choice; any other (or none) is replaced by that reason,
 *   which cancels the open orders, including any a suspension kept, since
 *   the store can no longer finish them.
 */
export function tradingStateAfter(
  store: StoreTradingInput & { tradingStop?: TradingStop | null | undefined },
  now: Date = new Date(),
): TradingState {
  // Field by field, never a spread: `store` may be a Mongoose document.
  const code = storeStopCode(
    {
      status: store.status,
      subscriptionStatus: store.subscriptionStatus,
      trialEndsAt: store.trialEndsAt,
      subscriptionExpiresAt: store.subscriptionExpiresAt,
      tradingStop: store.tradingStop,
    },
    now,
  );
  if (code === null) {
    return { isActive: true, tradingStop: null, settle: false };
  }
  const kept = store.tradingStop?.code === code ? store.tradingStop : null;
  return { isActive: false, tradingStop: kept ?? newTradingStop(code, now), settle: true };
}

/** What a store becomes trading-wise when it goes back to ACTIVE. */
export interface ReactivatedTradingState extends TradingState {
  lastActiveAt: Date;
}

/**
 * A store going back to ACTIVE (the admin status change, the scheduled
 * reactivation): `tradingStateAfter` on the store with status ACTIVE. An
 * admin suspension's stop is never kept (the suspension is over); a lapsed
 * trial or paid period stops it again.
 */
export function reactivatedTradingState(
  store: StoreTradingInput & { tradingStop?: TradingStop | null | undefined },
  now: Date = new Date(),
): ReactivatedTradingState {
  const state = tradingStateAfter(
    {
      status: EstablishmentStatus.ACTIVE,
      subscriptionStatus: store.subscriptionStatus,
      trialEndsAt: store.trialEndsAt,
      subscriptionExpiresAt: store.subscriptionExpiresAt,
      tradingStop: store.tradingStop,
    },
    now,
  );
  return { ...state, lastActiveAt: now };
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

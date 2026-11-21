import { EstablishmentStatus } from '@foodwaste/shared';

import {
  reactivatedTradingState,
  storeStopCode,
  trialEndAtTunisMidnight,
} from '../store-trading.util';

const NOW = new Date('2026-12-01T00:00:00+01:00');
const SECOND = 1000;
const before = new Date(NOW.getTime() - SECOND);
const after = new Date(NOW.getTime() + SECOND);

describe('storeStopCode', () => {
  it.each([
    // Admin suspension wins over every subscription state.
    [
      {
        status: EstablishmentStatus.SUSPENDED,
        subscriptionStatus: 'paid',
        subscriptionExpiresAt: after,
      },
      'STORE_SUSPENDED',
    ],
    [
      { status: EstablishmentStatus.SUSPENDED, subscriptionStatus: 'trial', trialEndsAt: after },
      'STORE_SUSPENDED',
    ],
    // Trial: ends at its end instant, inclusive; the scan need not have run.
    [
      { status: EstablishmentStatus.ACTIVE, subscriptionStatus: 'trial', trialEndsAt: before },
      'TRIAL_EXPIRED',
    ],
    [
      { status: EstablishmentStatus.ACTIVE, subscriptionStatus: 'trial', trialEndsAt: NOW },
      'TRIAL_EXPIRED',
    ],
    [{ status: EstablishmentStatus.ACTIVE, subscriptionStatus: 'trial', trialEndsAt: after }, null],
    [{ status: EstablishmentStatus.ACTIVE, subscriptionStatus: 'trial' }, null],
    [{ status: EstablishmentStatus.ACTIVE, subscriptionStatus: 'trial', trialEndsAt: null }, null],
    // Paid period.
    [
      {
        status: EstablishmentStatus.ACTIVE,
        subscriptionStatus: 'paid',
        subscriptionExpiresAt: before,
      },
      'SUBSCRIPTION_EXPIRED',
    ],
    [
      {
        status: EstablishmentStatus.ACTIVE,
        subscriptionStatus: 'paid',
        subscriptionExpiresAt: NOW,
      },
      'SUBSCRIPTION_EXPIRED',
    ],
    [
      {
        status: EstablishmentStatus.ACTIVE,
        subscriptionStatus: 'paid',
        subscriptionExpiresAt: after,
      },
      null,
    ],
    // A paid store with no period end is stopped, as the scan stops it.
    [{ status: EstablishmentStatus.ACTIVE, subscriptionStatus: 'paid' }, 'SUBSCRIPTION_EXPIRED'],
    [
      {
        status: EstablishmentStatus.ACTIVE,
        subscriptionStatus: 'paid',
        subscriptionExpiresAt: null,
      },
      'SUBSCRIPTION_EXPIRED',
    ],
    // Suspended by the scan: the code it recorded names the period that ended,
    // even when an old subscription end is still on the store.
    [
      {
        status: EstablishmentStatus.ACTIVE,
        subscriptionStatus: 'suspended',
        subscriptionExpiresAt: before,
        tradingStop: { code: 'TRIAL_EXPIRED' },
      },
      'TRIAL_EXPIRED',
    ],
    [
      {
        status: EstablishmentStatus.ACTIVE,
        subscriptionStatus: 'suspended',
        tradingStop: { code: 'SUBSCRIPTION_EXPIRED' },
      },
      'SUBSCRIPTION_EXPIRED',
    ],
    // An admin stop names no period: the stored fields decide.
    [
      {
        status: EstablishmentStatus.ACTIVE,
        subscriptionStatus: 'suspended',
        subscriptionExpiresAt: before,
        tradingStop: { code: 'STORE_SUSPENDED' },
      },
      'SUBSCRIPTION_EXPIRED',
    ],
    [
      {
        status: EstablishmentStatus.ACTIVE,
        subscriptionStatus: 'suspended',
        tradingStop: { code: 'STORE_SUSPENDED' },
      },
      'TRIAL_EXPIRED',
    ],
    // Suspended by the scan, no stop recorded: which period ended.
    [
      {
        status: EstablishmentStatus.ACTIVE,
        subscriptionStatus: 'suspended',
        subscriptionExpiresAt: before,
      },
      'SUBSCRIPTION_EXPIRED',
    ],
    [
      { status: EstablishmentStatus.ACTIVE, subscriptionStatus: 'suspended', trialEndsAt: before },
      'TRIAL_EXPIRED',
    ],
    // An admin closing or rejecting a store stops it, like a suspension.
    [
      { status: EstablishmentStatus.REJECTED, subscriptionStatus: 'trial', trialEndsAt: after },
      'STORE_SUSPENDED',
    ],
    [
      {
        status: EstablishmentStatus.INACTIVE,
        subscriptionStatus: 'paid',
        subscriptionExpiresAt: after,
      },
      'STORE_SUSPENDED',
    ],
    // Not a stop: a merchant awaiting approval prepares drafts.
    [
      { status: EstablishmentStatus.PENDING, subscriptionStatus: 'trial', trialEndsAt: after },
      null,
    ],
    // A document with no subscription fields (older fixtures) trades.
    [{}, null],
  ])('%o -> %s', (store, expected) => {
    expect(storeStopCode(store, NOW)).toBe(expected);
  });
});

describe('trialEndAtTunisMidnight', () => {
  it.each([
    // 14:00 in Tunis on 30 November: the last day is the 30th.
    ['2026-11-30T14:00:00+01:00', '2026-12-01T00:00:00+01:00'],
    // 23:30 UTC on 30 November is already 00:30 on 1 December in Tunis.
    ['2026-11-30T23:30:00Z', '2026-12-02T00:00:00+01:00'],
    // 00:00:01 in Tunis: that day is the last one.
    ['2026-12-01T00:00:01+01:00', '2026-12-02T00:00:00+01:00'],
    // One millisecond past midnight: that day is the last one.
    ['2026-12-01T00:00:00.001+01:00', '2026-12-02T00:00:00+01:00'],
    // Already a Tunis midnight: kept (the migration runs again safely).
    ['2026-12-01T00:00:00+01:00', '2026-12-01T00:00:00+01:00'],
    // One millisecond before midnight.
    ['2026-11-30T23:59:59.999+01:00', '2026-12-01T00:00:00+01:00'],
  ])('%s ends at %s', (last, end) => {
    expect(trialEndAtTunisMidnight(new Date(last)).toISOString()).toBe(new Date(end).toISOString());
  });

  it('is idempotent', () => {
    const once = trialEndAtTunisMidnight(new Date('2026-11-30T09:12:00Z'));
    expect(trialEndAtTunisMidnight(once)).toEqual(once);
  });
});

describe('reactivatedTradingState (admin ACTIVE and the scheduled reactivation)', () => {
  const adminStop = {
    code: 'STORE_SUSPENDED' as const,
    at: before,
    kind: 'subscription' as const,
    cancelOpenOrders: false,
    settledAt: before,
  };

  it('a store that trades again: switched on, its stop cleared, nothing to settle', () => {
    expect(
      reactivatedTradingState(
        {
          status: EstablishmentStatus.SUSPENDED,
          subscriptionStatus: 'trial',
          trialEndsAt: after,
          tradingStop: adminStop,
        },
        NOW,
      ),
    ).toEqual({ isActive: true, lastActiveAt: NOW, tradingStop: null, settle: false });
  });

  it.each([
    [{ subscriptionStatus: 'suspended', subscriptionExpiresAt: before }, 'SUBSCRIPTION_EXPIRED'],
    [{ subscriptionStatus: 'paid', subscriptionExpiresAt: before }, 'SUBSCRIPTION_EXPIRED'],
    [{ subscriptionStatus: 'trial', trialEndsAt: NOW }, 'TRIAL_EXPIRED'],
  ])('a store still lapsed (%o): off, a new cancelling stop to settle', (fields, code) => {
    expect(
      reactivatedTradingState(
        { status: EstablishmentStatus.SUSPENDED, tradingStop: adminStop, ...fields },
        NOW,
      ),
    ).toEqual({
      isActive: false,
      lastActiveAt: NOW,
      tradingStop: { code, at: NOW, cancelOpenOrders: true },
      settle: true,
    });
  });

  it('keeps a stop that already records that end, with its own choice', () => {
    const recorded = {
      code: 'SUBSCRIPTION_EXPIRED' as const,
      at: before,
      cancelOpenOrders: true,
      settledAt: before,
    };

    expect(
      reactivatedTradingState(
        {
          status: EstablishmentStatus.SUSPENDED,
          subscriptionStatus: 'suspended',
          subscriptionExpiresAt: before,
          tradingStop: recorded,
        },
        NOW,
      ).tradingStop,
    ).toBe(recorded);
  });
});

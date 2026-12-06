import { EstablishmentStatus } from '@foodwaste/shared';

import {
  publicPageState,
  type PublicPageInput,
  type PublicPageState,
} from '../public-merchant-visibility.util';

const NOW = new Date('2026-11-23T12:00:00+01:00');
const LATER = new Date('2026-12-23T00:00:00+01:00');
const EARLIER = new Date('2026-11-01T00:00:00+01:00');

const trading: PublicPageInput = {
  status: EstablishmentStatus.ACTIVE,
  isActive: true,
  isDeleted: false,
  subscriptionStatus: 'trial',
  trialEndsAt: LATER,
};

/** The owner's table (2026-11-23), one row per state a store can be in. */
const CASES: Array<[string, PublicPageInput, PublicPageState]> = [
  ['an active store in its trial', trading, 'trading'],
  [
    'an active paid store',
    { ...trading, subscriptionStatus: 'paid', subscriptionExpiresAt: LATER },
    'trading',
  ],
  ['a trial that has ended', { ...trading, trialEndsAt: EARLIER }, 'lapsed'],
  [
    'a paid period that has ended',
    { ...trading, subscriptionStatus: 'paid', subscriptionExpiresAt: EARLIER },
    'lapsed',
  ],
  [
    'a store the scan marked suspended for its subscription',
    { ...trading, subscriptionStatus: 'suspended', isActive: false },
    'lapsed',
  ],
  [
    'an active store switched off with nothing else stopping it',
    { ...trading, isActive: false },
    'lapsed',
  ],
  [
    'an admin suspension of kind subscription',
    {
      ...trading,
      status: EstablishmentStatus.SUSPENDED,
      isActive: false,
      tradingStop: { code: 'STORE_SUSPENDED', kind: 'subscription' },
    },
    'lapsed',
  ],
  [
    'an admin suspension of kind administrative',
    {
      ...trading,
      status: EstablishmentStatus.SUSPENDED,
      tradingStop: { code: 'STORE_SUSPENDED', kind: 'administrative' },
    },
    'hidden',
  ],
  [
    'an admin suspension of kind safety',
    {
      ...trading,
      status: EstablishmentStatus.SUSPENDED,
      tradingStop: { code: 'STORE_SUSPENDED', kind: 'safety' },
    },
    'hidden',
  ],
  [
    'a suspension recorded with no kind',
    { ...trading, status: EstablishmentStatus.SUSPENDED },
    'hidden',
  ],
  [
    "a store held for its owner's account",
    { ...trading, ownerHold: { at: EARLIER, status: 'SUSPENDED' } },
    'lapsed',
  ],
  ['a store whose hold was cleared to null', { ...trading, ownerHold: null }, 'trading'],
  ['a pending store', { ...trading, status: EstablishmentStatus.PENDING }, 'hidden'],
  ['a rejected store', { ...trading, status: EstablishmentStatus.REJECTED }, 'hidden'],
  ['an inactive store', { ...trading, status: EstablishmentStatus.INACTIVE }, 'hidden'],
  ['a deleted store, whatever its status', { ...trading, isDeleted: true }, 'hidden'],
  ['a status the app does not know', { ...trading, status: 'archived' }, 'hidden'],
];

describe('publicPageState', () => {
  it.each(CASES)('%s', (_label, store, expected) => {
    expect(publicPageState(store, NOW)).toBe(expected);
  });

  it('decides every EstablishmentStatus', () => {
    const covered = new Set(CASES.map(([, store]) => store.status));
    for (const status of Object.values(EstablishmentStatus)) {
      expect(covered).toContain(status);
    }
  });
});

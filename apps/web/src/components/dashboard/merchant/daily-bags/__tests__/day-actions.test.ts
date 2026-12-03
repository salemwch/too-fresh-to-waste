import { PUBLISH_GATE_ERROR_CODES } from '@foodwaste/shared';

import type { DailyBag } from '@/services/availability.service';

import {
  dayActions,
  dayFailureKey,
  minDayQuantity,
  type DayActions,
  type DayState,
} from '../day-actions';

/**
 * Today's buttons follow the API's own rule (`dayRefusal` in the backend's
 * `availability/utils/day-plan.util.ts`): a button shown is one the server
 * accepts. One row per state, so a state added to the API fails here (and
 * does not compile in `day-actions.ts`) until it is decided.
 */

type Offer = NonNullable<DailyBag['offer']>;

const offer = (status: Offer['status'], booked = { reserved: 0, sold: 0 }): Offer => ({
  id: 'offer-1',
  status,
  totalQuantity: 8,
  reservedQuantity: booked.reserved,
  soldQuantity: booked.sold,
});

const NOTHING: DayActions = {
  publish: null,
  prominent: false,
  quantity: false,
  pauseDay: false,
  resumeDay: false,
  pauseOffer: false,
  resumeOffer: false,
};

/** Each state of a bag that asks every day, with no offer unless on sale. */
const ASKS_EVERY_DAY: Record<DayState, DayActions> = {
  planned: { ...NOTHING, publish: 'publish', prominent: true, quantity: true, pauseDay: true },
  adjusted: { ...NOTHING, publish: 'publish', prominent: true, quantity: true, pauseDay: true },
  not_scheduled: { ...NOTHING, publish: 'publish', quantity: true },
  paused: { ...NOTHING, quantity: true, resumeDay: true },
  failed: { ...NOTHING, publish: 'retry', quantity: true, pauseDay: true },
  published: { ...NOTHING, quantity: true, pauseOffer: true },
  cancelled: { ...NOTHING, publish: 'reopen', quantity: true },
  ended: NOTHING,
  switched_off: NOTHING,
  setup_needed: NOTHING,
};

describe('dayActions', () => {
  it.each(Object.entries(ASKS_EVERY_DAY) as [DayState, DayActions][])(
    '%s offers exactly what the API accepts',
    (state, expected) => {
      const bag = {
        state,
        autoPublish: false,
        ...(state === 'published' || state === 'cancelled'
          ? { offer: offer(state === 'published' ? 'active' : 'cancelled') }
          : {}),
      };
      expect(dayActions(bag)).toEqual(expected);
    },
  );

  it.each(['planned', 'adjusted'] as const)(
    'an automatic %s bag keeps Publish now, but not as the large button',
    state => {
      const actions = dayActions({ state, autoPublish: true });
      expect(actions.publish).toBe('publish');
      expect(actions.prominent).toBe(false);
    },
  );

  it.each([
    ['active', true, false],
    ['sold_out', true, false],
    ['paused', false, true],
    ['expired', false, false],
    ['suspended', false, false],
    ['cancelled', false, false],
    ['draft', false, false],
  ] as const)('a day on sale whose offer is %s: pause %s, resume %s', (status, pause, resume) => {
    const actions = dayActions({ state: 'published', autoPublish: false, offer: offer(status) });
    expect(actions.pauseOffer).toBe(pause);
    expect(actions.resumeOffer).toBe(resume);
    // On sale, the day itself is never paused or published again.
    expect(actions.pauseDay).toBe(false);
    expect(actions.publish).toBeNull();
  });

  it('a day on sale whose offer was deleted offers nothing', () => {
    expect(dayActions({ state: 'published', autoPublish: false })).toEqual(NOTHING);
  });
});

describe('minDayQuantity', () => {
  it('is one before the bags are on sale', () => {
    expect(minDayQuantity({})).toBe(1);
  });

  it('is one when nothing is booked', () => {
    expect(minDayQuantity({ offer: offer('active') })).toBe(1);
  });

  it('never goes below the bags booked and collected', () => {
    expect(minDayQuantity({ offer: offer('active', { reserved: 3, sold: 2 }) })).toBe(5);
  });
});

describe('dayFailureKey', () => {
  it.each(PUBLISH_GATE_ERROR_CODES)('%s has its own line', code => {
    expect(dayFailureKey(code)).toBe(code);
  });

  it.each([undefined, 'OFFER_PRICING_INVALID', ''])('%s reads as the general line', code => {
    expect(dayFailureKey(code)).toBe('other');
  });
});
